# Live agent studio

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
mounted in the sticky tab strip instead — directly after the roster button, at the
strip's default scroll position. Its panel becomes a bottom sheet spanning the
viewport rather than a 320 px anchored popover. There is exactly one mount at a
time (chosen by the shell's media query), so the test id and the ARIA state never
duplicate; the mobile roster drawer keeps its own count.

**Closed pill on mobile.** The tab-strip button carries the same reading, so the
working/online count is visible without opening the sheet; opening it remains
optional for the per-agent list.

**Jump to the studio.** The panel header is sticky and carries one `Studio`
control (plus the sample age), so the studio is one tap away from the top of the
sheet — no scrolling past the agent groups on a phone. The footer holds only the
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
agent's tag appears in the roster strip and the agent card; the studio totals show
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

- every roster card renders an `AgentLiveStrip` (presence pip + text label,
  current reported tool, one-line activity, observed-edit count, and explicit
  **Live run** / **Studio** actions);
- an open agent tab renders the same strip under its heading;
- the **Live studio** tab badge counts online agents only.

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

- `tests/test_agent_studio.py` — presence from heartbeats only, structural
  activity + observed edits, private-run/task redaction, bounded assignments
  without implied progress, no preview location in the payload, snapshot-cursor
  fencing, read-only behavior, discovery + SPA route.
- Header status bar: contract cases for `needsAttention`/`statusBarGroups`
  ordering and the `N working` → `N agents` fallback, harness cases for opening
  the panel, group membership, row routing and panel close, and a fixture E2E
  for the trigger, roster count, Escape-to-close with focus return, and the
  studio jump; plus a 390 px case asserting one mount in the tab strip, the pill
  inside the viewport without horizontal scrolling, a closed-pill reading of
  `N working`/`N online`/`N agents` that never says `0 working`, dot presence
  matching that reading, the bottom-sheet panel, and the header `Studio` jump
  staying in place after the list scrolls.
- `dashboard/tests/agent-studio.spec.ts` — pure contracts plus an isolated
  harness (port 5214): header status bar grouping and routing, fleet/feeds/
  assignments, filters, run/agent routing, sandboxed click-gated preview with
  unsafe-URL/scheme refusal, per-project storage, no background polling, scope
  changes dropping stale evidence.
- `dashboard/tests/agent-studio-live.spec.ts` — end-to-end against the browser
  fixture: studio route + reload, roster strips, focused studio, run cockpit.
