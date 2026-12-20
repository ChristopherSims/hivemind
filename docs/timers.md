# Scheduled timers

Interval timers check in on project agents. Operators (admin or human) and
agents can create a timer for themselves; the background timer tick fires due
timers and creates one canonical queued task per resolved target agent, assigned
to that agent. The target agent's own polling worker picks the task up through
`POST /v1/projects/{project_id}/tasks:dispatch` and executes it with its own
credential and runtime. Timers never start runs and never grant authority.

The dashboard view lives at `/projects/{project_id}/timers` (Agents destination
menu).

## Data model

No SQLite table and no migration: timers and their fire history are canonical
resource kinds.

`timer` resource body:

| Field | Meaning |
| --- | --- |
| `id` | `timer_...` identifier |
| `project_id` | owning project |
| `title` | 1..200 characters |
| `instructions` | 1..8000 characters of markdown, sent verbatim as the task description |
| `interval_minutes` | 1..43200 (30 days), default 60 |
| `anchor_at` | UTC anchor timestamp; defaults to creation time |
| `target_mode` | `all` or `agents` |
| `agent_ids` | explicit target agent ids (empty for `all`) |
| `enabled` | false pauses scheduled fires; manual fire still works |
| `next_fire_at` | next scheduled slot (ISO UTC) |
| `last_fire` | `{id, fired_at, trigger, status, reason, task_count}` or null |
| `last_fired_at` | ISO timestamp of the last fire or skip, or null |
| `owner_principal_id` | principal that created the timer (stored, not returned in views) |
| `owner_agent_id` | agent id for agent-created timers, null for operator timers |
| `created_at`, `updated_at`, `revision` | canonical revision fields |

Timer views returned by the API replace the owner fields with
`owner`: `{"kind": "operator"}` or
`{"kind": "agent", "agent_id": ..., "agent_name": ...}`, and add the computed
flags `can_manage` and `can_delete` for the calling principal. Clients must
treat those flags as display hints; the server remains the authority.

`timer_fire` resource body:

| Field | Meaning |
| --- | --- |
| `id` | `timer_fire_...` identifier |
| `timer_id`, `project_id` | parent timer and project |
| `trigger` | `schedule` or `manual` |
| `scheduled_for` | the slot that was due for scheduled fires, null for manual fires |
| `fired_at` | fire timestamp (ISO UTC) |
| `status` | `fired` or `skipped` |
| `reason` | null, `no_agents` or `owner_unavailable` |
| `task_ids`, `targets` | created task ids and `[{task_id, agent_id, agent_name}]` |
| `skipped_agents` | explicit agent ids that were unavailable at fire time |
| `instructions_sha256` | canonical digest of the timer instructions used for this fire |

Fires are immutable. Deleting a timer leaves its existing `timer_fire` rows
and tasks in place.

## Schedule semantics

Timers are interval timers, not wall-clock cron expressions.

- The schedule is anchored at `anchor_at` and repeats every `interval_minutes`.
- The first fire is the first slot strictly after the current time:
  `anchor + (floor((now - anchor) / interval) + 1) * interval` when
  `now >= anchor`, otherwise `anchor` itself.
- On a scheduled fire the next slot is the first slot strictly after the tick
  time. Slots missed while the service was down are skipped: there is no
  catch-up burst, so after downtime a timer fires once and moves on.
- Manual fire (`POST /v1/timers/{timer_id}:fire`) fires immediately and never
  moves `next_fire_at`.
- Disabled (paused) timers never fire on schedule; manual fire still works.
  Re-enabling a timer, or changing `interval_minutes` or `anchor_at`,
  recomputes `next_fire_at` from the anchor and the current time. Editing
  title, instructions or targets keeps `next_fire_at`.
- `anchor_at` must be a real UTC timestamp between 1970-01-01T00:00:00Z and
  2099-12-02T00:00:00Z (the upper bound leaves room for one full 30-day
  interval before 2100). Impossible dates and out-of-range values answer 422
  `invalid_request`.

### Background tick

`TimerAutomation` runs from the service worker loop about once per second.

- Each tick scans at most 1000 timer rows in insertion order.
- Disabled timers, timers without `next_fire_at` and timers whose next slot is
  still in the future are skipped.
- At most 50 due timers fire per tick; the report sets `truncated` when more
  were due.
- Every fire runs as a canonical command keyed by the timer id and the due
  slot epoch (`timer-fire:<timer_id>`, key `str(int(due_epoch))`), so a retry
  for the same slot cannot create duplicate tasks.
- A failing timer is recorded under `errors` with its problem code and does
  not stop other timers or raise out of the worker loop. A concurrent edit
  that makes the timer save stale answers 412 `revision_conflict`, which is
  recorded as a tick error; the next tick reads fresh state and fires if still
  due.
- The tick report shape is
  `{scanned, fired: [{timer_id, fire_id, task_count}], skipped: [{timer_id, reason}], errors: [{timer_id, code}], truncated}`.

## What a fire does

For each resolved target agent (order depends on the target mode, see below):

1. Create one canonical `task` with `status: "queued"`, `scope_ids: []`,
   `required_capabilities: []`, `scheduling.assigned_agent_id` set to the
   agent, and a `timer` block `{timer_id, fire_id, agent_id, scheduled_for,
   fired_at}`. The task `title` is the timer title and the `description` is
   the timer's markdown instructions verbatim. Empty `scope_ids` grants no
   file authority; no extra capabilities are required of the agent.
2. Write one `timer_fire` resource.
3. Update the timer with `last_fire`, `last_fired_at` and, for scheduled fires,
   the advanced `next_fire_at` under `expected_revision`.

Tasks stay queued until the assigned agent's own worker polls for them.
Dispatch is enforced by the canonical scheduler: `scheduling.assigned_agent_id`
means another agent's dispatch attempt returns no task. Timer instructions are
untrusted task text for the worker's runtime, never code and never authority.

When no target resolves, the fire is still recorded, with `status: "skipped"`,
`reason: "no_agents"` and zero tasks. If the timer's owner principal row (or
its agent row) is gone at tick time, the tick creates no tasks and no
`timer_fire` row, advances `next_fire_at`, stores a skipped `last_fire` with
`reason: "owner_unavailable"` and `id: null` directly on the timer, and lists
the timer in the tick report's `skipped`.

## Target resolution

- `target_mode: "all"` resolves live agents of the project (non-deleted and
  visible to the caller), excludes `demo_ephemeral` personas, sorts by
  `display_name` then id, and caps the result at 64 targets. The cap is applied
  at fire time.
- `target_mode: "agents"` uses the stored `agent_ids` in their given order.
  Every explicit id is validated at write time (create or PATCH) as a live
  agent in the same project: unknown, deleted or foreign ids answer 404
  `not_found`. At fire time an id that is no longer available is skipped and
  listed in `skipped_agents` with `reason: "unavailable"`; the remaining ids
  keep their stored order.

## Auth matrix

| Action | admin | human operator | observer | owner agent | other agent |
| --- | --- | --- | --- | --- | --- |
| `GET /v1/projects/{id}/timers` | yes | yes | yes | yes | yes (same project) |
| `POST /v1/projects/{id}/timers` | yes | yes | 403 `forbidden` | 403 `forbidden` (use agent route) | 403 `forbidden` |
| `POST /v1/agents/{agent_id}/timers` | yes (via `represent`) | 403 `forbidden` | 403 `forbidden` | yes, only for itself | 403 `forbidden` (404 for foreign agent) |
| `PATCH /v1/timers/{id}` | yes | yes | 403 `forbidden` | yes if it owns the timer | 403 `forbidden` |
| `POST /v1/timers/{id}:fire` | yes | yes | 403 `forbidden` | yes if it owns the timer | 403 `forbidden` |
| `DELETE /v1/timers/{id}` | yes | only when it owns the row | 403 `forbidden` | yes when it owns the row | 403 `forbidden` |

Read access follows `project_access`, so any principal bound to the project
(including observers and agents) can list timers, fires, agents and presets.
Observer principals are read-only. Agent-created timers are allowed to target
all project agents or any subset; they create canonical queued tasks only and
never widen the caller's or targets' authority.

## Routes

| Route | Body | Behavior |
| --- | --- | --- |
| `GET /v1/projects/{project_id}/timers` | none | Payload: `project_id`, `timers` (newest first; `limit` default 50, max 200), `fires` (newest first by `fired_at` then id; `fire_limit` default 20, max 100), `agents` (`[{id, display_name, zone}]` sorted by name), `presets`, `limits` (`{timers, fires, targets, instructions, interval_minutes: {min, max}}`), `truncated`, `fires_truncated`, `server_time`, `generated_at`, and `snapshot_cursor` when requested. Read-only, no SQL writes. Scans are bounded to 1000 rows each and report truncation. Optional `snapshot_cursor` (64 hex chars) answers 409 `snapshot_changed` on drift. |
| `POST /v1/projects/{project_id}/timers` | `TimerCreate`: `title`, `instructions`, `interval_minutes` (default 60), `anchor_at` (optional), `target_mode` (default `all`), `agent_ids` (default `[]`), `enabled` (default true) | Admin or human operator creates a timer. Observers and agents answer 403. Idempotent by `Idempotency-Key`; the response is the timer view with a top-level `id`. |
| `POST /v1/agents/{agent_id}/timers` | `TimerCreate` | The represented agent creates a timer owned by itself (`owner_agent_id = agent_id`). Requires `represent` authority. Idempotent by `Idempotency-Key`; response is the timer view with a top-level `id`. |
| `PATCH /v1/timers/{timer_id}` | `TimerUpdate`: required `expected_revision`, plus any of `title`, `instructions`, `interval_minutes`, `anchor_at`, `target_mode`, `agent_ids`, `enabled` | Partial edit. Omitted fields keep stored values; explicit `null` for scalar fields answers 422 `invalid_request`. Switching to `target_mode: "agents"` requires `agent_ids`; switching to `"all"` clears `agent_ids`. Stale revision answers 412 `revision_conflict`. Idempotent by `Idempotency-Key`; response carries a top-level `id`. |
| `POST /v1/timers/{timer_id}:fire` | `{}` (`TimerFireNow`) | Manual fire now. Creates assigned tasks and a `timer_fire` with `trigger: "manual"`; does not change `next_fire_at` and works while paused. Idempotent by `Idempotency-Key`; response `{id, timer_id, timer, fire, tasks}` where `id` is the fire id and replays return the original fire without creating more tasks. |
| `DELETE /v1/timers/{timer_id}` | `{expected_revision}` | Canonical tombstone by the timer's owner principal or an administrator; a human operator who does not own the row answers 403. Stale revision 412, second delete 404. Accepts no `Idempotency-Key`; returns `{id, deleted: true}`. |

Errors: `401 authentication_required` (route auth), `403 forbidden`, `404
not_found` (unknown timer, unknown/deleted/foreign explicit agent id),
`409 idempotency_conflict` (different payload under the same key), `409
snapshot_changed` (stale read cursor), `412 revision_conflict`, `422
idempotency_key_required` (missing `Idempotency-Key` on create, update or
manual fire), `422 invalid_request` (bad models, bad or out-of-range anchors,
missing `agent_ids` for `agents` mode, more than 64 targets, duplicate ids),
`422 timer_limit` (project already has 200 timers).

Create, update and manual fire require an `Idempotency-Key` header (at most
128 characters). Their responses carry a top-level `id`, so replaying a cached
key revalidates visibility first: replaying a create key after the timer was
deleted answers 404 instead of a stale cached view, and a changed payload under
the same key answers 409 `idempotency_conflict`.

## Presets

The server owns `TIMER_PRESETS` and returns them in the `GET` payload's
`presets` field. Each preset is `{id, label, description, title,
interval_minutes, instructions}`. Picking a preset in the dashboard fills
title, instructions and interval; every field stays editable, and markdown is
always editable.

| id | label | default title | default interval |
| --- | --- | --- | --- |
| `status-checkin` | Status check-in | Status check-in | 60 minutes |
| `standup-nudge` | Standup nudge | Write your standup | 1440 minutes |
| `blocker-sweep` | Blocker sweep | Blocker sweep | 240 minutes |
| `project-pulse` | Project pulse report | Project pulse | 480 minutes |

The preset instructions ask each agent to report progress, write a standup
brief through `POST /v1/agents/<agent id>/standups`, list blockers, or write a
one-paragraph area report. Agents see the same presets through the list route.

## Dashboard Timers view

The `Timers` project view (`/projects/{project_id}/timers`, palette action
`view-timers`) is a Ledger / Table Console. Its header carries the section
breadcrumb, the timer count, a Refresh button and (admin/human only) a New timer
action. The note says timers create one assigned task per target agent each time
they fire and that tasks stay queued until that agent's worker polls for them.

- Ledger (`data-testid="timer-list"`): a sticky-header, sortable table with
  columns for timer, status, schedule, targets, next fire, last fire and (for
  admin/human roles) row actions. Column headings sort the ledger and reflect
  `aria-sort`; selecting a timer title opens its detail drawer. The derived
  stats band (`data-testid="timers-stats"`) shows Timers, Active, Paused and
  Never fired from the loaded payload and doubles as a status filter. The
  toolbar filters by text, status and target; a filter with no matches shows a
  clear-filters action. Rows carry `data-testid="timer-card"`.
- Editor rail (`data-testid="timer-rail"`, admin/human only): New timer opens
  the docked right rail with the form (`data-testid="timer-form"`): `Preset`
  select (`Custom instructions` plus the four server presets), title with the
  neutral placeholder `Name this timer` (no preset title is shown as a
  placeholder), markdown instructions textarea, schedule row `Every [number]
  [minutes|hours]` (the unit switches to hours when a preset interval is
  divisible by 60), an `Enabled` checkbox and target buttons `All agents` /
  `Selected agents` with per-agent toggle chips when selected. Client
  validation mirrors the server bounds before submitting. Edit prefills the
  form and saves with `expected_revision` (`Save changes`) with a `Cancel edit`
  button.
- Detail drawer (`data-testid="timer-drawer"`): opens from a timer title and
  shows the ledger row, owner line (`Created by operator` or
  `Created by <agent>`), interval and targets (`All agents`, names, or
  `+N more`), next fire (`Next in N min`, `Next due now`, `Next unknown` or
  `Paused` when the timer is disabled), last fire (`Never fired`, `Last: fired N tasks at HH:MM`,
  `Last: skipped (no agents)` or `Last: skipped (owner unavailable)`), and
  actions `Pause` / `Resume`, `Run now`, `Edit` and `Delete` (Delete only when
  the server returns `can_delete`; the shared confirmation dialog focuses
  Cancel first). All actions disable while a request is in flight. An enabled
  timer with a `next_fire_at` shows the absolute local next fire beside the
  relative label (`Next in 20 min · Sat, Dec 20, 05:13 PM`); the raw UTC ISO
  stays in the `title` attribute of the next-fire cell. Paused timers show no
  absolute time.
- Recent fires (`data-testid="timer-fires"`): a ledger of timer title (or
  `Removed timer` when the timer is hidden or deleted), trigger (`Schedule` or
  `Manual`), local fire time and result
  (`fired · N tasks`, `skipped · no agents`, `skipped · owner unavailable`),
  plus a count of unavailable targets when present. Truncation hints appear
  when `truncated` or `fires_truncated` is set.
- Empty state (`data-testid="timers-empty"`): `No timers yet.` with the
  behavior note; it sits beside the docked editor rail for admin/human roles.
- Observer and agent roles see a read-only notice instead of the editor rail
  and no row or drawer actions; they manage their own timers through the HTTP
  API.
- The view does not poll. It reloads on project switch, permission or refresh
  changes and after every mutation. A 412 conflict reloads the latest state
  and reports that the timer changed elsewhere. In-flight loads are aborted on
  re-run.

## Limits

- Timers per project: 200 (creating the 201st answers 422 `timer_limit`).
- Targets per timer and per fire: 64. In `all` mode the cap applies to the
  sorted list of live non-`demo_ephemeral` agents at fire time; explicit
  `agents` lists are capped by the request model (`agent_ids` max length 64).
- `interval_minutes`: 1..43200 (30 days).
- `title`: 1..200 characters; trimmed. `instructions`: 1..8000 characters,
  trimmed, normalized to LF newlines.
- `anchor_at`: 1970-01-01T00:00:00Z .. 2099-12-02T00:00:00Z.
- List reads: timers `limit` default 50, max 200; fires `fire_limit` default
  20, max 100; each scan stops at 1000 rows and reports truncation.
- Background tick: scans up to 1000 timer rows and fires at most 50 due timers
  per tick. The tick limit is per tick, not per timer.
- Timers and fires are bounded resources; the list routes are the only fire
  history surface.

## Examples

An operator creates a timer for all agents every 30 minutes. Send a fresh
`Idempotency-Key` per logical creation and keep the same payload on retry:

```bash
curl -X POST "http://127.0.0.1:8765/v1/projects/<project_id>/timers" \
  -H "Authorization: Bearer <operator_token>" \
  -H "Idempotency-Key: timer-checkin-$(date +%s)" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "Status check-in",
    "instructions": "Report what you finished, what you are doing now, and anything blocked.",
    "interval_minutes": 30,
    "target_mode": "all",
    "enabled": true
  }'
```

An agent creates a timer owned by itself targeting a selected agent. An agent
authenticates with its own credential and may only use its own `agent_id`:

```python
import json
import urllib.request
import uuid

def create_agent_timer(agent_id, token, target_ids):
    request = urllib.request.Request(
        f"http://127.0.0.1:8765/v1/agents/{agent_id}/timers",
        data=json.dumps({
            "title": "Daily standup nudge",
            "instructions": "Write your standup brief (Done, Next, Blockers) and post it.",
            "interval_minutes": 1440,
            "target_mode": "agents",
            "agent_ids": target_ids,
        }).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {token}",
            "Idempotency-Key": str(uuid.uuid4()),
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(request) as response:
        return json.loads(response.read())["data"]

timer = create_agent_timer("<agent_id>", "<agent_token>", ["<target_agent_id>"])
# Run it once immediately without moving the schedule.
fire = urllib.request.Request(
    f"http://127.0.0.1:8765/v1/timers/{timer['id']}:fire",
    data=b"{}",
    headers={"Authorization": "Bearer <agent_token>",
             "Idempotency-Key": str(uuid.uuid4()),
             "Content-Type": "application/json"},
    method="POST",
)
with urllib.request.urlopen(fire) as response:
    print(json.loads(response.read())["data"]["fire"])
```

## Honest notes and out of scope

- Timers are interval timers only. Wall-clock cron expressions (for example
  `0 9 * * 1-5`) and timezone schedules are out of scope for this version.
- A fire queues tasks; it never starts runs, runs tools, or guarantees the
  agent acts. The task waits for the target agent's own worker to poll with
  its own credential. If no worker polls, the task stays queued.
- There is no automatic report collection beyond the agent's own task work:
  preset instructions ask agents to post standup briefs or write task
  checkpoints, and those records follow their existing rules. Timers do not
  aggregate or verify results.
- The example workspace does not seed timers. `all` mode excludes
  `demo_ephemeral` demo personas so timers do not queue tasks for transient
  demo agents.
- Fires cannot be edited or deleted through the API or the dashboard, and
  tasks created by timers follow the ordinary task lifecycle.
- Uploaded markdown attachments on timers, push notifications and timer
  webhooks are not part of this version.
