# Live agent studio

Administrators can open [Decisions](decisions.md) from the pixel fairy in the
Workfloor toolbar. A recommendation animates independently of operator packets
and never marks an agent as working. Replay is local to the browser.

The dashboard's **Live studio** view (`/projects/{id}/studio`) answers one
question continuously: *who is working right now, and what does the runtime
report?* It is built entirely from projections the caller may already read, so
it never widens authorization.

## 1. Contract

| Surface | Purpose |
| --- | --- |
| `GET /v1/projects/{id}/agent-studio` | One bounded, snapshot-fenced studio aggregate (read-only) |
| `GET /v1/projects/{id}/agents:stream` | Optional presence SSE, unchanged, still default-off |
| `GET /v1/projects/{id}/runs/{runId}:stream` | Live run trajectory used by the run cockpit |
| `GET /v1/projects/{id}/agent-studio` preview field | Describes the *policy* only; carries no URL |

The aggregate re-authenticates under the store lock (`app.state.authenticate_request`),
re-checks `Service.project_access`, and binds `snapshot_cursor` through
`app.state.checked_snapshot` exactly like the other workspace aggregates. It
registers no mutation route and accepts no body.

Roster entries come from `agent_activity.activity_roster` (the same projection
as `GET /v1/agents`), assignments from `store.list`/`store.task_view` (private
evidence redaction included), runs from `store.list` (visibility included), and
activity only from `events` rows whose `run_id` is readable *now*. Private runs,
hidden tasks, and their derived text are never emitted.

## 2. Evidence discipline

- **Presence is heartbeat recency.** The response states its basis
  (`last_seen_at_heartbeats`) and the thresholds it used (`15s` online, `30s`
  stale). An online run is not attestation of capture or work.
- **Summaries and tool detail are agent self-reports.** The UI labels them
  (`Agent self-report`, `task checkpoint`) next to the text.
- **Progress is passed through, never derived.** A missing self-report renders
  `Progress unknown`, never `0%`.
- **Activity labels are structural.** The server turns event *shapes* into short
  labels (`Started apply_patch`, `Edited src/header.tsx`), clipped and bounded;
  free-text fields that are not structural (`decision`, `conversation`,
  `correction`) are reduced to their event class, not echoed.
- **Unknown stays unknown.** An agent with no visible run reports
  `run_id: null`, `presence: "unknown"`; nothing is guessed from silence.

## 3. Header status bar

A compact **Agent status** control sits in the header's top-right. It reads the
same studio projection the tab renders, so the two can never disagree:

- the trigger shows the fleet state without opening anything: `N working`
  (non-terminal runs, excluding attention), else `N online` from measured
  heartbeats, else the roster size; the attention count rides beside it, and a
  green dot appears only when a heartbeat measured at least one online agent
  (no dot for unknown);
- the popover lists agents grouped as **Needs attention** → **Working** →
  **Idle or offline**, each row showing the presence pip, the display name, and a
  one-line status (live tool → current task → reported summary → presence);
- a row opens the studio focused on that agent; the sticky header carries the
  `Studio` jump, and the footer states that presence is heartbeat recency, not
  verified work.

It performs no fetch of its own and no client-side polling; like every other
indicator it refreshes with the parent's snapshot invalidation. Relative ages
tick only while the panel is open. Escape and outside clicks close it, and the
trigger label says `Agents` until a snapshot exists rather than inventing
`0 agents`.

**Mobile.** At ≤800 px the header switches to a fixed two-row grid, so the bar is
mounted in the sticky tab strip instead, at the strip's default scroll position. Its
panel becomes a bottom sheet spanning the viewport rather than a 320 px anchored
popover. There is exactly one mount at a time (chosen by the shell's media query), so
the test id and the ARIA state never duplicate.

**Closed pill on mobile.** The tab-strip button carries the same reading, so the
working/online count is visible without opening the sheet; opening it remains
optional for the per-agent list.

**Jump to the studio.** The panel header is sticky and carries one `Studio`
control (plus the sample age), so the studio is one tap away from the top of the
sheet -- no scrolling past the agent groups on a phone. The footer holds only the
presence disclaimer. It routes through the same `openStudio()` the rows use, so
the studio opens unfocused and closes the panel in one action.

## 3a. Capture health

Capture is a **separate measurement** from presence, and the studio never conflates
them. `agent_studio._capture` projects the run's own `capture_health` (written by the
agent heartbeat and by canonical gap detection) into:

| State | Meaning | Rendering |
| --- | --- | --- |
| `healthy` | the runtime reported no gaps | green tag |
| `gaps` | missing source sequences and/or quarantined events | warning tag + the counts |
| `unknown` | nothing measured, or off-vocabulary | muted tag, never green |

`unknown` is the floor: a run that never heartbeated capture state reads *capture
unmeasured*, and `captureIsTrustworthy()` returns false for anything but `healthy`, so
an online agent with a degraded capture path cannot pass for a verified one. Each
agent's tag appears in the agent-tab live strip and the agent card; the studio totals show
fleet `capture gaps` and `capture unmeasured` counts beside the presence counts.

**In the run cockpit.** The same measurement reaches the operator where a gap is
actually investigated. The run stream (`GET …/runs/{runId}:stream`) now carries a
bounded `capture_health` block on `run.snapshot` -- `state`, `basis` (`run_capture_health`),
`missing_source_sequences` (`source_id`, `from`, `to`), a truncation flag, and any
quarantined-event count -- and emits a separate `capture.changed` frame when it changes,
so a measurement is never folded into a status change or read as progress. The
projection is `run_stream._capture_view`: it reads the run's own canonical
`capture_health`, never infers one, caps the gap list at 8 rows and each source id at
200 characters, and drops malformed rows instead of coercing them. A run that never
reported reads `unknown` and the cockpit says *capture unmeasured* -- it does not
render a green all-clear.


## 4. Live indicators in the shell

The same projection drives indicators outside the studio tab:

- an open agent tab renders an `AgentLiveStrip` (presence pip + text label,
  current reported tool, one-line activity, observed-edit count, and explicit
  **Live run** / **Studio** actions);
- the **Live studio** tab badge counts online agents only.

The left Agents sidebar has been removed; agents are reachable from the Workfloor, the
command palette and agent tabs.

The shell fetches the aggregate once per `refreshVersion` (the shared snapshot
invalidation) and passes it down. The studio itself owns **no** SSE stream and
**no** polling: a parent resync refetches; nothing else arrives on its own.

## 5. Operator-configured preview

Agents often build a UI the human is watching, but no canonical field names a
preview location. The studio therefore keeps previews **operator-side**:

1. The operator pastes a URL; the dashboard validates it
   (`http://localhost`, `http://127.0.0.1`, `http://[::1]`, or `https://`).
2. It is stored in this browser only, keyed by project + agent
   (`hivemind.studio.preview.v1.<project>.<agent>`).
3. It loads only after an explicit **Load preview** click, inside a sandboxed
   frame (`allow-scripts` etc., `referrerpolicy=no-referrer`) with no Hivemind
   cookies passed to it as credentials.

The URL is never sent to the server, never returned as evidence, and never
treated as an instruction. Preview content is untrusted app output. There is
deliberately **no** canonical `agent_preview` resource kind and no write route:
a protocol surface that assumed agents know a stable URL would drift from what
the product can actually guarantee.

## 6. Honest limits

Every scan is bounded and the response echoes `limits` and `truncated` flags
(agents 64, tasks 200, runs 200, events scanned 240 / shown 120, recent edits 40,
6 edits and 4 tools per agent). Truncation is stated in the UI; rows are never
silently dropped. `presence_thresholds_seconds` and the honesty flags
(`presence_is_attestation: false`, `summary_is_agent_reported: true`,
`preview_content_is_untrusted: true`) travel with the payload so the client never
hard-codes its own semantics.

## 7. Tests

- `tests/test_agent_studio.py` -- presence from heartbeats only, structural
  activity + observed edits, private-run/task redaction, bounded assignments
  without implied progress, no preview location in the payload, snapshot-cursor
  fencing, read-only behavior, discovery + SPA route.
- Header status bar: contract cases for `needsAttention`/`statusBarGroups`
  ordering and the `N working` → `N agents` fallback, harness cases for opening
  the panel, group membership, row routing and panel close, and a fixture E2E
  for the trigger, agent count, Escape-to-close with focus return, and the
  studio jump; plus a 390 px case asserting one mount in the tab strip, the pill
  inside the viewport without horizontal scrolling, a closed-pill reading of
  `N working`/`N online`/`N agents` that never says `0 working`, dot presence
  matching that reading, the bottom-sheet panel, and the header `Studio` jump
  staying in place after the list scrolls.
- `dashboard/tests/agent-studio.spec.ts` -- pure contracts plus an isolated
  harness (port 5214): header status bar grouping and routing, fleet/feeds/
  assignments, filters, run/agent routing, sandboxed click-gated preview with
  unsafe-URL/scheme refusal, per-project storage, no background polling, scope
  changes dropping stale evidence.
- `dashboard/tests/agent-studio-live.spec.ts` -- end-to-end against the browser
  fixture: studio route + reload, agent-tab live strips, focused studio, run cockpit.

## 8. State history and stale-run cleanup

The Workfloor groups agents into rooms by their optional `zone` field when it is set (trimmed
non-empty; an explicit zone wins even for a nexus holder), otherwise falling back to
`Coordination` for the nexus holder and `Studio` for the rest. The example workspace seeds
Build (Ada, Bram, Cleo), Coordination (Nexus, Fay), Review (Dax, Elin, Gus) and
Research (Hana, Ivo, Jae, Kai). Known rooms render in the order Build, Coordination, Review,
Research, Studio, with any other zone names alphabetically after them.

The Workfloor has one theme: **Neon**. The root renders
`<section class="workfloor" data-wf-theme="neon">` with the `.wf-neon` tree inside it; there is
no Studio theme and no theme toggle, and no theme preference is stored in the browser.

The Workfloor's card state is **derived** on every read, never stored as the source of truth. The
derivation order is fixed and matches `dashboard/src/workfloor-model.ts`:

| Order | Condition | State | Reason |
| --- | --- | --- | --- |
| 1 | agent status in `blocked`, `waiting_input`, `paused`, `failed` | `attention` | `run_status_<status>` |
| 2 | live run and presence in `stale`, `offline` | `attention` | `run_heartbeat_<presence>` |
| 3 | live run (non-terminal run status) | `working` | `run_running` |
| 4 | presence in `online`, `stale` | `idle` | `heartbeat_<presence>` |
| 5 | presence `offline` | `offline` | `heartbeat_offline` |
| 6 | otherwise | `unknown` | `presence_unknown` |

With a run, presence is recomputed from the current run's `last_seen_at` with the 15s/30s
thresholds (`online` under 15s, `stale` 15..30s, `offline` at 30s or more), and a missing or
non-numeric timestamp yields `unknown`; without a run, presence is `offline` if the roster context
presence is `offline` and `unknown` otherwise.

### Operating the Neon Workfloor

The same controls work in the shell and standalone page. The layout menu remembers
Balanced, Compact or Immersive in browser storage. Zoom adjusts station size. Fit floor
resets focus and selects a denser layout for more than 12 agents. Large rosters still
scroll. Select a room sign to fold it or its focus icon to isolate it. State filters hide
unrelated desks and return to the top. Select All to restore the floor.

Select a station to inspect its current task, agent reports, edits, screenshots and recent
state changes. Use **Open agent** or **View task** for the full view. The activity panel
lists failures first in its attention section and merges dated studio reports, history
transitions and messages for visible roster members in time order. It displays up to 60
entries from the bounded feeds. A missing event does not imply inactivity. Recent
connections draw links to visible peers from the last 30 local messages.

| Shortcut | Action |
| --- | --- |
| Ctrl+K, Cmd+K or / | Search rooms, agents and tasks |
| M | Focus the dock composer |
| A | Toggle attention |
| F | Toggle Immersive |
| Escape | Dismiss the active overlay |

Shortcuts yield to text entry. Use the station's three-dot menu, right-click or Shift+F10
for quick messaging and agent actions. On narrow screens the inspector is a bottom sheet.

### Transitions only

`hivemind/workfloor_state.py` records **transitions**, not samples. A row is written to the
`agent_state_history` table (migration 10) only when an agent's computed `(state, reason)` differs
from its latest recorded row, or when the agent has no row yet. Each row carries `state`, `reason`,
`run_id`, `run_status`, `presence`, `task_id`, `progress` and `observed_at`. The table stores what
changed; the current state is still derived from the studio projection on read.

### Background tick and manual sweep

A background tick runs every 15 seconds by default (`interval_seconds`). It is registered as an
automation (`workfloor_state`, enabled by default, exception-safe per project) and ticked by the
API worker loop; the admin-only `POST /v1/projects/{id}/workfloor-state:tick` route runs the same
sweep on demand and returns `reaped`, `recorded` and `pruned`. Each tick:

- records any state transitions described above;
- cancels runs whose `last_seen_at` is older than `stale_run_after_seconds` (default 900 seconds) by
  setting `status` to `cancelled`, bumping `control_revision`, adding `stale_reaped` metadata
  (`at`, `reason`, `last_seen_at`) and writing an audit row with operation `reap_stale_run`;
- expires active nexus leases whose run was reaped or whose `expires_at` has passed, and retires
  project controls;
- prunes history rows older than 30 days (`retention_seconds`).

### Reading history

`GET /v1/projects/{id}/workfloor-state-history` returns `states` newest first, bounded by `limit`
(1..500, default 200) and optional `since_seconds`, and only for agents visible in the caller's
roster; an unknown `agent_id` is `404 not_found`. Each entry carries `agent_id`, `state`, `reason`,
`run_id`, `run_status`, `presence`, `task_id`, `progress` and `observed_at`.

Each station's nameplate block (`.plate`) has two rows. Row 1 is the status square plus the
agent name and a two-word role label (`roleLabelOf`: the leading role clause of the agent
`description`, before ` -- ` / ` - ` / ` · ` / `:` / newline, trimmed and capped at two words;
when the description is absent it falls back to `Coordinator` for the nexus holder and `Agent`
otherwise). Row 2 is the status line (`plateStatus`): `working` with finite self-reported
progress shows a pixel progress bar and the percentage; `working` with no report shows a
striped indeterminate bar and `PROGRESS UNKNOWN` (never 0%); a completed task shows `COMPLETE`;
remaining states show `IDLE`, an attention reason, `OFFLINE` or `UNKNOWN`. When history contains the
current `task_id`, the earliest observed row for that task yields a `ON TASK <age>` elapsed
label (`taskStartAt` / `taskElapsed`); when no such row exists the duration is omitted rather
than guessed. The newest state-history row still feeds `in state since <age>` in the station's
accessible aria-label (`stateSince`). The indeterminate track is a full-width hatch with no
fill segment; under `prefers-reduced-motion: reduce` the hatch stays and the sweep is hidden.
The role label and runtime badge wrap onto a second line when the plate is narrow, so 13-agent
floors keep full labels; the floor reserves bottom clearance above the console dock.

### Spawn and despawn sprite animations

The Workfloor animates roster changes. `dashboard/src/workfloor-anims/` holds 12 one-shot CSS
FX modules ported from `sketches/workfloor/29` (added) and `30` (deleted): 6 spawn animations
(`added-beam`, `added-crt`, `added-print`, `added-hex`, `added-rain`, `added-swarm`) and 6
despawn animations (`deleted-crt`, `deleted-dissolve`, `deleted-beam`, `deleted-vhs`,
`deleted-packet`, `deleted-portal`), registered in `index.ts` with a stable FNV-1a hash
(`pickWorkfloorAnim`) that assigns one animation per agent. `Workfloor.tsx` diffs each live
snapshot against the previous one: the first snapshot is the baseline, later added agent ids
get `wf-anim-<key>` on the station plus the module's overlay inside `.stage` for
`meta.durationMs`, and removed agents leave a temporary ghost station (`wf-ghost`, same room
retained while ghosts are present) playing their despawn animation before unmounting.
`prefers-reduced-motion: reduce` skips the FX entirely. The registry is pure React/CSS with no
timers inside the modules; the host owns cleanup timers.

### Admin cleanup

Two admin-only, revision-checked routes clean up residue (a probe agent, a finished run) that the
tick does not remove:

| Route | Behaviour |
| --- | --- |
| `DELETE /v1/runs/{id}` | Releases any active nexus lease for the run, retires project controls, tombstones the run |
| `DELETE /v1/agents/{id}` | Idle agent (no non-terminal run): releases its active leases, deletes the agent and its principals, revokes its tokens, and answers `200` with `deleted: true`. With an active run: answers `202` `pending: true` with `run_ids` and `control_ids`, queues one admin-issued `cancel` control (`admin_delete: true`, no coordinator lease) per active run so the harness reads it via `GET /v1/agents/{id}/controls` before credentials are revoked, and finalizes deletion when a run becomes terminal or the cancel `:result` is applied (also retried by the workfloor tick and repeat DELETE). A failed or unsettled cancel never deletes; a repeat DELETE with the current revision reuses the queued control and a stale revision stays `412` |

Both require `expected_revision` in the body and answer `403 administrator_required` for anyone
else. When the deletion finalizes (control result, tick, or repeat DELETE), the agent, its
principals and sessions are removed, its tokens are revoked, active leases are released, and its
pending cancellation controls are superseded.

The Workfloor station menu shows **DELETE AGENT** only for the `admin` role. Selecting it switches
the menu to **CONFIRM DELETE \<NAME\>** plus **CANCEL** (focus lands on CANCEL, Escape closes);
confirming fetches the current revision, calls `DELETE /v1/agents/{id}`, shows `AGENT DELETED` or
`DELETE SENT TO HARNESS` as a non-blocking status, and refreshes the studio roster so the existing
despawn animation plays. A 403/409/network failure keeps the station and leaves the confirmation
open with the error text for retry or cancel.

## Workfloor chat

The sticky dock has collapsed, expanded and full conversation sizes. Drag the height slider
in the expanded desktop view to adjust the space for history. Expand the dock to
search the latest 120 loaded messages by text or participant and filter by mentions,
direct messages or agent. Reply selects the sender, or the original destination for an
operator message. These controls do not change who may read the feed. Clear removes local
history only. The new count tracks incoming messages while collapsed or filtering.

workfloor-chat.css owns the dock and comms component rules; workfloor.css keeps only the
Neon variables and container-query overrides.

The recipient selector takes precedence over mentions. Without an explicit recipient,
the first selected mention is the target, otherwise the message goes to the floor.
Text, mention chips and pending uploads are held in memory by recipient and composer.
Leaving the view or changing project or permission scope resets drafts. The server
still validates the target and claims attachments at send time.

`GET /v1/projects/{id}/workfloor-messages` serves the merged chat feed consumed by the Workfloor
comms history. `POST /v1/projects/{id}/workfloor-messages` accepts
`{to?, text?, mentions?, attachments?}`:

- `to` omitted or null sends a floor broadcast (`kind: "operator"`, `from: "operator"`,
  `to: null`); when present it must be a live agent in the project (404 otherwise).
- `text` is normalized to one line and capped at 280 characters; it may be empty only when at
  least one attachment is present, and a message with neither text nor attachments is
  `422 invalid_request`. Text-only messages keep the 1..280 rules.
- `mentions` is an optional list of up to 10 agent ids in the same project (deduplicated
  preserving order; unknown, foreign or deleted ids answer `404 not_found`). Mentions are feed
  metadata for the UI for now.
- `attachments` is an optional list of up to 10 image/file/media segment shapes
  (`{"kind": "image"|"file"|"media", "image_id"|"file_id"|"media_id", "alt"?}`) referencing the
  caller's unattached uploads created through `POST /v1/chat-images`, `/v1/chat-files`, or
  `/v1/chat-media`. Each upload must match the segment kind and belong to the caller in the
  project; it is claimed onto the new `workfloor_message` parent inside the same command
  transaction via `Service.claim_images`, so its bytes become readable to readers who can see the
  message and stay unreadable from other projects. Already-attached, foreign, other-project, or
  wrong-kind ids are refused with `422` (`image_unavailable`, `file_unavailable`,
  `media_unavailable`).

Feed items keep the original key set `{id, seq, kind, from, to, text, created_at, demo}` for plain
rows and add `mentions` and/or `attachments` only when non-empty. Real `message` rows may also
expose mention/attachment segments extracted from `content.segments`. The agent route
`POST /v1/agents/{id}/workfloor-messages` remains text-only.

Demo stations and comms rows render an accessible `DEMO` tag: station plates read the `demo`
flag from the roster route `GET /v1/agents` (seeded example agents carry `demo: true`) and comms
rows read `demo: true` from the workfloor message feed. A missing flag never marks a row. When
every visible station is demo the floor shows one non-blocking banner stating that the workspace
is seeded example data, not attested activity; a mixed or real roster shows no banner.

## Standalone Workfloor page

`GET /workfloor/{project_id}` serves a standalone page (`dashboard/workfloor.html`, built by
Vite as a second entry alongside the shell) that mounts the Neon Workfloor with no shell header,
tabs, or roster. The shell no longer lists Workfloor in its tab strip; the header button with an
8-bit pixel honeycomb icon opens the standalone page, while `/projects/{id}/workfloor` remains the
embedded project view for deep links and reloads. The backend route is registered only when
`--enable-ui` is active, answers with `Cache-Control: no-store`, and returns a `503` JSON build
reminder when `dashboard/dist` has no `workfloor.html`.

The subbar's `OPEN STANDALONE` link renders only when the HUD has no `Overview` link, so the
standalone page never links to itself. The comms dock `CLEAR` action asks for confirmation
before clearing local history, and its hint wording follows the pointer type.

`dashboard/src/standalone-workfloor.tsx` boots auth the same way as the shell: reuse a session
cookie with `GET /v1/session`, fall back to `POST /v1/session {}` when the server trusts local
peers, or sign in with a bootstrap credential injected at page load (the
`meta[name="hivemind-bootstrap-credential"]` tag or the browser test harness's
`window.__HIVEMIND_BOOTSTRAP_TOKEN__` global) without storing it. It loads `GET /v1/projects` to
verify the requested project id is accessible and shows an "Unknown workspace" error instead of an
empty floor when it is not. The Workfloor receives a `refreshVersion` counter bumped every 4
seconds (cleared on unmount), so the floor refreshes without opening a stream. Selecting **Open agent** in the inspector
navigates to `/projects/{project_id}/agents/{agent_id}` in the full shell.

`scripts/serve_ui.py` includes `workfloor.html` in its source staleness check and passes
`trust_local=True` to `create_app`, so loopback clients open a session without a token and no
credential is embedded in the served HTML; `--no-auto-login` passes `trust_local=False` to require
the login screen. Coverage lives in `tests/test_standalone_workfloor.py`
(route gate, `no-store` document, `503` when the build is missing) and
`dashboard/tests/standalone-workfloor.spec.ts` (no shell chrome, HUD title, no horizontal overflow
at 1280x900, interval refresh, reload).

## Shared workspace editing

A browser profile or paired phone receives a display ID scoped to its authenticated
principal. Each page load receives a separate instance ID. Open **Layout settings**
on the Workfloor to see the abbreviated IDs. A message from this page shows YOU.
A message from a different tab of the same profile shows YOU with its instance suffix.
Other profiles show a short user hash. Older messages without an ID show Operator.
Search the feed by hash or message. Board posts and thread replies also carry sender IDs.

Open an agent station and expand **Settings & notes**. Admins can change the shared
display name, description and room. Saving compares your original values with the
latest revision. Changes to different fields merge. For overlapping changes, review
both values and select **Keep mine** or **Use shared** before saving. A race during
the final write leaves the draft available to review again. The server still
checks permissions and revision. These fields describe the agent on the dashboard.
They do not change runtime permissions or instructions.

Personal notes use local browser storage keyed by profile hash and agent. Notes
stay on that browser or phone. Anyone with access to the same browser profile
can read them. Clearing site data removes them. Drafts stay in their composing
page. Different tabs share cookies and signing out affects all tabs of that profile.
Use different browser profiles for different people on one computer.

These IDs are for attribution, not authorization. People paired to the owner still
share owner authority, principal-level read markers and workspace history. Directing
an operator message to a station does not make it private. Only pair trusted devices.
