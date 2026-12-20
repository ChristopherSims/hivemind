# Scheduled timers

Timers check in on project agents on an interval or a cron schedule. Operators
(admin or human) and agents can create a timer for themselves; the background
timer tick fires due timers and creates one canonical queued task per resolved
target agent, assigned to that agent. A timer can also skip busy agents before
creating tasks, send a best-effort webhook after a fire, and report a
fire digest. Webhooks are loopback plain HTTP by default; an operator can
opt into allowlisted remote HTTPS with a private integration policy. The target agent's own polling worker picks the task up through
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
| `interval_minutes` | 1..43200 (30 days), default 60; must stay at the default 60 when `cron` is set |
| `anchor_at` | UTC anchor timestamp; defaults to creation time |
| `target_mode` | `all` or `agents` |
| `agent_ids` | explicit target agent ids (empty for `all`) |
| `enabled` | false pauses scheduled fires; manual fire still works |
| `cron` | optional 5-field cron expression, at most 128 characters; mutually exclusive with a non-default `interval_minutes` |
| `timezone` | IANA zone name for cron evaluation, at most 64 characters, default `UTC`; requires `cron` |
| `schedule_kind` | `cron` when `cron` is set (informational) |
| `conditions` | optional `{skip_if_agent_busy: bool}` object |
| `webhook_url` | optional loopback URL, or allowlisted remote https URL when the operator policy enables it, for a single post-fire POST |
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
| `skipped_agents` | agents skipped at fire time: explicit ids that were unavailable (`reason: "unavailable"`) or targets busy when `skip_if_agent_busy` is on (`reason: "busy"`) |
| `instructions_sha256` | canonical digest of the timer instructions used for this fire |
| `webhook_result` | when a webhook was configured and delivery was attempted: `{status: "attempted", "sent" or "failed", http_status: integer or null}`; absent when no webhook is set |

Fires are immutable. Deleting a timer leaves its existing `timer_fire` rows
and tasks in place.

## Schedule semantics

Timers support an anchored interval schedule or a wall-clock cron schedule.

- An interval timer's schedule is anchored at `anchor_at` and repeats every
  `interval_minutes`.
- The first fire is the first slot strictly after the current time:
  `anchor + (floor((now - anchor) / interval) + 1) * interval` when
  `now >= anchor`, otherwise `anchor` itself.
- On a scheduled fire the next slot is the first slot strictly after the tick
  time. Slots missed while the service was down are skipped: there is no
  catch-up burst, so after downtime a timer fires once and moves on. This holds
  for cron timers too; a missed cron slot is not replayed.
- Manual fire (`POST /v1/timers/{timer_id}:fire`) fires immediately and never
  moves `next_fire_at`.
- Disabled (paused) timers never fire on schedule; manual fire still works.
  Re-enabling a timer, or changing `interval_minutes`, `anchor_at`, `cron` or
  `timezone`, recomputes `next_fire_at` from the schedule and the current time.
  Editing title, instructions, targets, conditions or `webhook_url` keeps
  `next_fire_at`.
- `anchor_at` must be a real UTC timestamp between 1970-01-01T00:00:00Z and
  2099-12-02T00:00:00Z (the upper bound leaves room for one full 30-day
  interval before 2100). Impossible dates and out-of-range values answer 422
  `invalid_request`.

### Cron schedules and timezones

Create or edit a timer with `cron` (at most 128 characters) and optional
`timezone` (at most 64 characters, default `UTC`) instead of an interval. When
`cron` is set, `interval_minutes` must stay at its default 60; sending a
different interval answers 422. `timezone` requires `cron`: sending a timezone
on an interval timer answers 422, and an explicit null `timezone` is rejected.

Cron syntax is a closed 5-field subset implemented in `hivemind/cron.py` with
only the Python standard library:

- Fields in order: `minute` (0-59), `hour` (0-23), `day-of-month` (1-31),
  `month` (1-12), `day-of-week` (0-7, where 7 aliases Sunday 0). Exactly five
  whitespace-separated fields are required; the expression must be at most 128
  characters.
- Each field accepts `*`, `*/n`, a single number `a`, a range `a-b`, a stepped
  range `a-b/n` (a single value with `/n` runs to the field maximum), and
  comma-separated lists of those parts. Only ASCII digits `0-9` are accepted;
  step values must be at least 1 and ranges must stay inside the field bounds.
- There are no month or weekday names, no seconds field, no `L`, `W` or `#`
  tokens, and no `@daily`-style aliases.
- **All five fields are combined with AND.** In particular, when both
  day-of-month and day-of-week are restricted (neither matches every value), a
  local date must match both fields. This differs from Vixie cron's OR behavior
  for that pair and is deliberate.
- `next_fire` evaluates in the requested IANA zone by converting each candidate
  UTC minute with `zoneinfo` and searching forward at most 366 days; no match
  inside that window raises 422.
- Timezone names are validated before any zone data is loaded: they must match
  `^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$`, be at most 64 characters, have
  no surrounding whitespace, and not contain Windows reserved device names
  (`CON`, `PRN`, `AUX`, `NUL`, `COM1`-`COM9`, `LPT1`-`LPT9`). `UTC` and
  `Etc/UTC` use the stdlib UTC offset and always work. Other zones load through
  `zoneinfo`; on Windows that needs the optional `tzdata` package, and when the
  zone cannot be loaded the request fails closed with 422.

Stored cron timers carry `cron`, `timezone` and `schedule_kind: "cron"`. On
`PATCH`, sending `cron: ""` clears `cron`, `timezone` and `schedule_kind` and
returns the timer to its interval schedule; changing `timezone` without an
existing `cron` answers 422.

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

### Skip-if-busy condition

`conditions` is an optional strict object on `TimerCreate`/`TimerUpdate` with
one boolean key, `skip_if_agent_busy` (default false). `PATCH` merges supplied
condition keys into the stored object.

When `skip_if_agent_busy` is true, a fire computes the busy agents in the
project before creating tasks: an agent is busy when it has a live task
execution, meaning a visible non-terminal task (`status` not in `completed`,
`failed`, `cancelled`) whose `execution` object is present, has no `ended_at`,
and names the agent in `scheduling.assigned_agent_id` or
`execution.agent_id`. The scan reads at most the newest 1000 task rows in the
project. Busy targets are removed from the fire and listed in `skipped_agents`
with `reason: "busy"`.

If every resolved target is busy, no tasks are created and the fire is still
recorded with `status: "skipped"` and `reason: "no_agents"`; `skipped_agents`
shows the busy targets. Busy skips do not defer a task to a later fire.

### Webhooks

A timer may set `webhook_url` (at most 2048 characters). Loopback plain HTTP
is always allowed without an operator policy; remote HTTPS is allowed only
when the operator enables a private webhook policy and the URL matches an
allowlisted prefix. A stored `webhook_url` cannot be cleared: on `PATCH`, an
explicit `null` answers `422 invalid_request` and an empty string answers `422
invalid_webhook_url`. Replace the URL to change it, or delete the timer; the
dashboard refuses to empty a stored URL and asks for a replacement (see
[Dashboard Timers view](#dashboard-timers-view)). Validation is strict (`422
invalid_webhook_url` on failure):

- scheme must be `http` for loopback hosts and `https` for remote hosts;
- loopback hosts are `127.0.0.1`, `localhost` and `::1`, and require an
  explicit port in 1..65535; loopback plain HTTP validation is unchanged;
- remote URLs and remote allowlist entries are lowercased before validation and
  matching, so uppercase letters are accepted and matched case-insensitively. The
  lowercased hostname must be a plain DNS name: 1..253 characters total, at least two
  labels, each label 1..63 characters from `a-z`, `0-9` and `-`, no leading or trailing
  hyphen, no trailing dot and a final label that is not all digits. IP literals,
  numeric-only host forms such as `2130706433`, `127.1` or `0177.0.0.1`, wildcards
  (`*`), underscores (`_`), consecutive dots and non-ASCII hosts are rejected;
- remote URLs and remote allowlist entries must use plain printable ASCII
  paths without percent-escapes (`%`), backslashes (`\`), `?` or `#`. Path
  segments equal to `.` or `..` are rejected; the only allowed path
  characters are ASCII letters, digits and `-_.~/:@+,;=!$&()*'`;
- an omitted port means 443; an explicit port must be in 1..65535, so
  `https://hooks.example.test:0/timers` is rejected;
- no userinfo (`user:pass@`), no query string, no fragment, and no whitespace
  or control characters in either loopback or remote URLs.

The remote policy lives in the private integration configuration file, never
in an API request:

```json
{
  "timers": {
    "webhook": {
      "enabled": true,
      "allowed_urls": ["https://hooks.example.test/timers"],
      "timeout_seconds": 5,
      "signing_secret_file": "/private/path/webhook-secret"
    }
  }
}
```

`allowed_urls` accepts at most 16 `https` base prefixes. A remote URL matches
only when its scheme, lowercase host and effective port (default 443) equal an
allowlist entry and its path either equals the prefix or starts with the
prefix followed by `/`. For example, `https://hooks.example.test/timers`
matches `/timers` and `/timers/job-1` but not `/timersx` or `/other`.
`timeout_seconds` defaults to 5 and accepts 1..15; when the policy is enabled
the policy timeout is used for both loopback and remote deliveries, otherwise
loopback delivery keeps the 3 second timeout. `signing_secret_file` is read
once at install time; it must be readable and contain 1..256 bytes after
stripping, and an unreadable, empty or oversized file fails install. The
secret and its path are never returned by an endpoint or included in error
messages: an unreadable secret file raises a generic `ValueError` with no
chained cause (`__cause__` is `None`) and a message that does not include the
path, and the policy and runtime reprs omit both the secret bytes and the
secret file path.

To rotate the signing secret, replace the contents of the secret file and
restart the service (or reinstall the integration configuration so the file is
read again). The old secret stops verifying immediately on the next restart
because the file is read only at install time, so coordinate the receiver's
secret update with the restart. The secret file is private operator state:
keep it out of version control and readable only by the service account, and
keep its stripped contents at 1..256 bytes.

After a fire commits (scheduled tick or manual `:fire`), the server makes one
POST to the URL with a compact JSON payload
`{"timer_id", "fire_id", "status", "task_count", "fired_at"}`, a
`Content-Type: application/json` header, `User-Agent:
hivemind-timer-webhook/1`, `X-Hivemind-Event: timer.fire`, and, when a signing
secret is configured, `X-Hivemind-Signature: sha256=<hex>` where `<hex>` is
the HMAC-SHA256 of the exact request body bytes using the stripped secret. No
response body is stored. The HTTP client disables environment proxies,
rejects redirects (a 3xx is a failure) and verifies TLS certificates with the
default stdlib context; no redirect target is ever followed.

A receiver verifies the signature over the raw request body bytes, before any
JSON parsing, and compares in constant time:

```python
import hashlib
import hmac


def verify_hivemind_webhook(secret: bytes, body: bytes, signature_header: str) -> bool:
    # secret: stripped contents of the signing secret file
    # body: raw request body bytes exactly as received
    # signature_header: value of the X-Hivemind-Signature header
    expected = "sha256=" + hmac.new(secret, body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature_header)
```

Before any transport call for a non-loopback host the server resolves the
host and requires every returned address to be a globally routable unicast
address in a public range: all `getaddrinfo` answers must pass. Private,
loopback, link-local, reserved, multicast, unspecified, IPv6 site-local,
IPv4-mapped, 6to4 and Teredo answers, and special-purpose ranges such as
`192.88.99.0/24` and `192.0.0.0/24`, fail closed with no send, as do an empty
answer and resolution failures. This check has a residual DNS-rebinding
caveat: the public-address check and the subsequent connection resolve
separately, so a hostile DNS server could answer with a public address at
check time and a private address at connect time. Operators should allowlist
hostnames they control and whose DNS answers are stable.

Delivery is **at most once attempted, not guaranteed success**. Before any
network send the server persists a durable `webhook_result: {status:
"attempted", http_status: null}` marker on the fire row with compare-and-swap;
if that marker cannot be saved the webhook is not sent. After the attempt the
final `{status: "sent"|"failed", http_status}` is saved (2xx answers count as
sent). Replays and repeated idempotent calls see the existing `webhook_result`
and never resend. There are no retries, backoff or delivery queue; a failed
delivery never changes the fire status or fails the tick. Fire views include
`webhook_result` when delivery was attempted; fire digest entries never include
`webhook_result`.

### Fire digest

`GET /v1/projects/{project_id}/timers/{timer_id}/digest` returns a read-only
digest of recent fires for one timer in the path project:

- `limit` defaults to 20 and accepts 1..50.
- The server reads the newest 200 `timer_fire` rows in the project, filters to
  this timer and sorts newest first by fire time then id. `truncated` is true
  when the 200-row scan clipped, when more matching fires exist than `limit`, or
  when a fire lists more than 50 task ids.
- Each entry is `{fire_id, fired_at, trigger, status, tasks}` and carries no
  `webhook_result`. Each task entry is `{task_id, status}`, or `{task_id,
  status: "missing"}` when the task id no longer resolves for the caller.
  `execution_status` is included **only** when the task's canonical execution
  checkpoint carries a non-empty status string; canonical checkpoints record
  none, so the field is normally omitted rather than invented.
- Any principal with project access may read it; a missing timer or one from
  another project answers `404 not_found`. It accepts no `Idempotency-Key` and
  writes nothing.

## Target resolution

- `target_mode: "all"` resolves agents from a bounded scan of at most 1000
  non-deleted agent rows visible to the caller in the project, excludes
  `demo_ephemeral` personas, sorts by `display_name` then id, and caps the
  result at 64 targets. The scan does not filter by agent `status` (for example
  `inactive` or `terminated`); only `demo_ephemeral` is excluded. The cap is
  applied at fire time.
- `target_mode: "agents"` uses the stored `agent_ids` in their given order.
  Every explicit id is validated at write time (create or PATCH) as a
  non-deleted, visible agent in the same project: unknown, deleted or foreign
  ids answer 404 `not_found`. Explicit ids are not filtered for `status` or
  `demo_ephemeral`. At fire time an id that is no longer non-deleted and
  visible (or falls outside the bounded 1000-row agent scan) is skipped and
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
| `POST /v1/projects/{project_id}/timers` | `TimerCreate`: `title`, `instructions`, `interval_minutes` (default 60), `anchor_at` (optional), `target_mode` (default `all`), `agent_ids` (default `[]`), `enabled` (default true), optional `cron`, `timezone`, `conditions`, `webhook_url` | Admin or human operator creates a timer. Observers and agents answer 403. Idempotent by `Idempotency-Key`; the response is the timer view with a top-level `id`. |
| `POST /v1/agents/{agent_id}/timers` | `TimerCreate` | The represented agent creates a timer owned by itself (`owner_agent_id = agent_id`). Requires `represent` authority. Idempotent by `Idempotency-Key`; response is the timer view with a top-level `id`. |
| `PATCH /v1/timers/{timer_id}` | `TimerUpdate`: required `expected_revision`, plus any of `title`, `instructions`, `interval_minutes`, `anchor_at`, `target_mode`, `agent_ids`, `enabled`, `cron`, `timezone`, `conditions`, `webhook_url` | Partial edit. Omitted fields keep stored values; explicit `null` for scalar fields answers 422 `invalid_request`, and an explicit empty `webhook_url` answers 422 `invalid_webhook_url`, so a stored webhook URL cannot be cleared. Switching to `target_mode: "agents"` requires `agent_ids`; switching to `"all"` clears `agent_ids`. `cron: ""` clears `cron`, `timezone` and `schedule_kind` back to the interval schedule; a timezone without stored cron answers 422; `conditions` keys merge into stored conditions. Stale revision answers 412 `revision_conflict`. Idempotent by `Idempotency-Key`; response carries a top-level `id`. |
| `POST /v1/timers/{timer_id}:fire` | `{}` (`TimerFireNow`) | Manual fire now. Creates assigned tasks and a `timer_fire` with `trigger: "manual"`; does not change `next_fire_at`, works while paused, and applies `conditions` and `webhook_url`. Idempotent by `Idempotency-Key`; response is `{id, timer_id, timer, fire, tasks}` plus a top-level `webhook` descriptor `{url, payload, fire_id}` when `webhook_url` is configured. `id` is the fire id; replays return the original fire without creating more tasks or resending a webhook. |
| `GET /v1/projects/{project_id}/timers/{timer_id}/digest` | none | Read-only digest of recent fires and task statuses for one timer: `{timer_id, fires, truncated}`, `limit` default 20 max 50; see [Fire digest](#fire-digest). Accepts no `Idempotency-Key`. |
| `DELETE /v1/timers/{timer_id}` | `{expected_revision}` | Canonical tombstone by the timer's owner principal or an administrator; a human operator who does not own the row answers 403. Stale revision 412, second delete 404. Accepts no `Idempotency-Key`; returns `{id, deleted: true}`. |

Errors: `401 authentication_required` (route auth), `403 forbidden`, `404
not_found` (unknown timer, unknown/deleted/foreign explicit agent id),
`409 idempotency_conflict` (different payload under the same key), `409
snapshot_changed` (stale read cursor), `412 revision_conflict`, `422
idempotency_key_required` (missing `Idempotency-Key` on create, update or
manual fire), `422 invalid_request` (bad models, bad or out-of-range anchors,
missing `agent_ids` for `agents` mode, more than 64 targets, duplicate ids),
`422 timer_limit` (project already has 200 timers), `422 invalid_webhook_url`
(non-loopback, https, missing port, port 0, query, fragment, credentials,
control characters, percent-escapes, backslashes, `.` or `..` path segments,
malformed hosts, or a remote URL not matching the enabled operator
allowlist), `422` schema errors for cron/timezone (an unknown zone, non-ASCII
or 5-field-invalid cron, non-UTC zone without usable zone data, timezone
without cron, or a non-default interval with cron).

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
  placeholder), markdown instructions textarea, schedule mode radio group
  `Interval` / `Cron`, and the schedule fields for the selected mode. Interval
  mode has `Every [number] [minutes|hours]` (the unit switches to hours when a
  preset interval is divisible by 60). Cron mode has a 5-field cron expression
  input (helper text names the five fields and the example `0 9 * * 1-5`) and an
  IANA timezone input defaulting to `UTC` labelled that UTC works everywhere and
  non-UTC needs tzdata on Windows. Switching an interval timer to cron sends
  `interval_minutes: 60`; switching a stored cron timer back to interval sends
  `cron: ""` to clear cron and timezone. Below the schedule is the
  `Skip agents with an active execution` checkbox (`conditions.skip_if_agent_busy`)
  with the helper explaining busy targets are skipped for that fire, an `Enabled`
  checkbox, and an optional `Webhook URL` input with helper text: loopback
  `http://127.0.0.1:<port>/...` works by default, remote https URLs work only when
  the operator allowlisted the URL prefix, and delivery is attempted once after
  the fire commits. Emptying a stored webhook URL while editing is refused
  inline (`Webhook URL cannot be removed here; enter a replacement URL or keep
  the existing one.`) because the API cannot clear it. Target buttons `All agents`
  / `Selected agents` with per-agent toggle chips appear when selected. Client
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
  `Manual`), local fire time, result
  (`fired · N tasks`, `skipped · no agents`, `skipped · owner unavailable`), a
  count of unavailable targets when present, and a `Webhook` column badge from
  `webhook_result` (`delivered (HTTP 200)`, `failed (HTTP 500)`,
  `attempted; outcome unknown`, or `not recorded` when no result is present;
  unknown is never shown as success). Truncation hints appear when `truncated`
  or `fires_truncated` is set.
- Fire digest (`data-testid="timer-digest-panel"`): the `Digest` button on each
  ledger row opens a read-only panel below the fires table from
  `GET /v1/projects/{id}/timers/{timer_id}/digest?limit=20`, newest fires first:
  trigger, status, fire time and per-fire task ids and statuses
  (`execution_status` appears only when a checkpoint carries one). The panel is
  labelled read-only, has a Close button, shows
  `Truncated: the server limited the fires or tasks in this digest.` when
  `truncated` is set, and does not include webhook results. Opening it writes
  nothing.
- Empty state (`data-testid="timers-empty"`): `No timers yet.` with the
  behavior note; it sits beside the docked editor rail for admin/human roles.
- Observer and agent roles see a read-only notice instead of the editor rail
  and no row or drawer actions; they manage their own timers through the HTTP
  API.
- The view does not poll. It reloads on project switch, permission or refresh
  changes and after every mutation. A 412 conflict reloads the latest state
  and reports that the timer changed elsewhere. In-flight loads are aborted on
  re-run.
- Known UI limit: a stored webhook URL cannot be cleared from the form or the API
  (enter a replacement URL or delete the timer). The form checks the 5-field cron
  layout and timezone pattern client side; the server remains the authority for
  cron fields, bounds and zone data.

## Limits

- Timers per project: 200 (creating the 201st answers 422 `timer_limit`).
- Targets per timer and per fire: 64. In `all` mode the cap applies to the
  sorted list of non-`demo_ephemeral` agents from the bounded non-deleted
  visible scan at fire time; explicit `agents` lists are capped by the request
  model (`agent_ids` max length 64).
- `interval_minutes`: 1..43200 (30 days); must stay at the default 60 when `cron` is set.
- `cron`: at most 128 characters, exactly five fields, ASCII digits only, no names; `timezone`: at most 64 characters of validated IANA-style ASCII, default `UTC`.
- `webhook_url`: at most 2048 characters, loopback plain HTTP with explicit port and no query, fragment or credentials; or remote HTTPS matching an enabled operator allowlist prefix (max 16 entries, case-insensitive DNS hostname validated after lowercasing, plain ASCII path without percent-escapes/backslashes/`.`/`..` segments, port 1..65535 with omitted port equal to 443, public-DNS gate, optional HMAC signature); a stored URL cannot be cleared via `PATCH`.
- `conditions`: only `skip_if_agent_busy` (boolean); the busy scan reads at most the newest 1000 task rows.
- Fire digest: `limit` default 20, max 50; reads at most the newest 200 project fires and 50 tasks per fire, reporting `truncated`.
- `title`: 1..200 characters; trimmed. `instructions`: 1..8000 characters,
  trimmed, normalized to LF newlines.
- `anchor_at`: 1970-01-01T00:00:00Z .. 2099-12-02T00:00:00Z.
- List reads: timers `limit` default 50, max 200; fires `fire_limit` default
  20, max 100; each scan stops at 1000 rows and reports truncation.
- Background tick: scans up to 1000 timer rows and fires at most 50 due timers
  per tick. The tick limit is per tick, not per timer.
- Timers and fires are bounded resources; the list routes and the fire digest
  are the only fire history surfaces.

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

- Cron support is the closed 5-field subset above: numeric fields only, ASCII
  digits only, no names, seconds, `L`, `W` or `#` tokens, and day-of-month joins
  day-of-week with AND rather than Vixie cron's OR. Non-UTC zones rely on stdlib
  `zoneinfo`; on Windows the optional `tzdata` package is required for them and
  an unavailable zone fails closed with 422.
- A fire queues tasks; it never starts runs, runs tools, or guarantees the
  agent acts. The task waits for the target agent's own worker to poll with
  its own credential. If no worker polls, the task stays queued.
- There is no automatic report collection beyond the agent's own task work and
  the bounded fire digest: preset instructions ask agents to post standup
  briefs or write task checkpoints, and those records follow their existing
  rules. Timers do not aggregate, score or verify results, and the digest omits
  `execution_status` unless a canonical checkpoint carries one.
- Webhooks are loopback plain HTTP by default: no query strings, fragments or
  credentials in the URL, allowlisted remote HTTPS only when the operator
  enables the private `timers.webhook` policy, no redirect following, no
  environment proxies and no retries. Remote hosts pass a public-DNS gate, but
  DNS rebinding between the check and the connection remains a residual risk.
  Delivery is a single best-effort POST guarded by a durable `attempted`
  marker (at most once attempted, not guaranteed success).
- `skip_if_agent_busy` is a bounded heuristic over at most 1000 recent task
  rows; when every target is busy the fire is recorded as skipped with reason
  `no_agents` and the busy targets in `skipped_agents`.
- The example workspace does not seed timers. `all` mode excludes
  `demo_ephemeral` demo personas so timers do not queue tasks for transient
  demo agents; explicit `agents` lists are not filtered for `demo_ephemeral`.
- Fires cannot be edited or deleted through the API or the dashboard, and
  tasks created by timers follow the ordinary task lifecycle.
- Uploaded markdown attachments on timers and push notifications are not part
  of this version.
- A stored `webhook_url` cannot be cleared through `PATCH` (explicit `null`
  answers 422 `invalid_request`, an empty string answers 422
  `invalid_webhook_url`); the dashboard refuses to empty a stored URL and asks
  for a replacement. Delete the timer if the webhook is no longer wanted.
