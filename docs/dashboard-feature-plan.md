# Dashboard feature plan and handoff

Status as of commit `50ef605` on `main` (nothing pushed). Scope: what was built this
session, what remains queued, and the constraints a successor must honour.

---

## 1. What shipped

### 1.1 Chat attachments (images, files, audio/video)

| Surface | Route | Notes |
| --- | --- | --- |
| Images | `POST`/`GET`/`DELETE /v1/chat-images` | PNG/JPEG/WebP/GIF, magic-byte sniffed, served `inline` |
| Files | `POST`/`GET`/`DELETE /v1/chat-files` | text/MD/CSV/JSON/PDF/ZIP only, always `attachment` |
| Media | `POST`/`GET`/`HEAD`/`DELETE /v1/chat-media` | MP4/WebM/Ogg/WAV/MP3/M4A, raw-byte upload, HTTP Range |

Shared rules, enforced server-side and re-checked in the UI:

- **Audience is inherited.** An upload is readable only by its uploader (admins
  excepted) until a parent claims it — a board post, a direct message, or a run.
  `attached_to` is what grants the wider audience, and an attached row cannot be
  re-homed onto a second parent (`422 *_unavailable`).
- **Type is verified, not trusted.** Images are decoded and dimension-capped; media
  is container-sniffed; a renderable type (HTML/SVG) is never on the file allow list.
- **Media cannot ride JSON.** Base64 at 8 MiB breaks the 1 MiB envelope cap, so the
  upload is a raw body. `sendRaw()` in `dashboard/src/api.ts` is the one non-JSON
  call, with the same auth/CSRF/idempotency/error handling.
- **Filenames are validated, not rewritten.** Path separators, colons, quotes and
  newlines are refused (`422`); UTF-8 names go out as an ASCII fallback plus RFC 5987
  `filename*=UTF-8''…`, because header values are latin-1.
- **Segment variants.** `Segment` gained `image`, `file`, `media` arms, each with
  optional authored `alt`. Published JSON schemas regenerated with a four-branch
  `allOf`; conformance validates valid and invalid permutations.

Dashboard: `ChatImageAttach`, `ChatFileAttach`, `ChatMediaAttach`,
`ChatImage`, `ChatFileLink`, `ChatMedia`, `SegmentList`. The composer clears pending
attachments on send, board switch, thread switch, project change and sign-out, so an
upload can never ship to a parent its author did not intend.

### 1.2 Live studio (`/projects/{id}/studio`)

`GET /v1/projects/{id}/agent-studio` — one bounded aggregate (`hivemind/agent_studio.py`).

Bounded at: agents 64, tasks 200, runs 200, events scanned 240 / shown 120, edits 40,
6 edits and 4 tools per agent, screenshots scanned 120 / shown 40 / 6 per agent. Every
cap is echoed in `limits` and reported in `truncated`.

Honest distinctions the UI keeps separate:

- **Presence** is heartbeat recency (15 s online, 30 s stale), stated in
  `presence_basis`; online is not verified work.
- **Summaries and tool detail** are agent self-reports, labelled as such.
- **Capture health** rides alongside presence, never merged into it. `captureNote()`
  returns `null` for an agent with no run; only `healthy` counts as trustworthy.
- **Screenshots** are run-attached pixels the agent chose to publish — not evidence.
  The tally counts only agents with a run and names the rest as `not running`.

Shell integration: `AgentStatusBar` in the header (mobile: sticky tab strip, bottom
sheet, sticky header with a `Studio` jump), `AgentLiveStrip` on roster cards and agent
tabs, `useStudio` owning exactly one fetch per invalidation and no polling.

### 1.3 Goals board (`/projects/{id}/goals`)

`GET /v1/projects/{id}/goal-board` — `hivemind/goal_board.py`, because a goal's state
and ready/held split are derived from its current plan and the canonical list does not
compute them. Rows carry `revision` (the `expected_revision` a revise needs).

`GoalBoardView` renders state chips, hold detail, task samples, and routes to the task
workspace and agent tabs. Creation, revise and tick stay on their canonical endpoints —
the board is read-only.

### 1.4 Handoff inbox (inside Goals)

`GET /v1/structured-handoffs` + `:accept`/`:reject`/`:revoke`. No new protocol surface;
the inbox only lists and decides (`HandoffInbox.tsx`, `handoff-inbox.ts`).

Rules mirrored from the server: recipient accepts/rejects, sender revokes a pending or
unconsumed-accepted offer, admin may act for either. Accept requires a **live run**
(`running` or `idle`), and when the offer pins `recipient_run_id` — every ownership
transfer — that exact run is the only acceptable one.

Honesty fixes made during review:

- Scope defaults to `everyone` and the scope control is absent when the session has no
  agent identity; a null viewer previously showed "Received by me" over other agents' rows.
- The list is capped at 200 with no server total, so a capped view says the counts are
  a floor, not a total.

### 1.5 Budget burn-down (Tasks & runs, per selected task)

`GET /budgets/{task_id}`, rendered by `TaskBudgetPanel` over `task-budget.ts`. Four
states stay distinct: measured, `no budget` (`404 budget_not_configured`), `disabled`
(the policy publishes no route, so the server answers a bare FastAPI 404 with no error
code), and a failed read. A plain `not_found` is a failed read, never a governance claim.

Accounted spend is the solid bar; unsettled `unknown_holds` are a hatched worst-case
overlay and are never added to spend. A zero `cost_budget` means "not governed",
rendered as such rather than 0 % or 100 %.

`tests/test_budget_surface_disabled.py` pins both 404 shapes so they cannot be conflated.

### 1.6 Delivery inspector (parked, not mounted)

`GET /v1/projects/{id}/conversations` + `POST /v1/messages/{id}:requeue`, in
`DeliveryInspector.tsx` / `delivery-inspector.ts`.

**Not rendered by the app.** The Operations tab summarises the queue by state
(`operations-delivery`) and this inspector put a second block titled "Delivery queue" directly
under it, so the tab asked which of the two was authoritative. The component, its harness and
its spec are kept -- the contracts below are still true and still tested -- but nothing mounts
it, which also means requeue has no UI entry point right now. Re-homing it (its own view, or
inside Administration) is a decision, not a cleanup.

- Follows the canonical `next_before` cursor up to 5 pages (500 rows) and states the
  window. At the cap it says older messages exist and are **not** reachable by
  filtering this list — state filtering is client-side over already-read rows.
- Admin/observer only, matching the server; an agent is refused before any fetch.
- Requeue is offered only for `dead_letter`, fenced on the row revision; a `409`
  reports and reloads once, never retries.

### 1.7 Node metrics (Operations, admin only)

`operations-summary.metrics` reads `app.state.metrics` in-process — the dashboard never
scrapes `/metrics`, which is unauthenticated and node-global. `scope: "node_all_projects"`
is part of the contract. `error_ratio` and `mean_request_seconds` are `null` when nothing
was measured (rendered "Unknown", never 0 %); `pending_index_jobs` values are `null` when
the queue read failed, distinct from a measured 0. Project-scoped job counts are labelled
"(project)" so the two readings cannot be confused.

### 1.8 Supporting work

- SDK parity, Python and TypeScript: `upload_chat_image`/`upload_chat_file`/
  `chat_file_bytes`/`chat_media_bytes`/`send_message_with_images`/
  `send_message_with_files`/`send_message_with_media`, and their TS twins.
- Migration 7/8/9: `image_data`, `file_data`, `media_data` byte tables; purge on delete.
- Published schemas: `ChatImageCreate`, `ChatFileCreate`, `ChatMediaCreate`, `Segment`.
- Docs: `chat-images.md`, `dashboard-live-studio.md`, `structured-handoffs.md`,
  `task-budgets.md`, `message-delivery.md`, `telemetry.md`.

**Tests this session:** 63 backend tests across 8 files — seven are new files; the
eighth, `tests/test_workspace_navigation.py`, pre-existed and gained +7/−5 lines. Nine Playwright specs
were added whole — `agent-studio` 484, `agent-studio-live` 163, `chat-images` 106,
`chat-files` 103, `chat-media` 111, `goal-board` 223, `handoff-inbox` 319,
`task-budget` 257, `delivery-inspector` 295 — each with a pure-contract block plus an
isolated harness on its own port (5214–5218) and, where a real server matters, a
fixture-backed case. `operations-dashboard.spec.ts` (336 lines) **pre-existed**; only
the metrics cases in it are mine.

### 1.9 Task and goal creation

`POST /v1/tasks` and `POST /v1/goals` had no dashboard caller; both views were
read-only. They now create through the canonical endpoints only -- no new route, no
client-side re-derivation of who may write. `dashboard/src/QuickCreate.tsx` mounts a
`NewTaskForm` in `TaskRunWorkspace`'s header and a `NewGoalForm` in `GoalBoardView`'s;
`quick-create.ts` holds the contracts.

The form is small; the failure surface is the feature. Three outcomes stay distinct
because they permit different next actions:

- **validation** -- refused in the browser, nothing sent, key untouched;
- **refused** (definitive 4xx) -- the server created nothing, so the frozen key is
  released and a corrected form submits under a fresh one;
- **ambiguous** (network drop, timeout, 5xx) -- the server may have committed, so the
  frozen payload *and* its `Idempotency-Key` are kept and a retry replays exactly that
  request. The canonical receipt deduplicates it, so a retry cannot create a duplicate
  and the copy says so instead of guessing.

A changed form is a new intent and therefore a new key; reusing a key across payloads
is a canonical conflict. The created id is not trusted from the POST body: the host
reloads the bounded page and opens the row through the existing selection path, which
re-runs authorization. Goal creation clears any active filter first, so a new goal
cannot be created and then appear to be missing.

### 1.10 Capture health in the run cockpit

`CaptureTag` reached roster strips and agent cards but not `RunView`, where an operator
would actually investigate a gap. The run stream now carries a bounded `capture_health`
block on `run.snapshot` and a separate `capture.changed` frame, projected by
`run_stream._capture_view` from the run's own canonical state. The cockpit renders the
state as a sentence (not a colour), the missing-source-sequence list with its
truncation notice, and any quarantined-event count. `unknown` reads *capture
unmeasured*, never a green all-clear; a gap with no detail says exactly that.

### 1.11 Filing a blocked-task request

`POST /v1/projects/{id}/blocked-tasks:request` had no dashboard caller, so the loop
stopped at "blocked" without anyone recording that help was needed. `RequestHelpForm`
(in `TaskRunWorkspace`) files one from the selected task: allowlisted action, optional
note, exact `expected_task_revision`, and a frozen run/agent binding only when the
current execution names both.

The affordance is gated on the server's own signal. The workspace page reports
`blocked_requests: null` while the operator policy disables requests (no route is
published at all) and an array when enabled, so an empty list means a working feature
and `null` renders no control -- never a button that would 404. Retry discipline is the
same as the rest of that view: freeze the payload and key, release the key on a
definitive 4xx, replay exactly on an ambiguous outcome.

### 1.12 Artifact contracts in the task workspace

`ContractsPanel` was added to the task detail aside: the contracts bound to the selected
task with each output's declared bound, a declaration editor that builds the exact
`ContractCreate` body per output type, a seeded revise editor that carries
`expected_revision`, a two-step revoke, a per-dependency `Check gate` evaluated on
request rather than fanned out, and an evidence picker that submits a contract for
checking. The write paths follow the same freeze-the-payload-and-key discipline as the
rest of that view.

The picker is the reason `GET /v1/runs/{run_id}/artifacts` exists: a submission pins a
checksum of each artifact's canonical content, and the one thing the dashboard must not do
is compute that checksum itself. The route hands over the digest the verifier will
recompute, so a wrong-but-plausible hash is not a failure mode the UI can produce.

### 1.13 Repository tab

`GitSurface` reads what the git endpoints actually report: protected branch, head oid,
transport, the newest 50 recorded actions, and the project's merge requests. It never
initializes a repository and never reports a dirty count -- the first writes to disk, the
second is only knowable per-workspace and there is no bounded workspace list. Disabled,
uninitialized and refused are three different states on screen.

### 1.14 Calendar days in the timeline (support landed, wiring parked)

The timeline is grouped by sequence alone, so a conversation spanning three days reads as
one uninterrupted wall of messages. `VirtualTimeline` now takes an optional
`getDay`/`formatDay` pair and draws a day above the first item of each day, with the
arithmetic in `timeline.ts` (`localDay`, `shiftDay`, `dayLabel`, `daySeparators`), covered by
ten tests in `dashboard/tests/day-separators.spec.ts`.

**It is not wired into the app timeline yet.** Turning it on in `main.tsx` makes
`pagination.spec.ts` fail: after "load earlier activity" and a scroll to the very top, the
row for "Conversation archive 000" is not in the DOM — the extra height per day changes what
the window lands on. That spec passes with the wiring off and at `4048e81`, so the cause is
this feature, not the fixture. Wiring lands when that interaction is understood; loosening
the spec to make it pass would hide a real scroll bug.

Three decisions worth keeping for when it is wired:

- **The day is the reader's local day**, not the UTC date. Each row's clock is rendered in
  local time, so a UTC-derived header would label this morning "Yesterday" west of Greenwich.
- **The header sits inside the measured row.** As a sibling row it would add height the
  offsets never see, and the window would drift by one row per day.
- **An undated record neither opens a day nor ends one.** The comparison is against the most
  recent *known* day, so a row with no timestamp stays inside the group above it instead of
  forcing a second identical header -- and nothing is asserted about its date.

### 1.15 The composer is one row

The composer had grown to roughly a third of the window: a board label, a three-line field,
and three stacked attachment buttons ("Attach image", "Attach file", "Attach clip"), each
with its own pending list. The timeline -- the thing being read -- was squeezed to a sliver
underneath. Measured before the change: `.timeline` was **20px** tall.

Now: `+`, the field, and `Post to board` on one row, 114px total, with a 10px line beneath
carrying what the label used to say (which board, who can read it, and that retrieved content
is evidence rather than instruction). Attachments live behind the `+` as a three-item menu,
and the whole composer is a drop target: a dropped file is routed by its declared type --
image to the image control, audio/video to the clip control, everything else to the file
control -- then each control validates what it was handed and the server sniffs the bytes
again. A mis-routed file is refused with a reason; it is never silently reclassified.

What this cost, and why each part is deliberate:

- **`.timeline` gained `min-height: 200px`.** `flex: 1 1 0%` cannot protect a pane from a
  sibling that refuses to shrink; the composer now does shrink, and the floor stops the next
  bulky child from repeating the collapse.
- **The three pickers are hidden inside the row.** `getByRole` and `getByLabel` cannot reach a
  `display:none` input, so the browser tests address the image picker by its `accept` list;
  `setInputFiles` needs no visibility. Do not "fix" that by rendering the buttons again.
- **`.composer textarea` loses to `.mention-composer .mention-field`** on specificity, so the
  one-line height needs a three-class selector. The symptom of getting it wrong is a resize
  grip drawn at the field's right edge.
- **`+` is disabled until the board loads**, so a test that clicks it immediately is testing
  a disabled button and will find no menu.

Five browser tests in `dashboard/tests/composer-layout.spec.ts` (one control, the menu and
Escape focus, image drop, text-file drop, and the height bounds) plus the three upload specs.
The thread pane uses the same control.

### 1.16 A stale shell is a cache bug, not a network bug

Clicking Administration after a rebuild failed with "Failed to fetch dynamically imported
module: /assets/Administration-BWqSafjo.js" -- a network-shaped message for what was really a
cached page asking for a build that no longer exists. Vite writes content-hashed names and
empties `dist/assets` on every build, so the moment a chunk changes, every shell still holding
the old name points at deleted files. Nothing about the request was wrong; the page was.

Three parts, and each one is load-bearing:

- **The shell is never cached.** `ui()` serves `index.html` with `Cache-Control: no-store`.
  Starlette sends no cache header by default, so browsers cache HTML heuristically -- and a
  cached shell is by definition a page that names the previous build's chunks.
- **Hashed chunks are cached forever.** `/assets` is served by a `StaticFiles` subclass that
  stamps `public, max-age=31536000, immutable`, because the name *is* the content hash. This is
  only safe *because* the shell is uncached.
- **A failed dynamic import costs one reload.** Vite fires `vite:preloadError` when an
  `import()` rejects; the handler reloads once, which lands on the shell that names the chunks
  actually on disk. Guarded to one reload per 30s in `sessionStorage`, so a genuinely broken
  build shows its error instead of flickering.

The distinction matters for reading the symptom: the ErrorBoundary's "Retry view" re-requests
the *same* dead URL, so retrying cannot work, and the message blames the network for a
deployment. Both new backend tests (`tests/test_ui_shell_cache.py`) check the headers and that a
missing chunk is a 404 rather than index.html -- answering a `.js` request with HTML would be
reported by the browser as a syntax error. `dashboard/tests/chunk-reload.spec.ts` pins the
one-reload behaviour and the guard, asserted by document identity so a navigation-event race
cannot pass or fail it. Reproduced live: loaded the app, changed one string so the
Administration chunk got a new hash, clicked Operations -- the page reloaded itself once and
rendered the view.

### 1.17 Ctrl+C returns even with the dashboard open

`INFO: Shutting down` and then nothing, indefinitely. Uvicorn drains open connections *before*
it runs the lifespan shutdown, and a browser's `EventSource` never closes on its own; the live
stream loops forever on a heartbeat, so the dashboard being open was enough to hold the
process. The interrupt had worked -- there was just nothing to interrupt.

Two parts, and the first is the fix:

- **The signal releases the streams.** `hivemind/serving.py` subclasses `uvicorn.Server` and
  overrides `handle_exit` to call `live_state.stop_streams()` before handing over. `feed()`
  waits on that event instead of a bare `asyncio.sleep(interval)`, so it wakes immediately
  rather than after the next heartbeat. Measured: **0.17s** to a full "Application shutdown
  complete" with an SSE client attached.
- **A graceful timeout is the backstop, not the mechanism.** `timeout_graceful_shutdown=3`
  covers a connection that is not one of ours. Both entry points (`hivemind serve` and
  `scripts/serve_ui.py`) go through `serving.serve` for this reason; reverting either to
  `uvicorn.run` reintroduces the hang exactly.

`reset_streams()` runs at lifespan startup, because an event left set by a previous app in the
same process would end every new stream instantly -- the kind of bug that only shows up in
tests. The counterfactual was measured, not assumed: the same probe against plain
`uvicorn.run` was still running after 12s, the same probe against `serving.serve` finished in
0.17s. `tests/test_serving_shutdown.py` pins all four pieces (stream ends on the signal, a
reset stream serves again, `handle_exit` releases first, the timeout stays bounded).

### 1.18 The Repository tab took the whole panel with it

Clicking Repository showed `Error: 404: not found` where the panel should be, and the URL read
`/projects/{id}/agents/repository`. `PROJECT_VIEWS` in `view-state.ts` was missing `repository`,
so `isProjectView()` said no, `viewPath()` built the agent form of the URL, and `tabAgent`
became `"repository"` -- the app opened an *agent* called "repository" and asked for its
conversation. Two things were being asserted by the same list: what a view is called in a URL,
and whether the app may treat a tab as an agent id.

Three lists existed and two had been updated (`main.tsx` twice, `view-state.ts` not at all).
There is now one (`PROJECT_VIEWS`), the popstate handler asks `isProjectView`, and the
initial-route branch asks it too, minus `ROLE_GATED_VIEWS` -- the views whose own branch has a
role check, which a catch-all must not swallow or a refused role would be granted the view
here.

The same gap existed on the server: no SPA route for `/projects/{id}/repository`, so a reload
of the (now correct) URL got a JSON 404. Both halves are pinned by
`test_every_project_view_in_the_dashboard_has_a_route_to_the_shell`, which reads `PROJECT_VIEWS`
out of the TypeScript and asserts a route for every entry -- the cross-language check that would
have caught this on the day the tab was added. `dashboard/tests/repository-view.spec.ts` covers
the click and the reload, and asserts the panel's own state ("This project has no repository
yet") rather than a shell-level error.

The general lesson: a view is four things -- a tab, a URL, a route and a data loader -- and a
list that only three of them consult is a bug waiting for the fourth.

### 1.19 The Goals tab was a fragment, not a page

It rendered `GoalBoardView` and `HandoffInbox` straight into the workspace with no horizontal
gutter (every other tab has one: `.timeline` carries `padding: 0 32px`). Two consequences: the
last header action sat against the scrollbar and was visibly clipped, and the two surfaces were
flat text in a flat background -- nothing said where "Goals" ended and "Handoffs" began.

- **`.goals-view` owns the page**: `padding: 24px 32px 40px`, `max-width: 1180px`, and a panel
  around each surface (border, radius, surface fill) with an 18px gap between them. The chrome
  lives on the page, not in the components, so the harnesses still mount them bare.
- **The detail is a column beside the list.** It used to render after the list, so opening a
  goal scrolled the reader past every other goal to read it. `.goal-body[data-open]` is one
  column closed and `minmax(0,1fr) minmax(300px,380px)` open, collapsing below 1080px; the
  detail is `position: sticky` so it stays put while the list scrolls. Same shape for the
  handoff inbox.
- **Headers carry a count.** `surface-count` next to each title, counting rows in the window
  (not the project total, which the truncation note already speaks for).
- **Empty states say what would fill them.** Dashed block, icon, the sentence, and a second
  line: "A goal names an outcome; its plan state follows the tasks underneath it." The bare
  one-liner was indistinguishable from a load failure.

`goal-board.spec.ts` now measures the geometry rather than trusting the CSS: the widest header
action must end inside the panel, the document must not overflow, the grid must have one track
closed and two open, and the detail must start to the right of the list and at its top. A
stylesheet regression that puts the panel back at the bottom fails a test, not a person.

### 1.20 Soft surface language

The look changed from "cold slate console" to "soft dark": the reference is Clay Labs' published
design language (periwinkle and pastel on deep ink, chunky rounded shapes, hairline edges, lifted
cards, a dot-grid texture in empty space, playful depth). Their X video is behind a login and
x.com answers 403 to this machine, so the reference is the studio site plus the App Store
screenshots of their habit app -- the same shapes, seen still.

Shape, not just colour:

- **Tokens** (`tokens.css`): `--radius-control: 12`, `--radius-panel: 20`, `--radius-tile: 26`,
  `--radius-pill`, `--hairline`, `--grad-accent`, `--grad-panel`, `--glow-accent`, and a single
  shadow scale (`--shadow-card`, `--shadow-panel`, `--shadow-popover`). Accent is periwinkle
  `#8ea6ff`; semantics are pastel mint/peach/rose. Every component stylesheet already consumed
  these names, so the shift is one file plus element overrides.
- **Edges are hairlines** (`#ffffff0f`), not drawn lines; the shadow does the separating.
- **Controls are pills**: header buttons, tabs, filter chips, badges and status pills are
  `border-radius: 999px`. Tabs wrap onto a second row instead of scrolling -- the horizontal
  scrollbar was the heaviest line on the page and a clipped tab is a feature nobody finds.
- **Cards are tiles**: messages, roster cards, goal cards, handoff rows, operation sections and
  admin panels get `--radius-tile`, `--shadow-card`, a top sheen (`--grad-panel`) and a 1px lift
  on hover. A message keeps one tucked corner (10px) so it reads as speech, not a box.
- **Inputs are filled**, not outlined: `color-mix(in srgb, var(--raised) 38%, var(--surface))`,
  hairline border, focus ring from `--focus`.
- **Empty states carry a dot grid** at 18px, dashed edge and an icon: the texture is what stops an
  empty board reading like a failed load.
- **The primary action is a gradient with a glow**, and `button:active` presses down 1px.
- **The honeycomb stays.** It is warmer (a `#f2cc8f26` bloom at the right) with a `#8ea6ff1f` wash
  under it, at opacity .34 instead of .32.

Two defects surfaced while doing this and were fixed on the way:

- **`Sparkline` drew a flat accent line for a constant series.** With every value zero that is a
  bright rule under a stat tile -- it reads as decoration, or as a trend. A series with no variance
  now renders as a `--border-strong` hairline at 1px: flat, and honest about being flat.
- **The ≤800px header placed only four children in its grid**, so the agents dropdown, Viewer, ⌘K,
  theme and Sign out auto-flowed into implicit rows and landed on the tab strip. It is a wrapping
  flex row now (`grid-template-rows: auto minmax(0,1fr)`), 157px tall at 760, nothing overlapping.
  Its icon-only buttons keep their icons; hiding the icon left an empty pill.

`dashboard/tests/soft-surface.spec.ts` measures the language instead of trusting it: tile radius
≥20, tab radius ≥100, composer radius ≥20 with a shadow, message card lifted with one tucked
corner, empty state dashed at an 18px texture, primary button painting a gradient. A restyle that
reverts any of those fails a test rather than quietly flattening the app.

### 1.21 The mark is a honeycomb cell, and the eyebrow moved under the title

The logo was the letter H inside a `clip-path` hexagon -- one flat shape that said "hexagon", not
"hive". `BrandMark.tsx` draws the cell instead: a honey gradient face, a darker inner wall (the
comb's edge), a bold H cut from the cell, and two dimmer neighbour cells at the shoulder, drawn as
outlines -- a translucent fill turned to grey smudge at 40px and stopped reading as comb. Gradient
ids come from `useId` because the mark renders twice (header and login card); a literal id would
have been duplicated in the document.

Wordmark: 21px, weight 700, `-0.035em`, painted with a white-to-warm-cream vertical gradient so it
sits in the honey palette without going gold.

**The eyebrow moved under the wordmark** (`Memory & coordination`, 8.5px, `.16em`, honey-muted). It
used to sit to the right of the title at 9px with 1.5px tracking, where it fought the wordmark for
the eye and consumed 200px the header needed for controls. Stacked, the lockup is one 37px block
and the header keeps its 80px row. Below 1100px the caption hides; the mark shrinks to 32px below
800px.

---

## 2. Still queued

Ordered by value per unit of risk.

### 2.1 Artifact contracts -- *complete*

The whole lifecycle has a consumer: list, declare, revise, revoke, evaluate a
dependency gate on request, and submit exact evidence
(`dashboard/src/ContractsPanel.tsx`, `contracts.ts`; 28 tests in the workspace spec,
nine about contracts).

| Endpoint | UI |
| --- | --- |
| `GET /v1/projects/{id}/artifact-contracts?task_id=` | `ContractsPanel` list |
| `POST /v1/artifact-contracts` | `ContractComposer` |
| `POST /v1/artifact-contracts/{id}:revise` | same editor, seeded, `expected_revision` |
| `POST /v1/artifact-contracts/{id}:revoke` | two-step `RevokeContract` |
| `GET /v1/artifact-contracts:gate` | per-dependency `Check gate` |
| `POST /v1/artifact-contracts/{id}:submit` | `SubmitEvidence` |
| `GET /v1/artifact-contracts/{id}/submissions` | **none** (a submission's verdict is rendered where it was made) |

Submit needed one new backend route and it was worth adding rather than faking: a
submission pins `sha256` of each artifact's CANONICAL content, and reimplementing
`canonical` in TypeScript to guess a digest is exactly the kind of near-miss that reads
as correct on screen and fails on the server. `GET /v1/runs/{run_id}/artifacts` returns
the run's produced artifacts with the digest computed by the same `content_checksum` the
verifier uses, bounded by `limit` (max 200) and read through `store.get`, so a visible run
never becomes a way to read an artifact the caller cannot see. Seven tests in
`tests/test_run_artifacts.py`.

Gates are deliberately lazy (one read per dependency on click). Rendering all of them on
open would be N+1 under one lock, which is exactly what constraint 5 forbids.

### 2.2 Git surface -- *shipped (read-only)*

Repository tab: protected branch, head oid, transport, newest 50 audit rows, merge
requests (`dashboard/src/GitSurface.tsx`, `git-surface.ts`, 9 tests on harness port 5220).
Two deliberate omissions, documented in `docs/git-collaboration.md`: no initialize
button (it writes a repository to disk), and no dirty-file count (only a per-workspace
endpoint knows one, and there is no bounded workspace list -- a zero here would be a
measurement nobody took).

Still open if it earns its keep: merge-request review/merge actions, and workspace
status once a bounded list of workspaces exists.

### 2.3 Polish, deliberately deferred

- ~~Timeline date separators~~ -- shipped; see 1.14.
- A global notice channel — `MentionFeedback` is the only `aria-live` region, so
  cross-cutting errors currently land in per-view error text.
- Studio naming debt: `recent_screenshots` now carries files and media too; the field
  name is stale but renaming it is a wire change worth doing once, not twice.

---

## 3. Handoff notes

**Constraints that are not negotiable.**

1. *Unknown is never rendered as a measured zero.* Presence, capture, budget ratios,
   metrics and handoff counts all have an explicit "unknown"/"floor" form. Adding a
   feature means deciding what its unknown looks like before writing the happy path.
2. *Bounded reads say they are bounded.* Every list echoes its cap and a truncated
   flag; a client-side filter over a capped window must not claim to search the rest.
3. *No second authorization path.* Aggregates reauthenticate under `store.lock`,
   re-check `service.project_access`, and inherit visibility from canonical rows.
   Nothing in the UI re-derives who may see what.
4. *Agent-reported stays labelled.* Summaries, tool detail, progress and screenshots
   are self-reports; only capture health and ledger spend are measured.
5. *Read-only aggregates are justified only by N+1 avoidance.* `agent_studio` and
   `goal_board` exist because per-row canonical reads would be N requests under one
   lock. A new panel over an existing list does not need a new endpoint.

**Four traps hit so far, worth avoiding.**

- *A fixed harness port is not a reservation.* Two specs spawned Vite on hardcoded ports
  (`5199`, `5222`). Another dev server on this machine -- a WorldForge project -- already
  owned 5199, so `--strictPort` refused to start and the spec happily asserted against the
  *other project's* page: nine green tests turned into nine failures whose errors named a
  map tool. Both specs now probe for a free port at startup rather than assume one. Any new
  harness spec must do the same, and must pin `--host 127.0.0.1` (an unpinned Vite binds
  `::1`, so a 127.0.0.1 readiness probe sees nothing).
- *A refresh that blanks a panel destroys whatever the user was doing in it.* Two panels
  reload after a write, and both times the naive `setState({kind: "loading"})` unmounted the
  form that had just succeeded -- taking its own "Contract recorded" notice with it
  (`a959cee`) and then its submission verdict (`466ea0a`). Fixes: put the confirmation in
  the parent so it outlives the form, and keep the previous list across a refresh of the
  SAME task while still blanking on a task change (a new task must not inherit the old
  task's rows). Watch for this in any panel that refetches after its own write.
- *Playwright runs the built bundle, not the source.* The `webServer` is
  `scripts/browser_fixture.py` on 8766 and the backend serves `dashboard/dist`, so a
  source edit with no `npm run build` is invisible to every spec that logs in through the
  real app. A panel change that "passes" before the build is testing the previous
  bundle -- which is exactly how a duplicate `role="status"` survived one green run
  (`a4defc7`). Build before believing an app-level spec.
- Hunk-level commit attribution cannot split this tree. Partial commits produced an
  unparsable `main.tsx` (TS1005), then `ImportError: apply_migrations`, then
  `ImportError: run_stream` — each revealing the next missing half. That history was
  unwound; `main` now carries four commits on top of `7f3a766` (`8bc3680` whole-tree
  snapshot, `78d2348` tracked docs, `3401c94` narrowed ignore rule, `50ef605` handoff
  corrections) plus this document's own commit. Keep it that way by committing whole
  files.
- `*.md` in `.gitignore` is repo-wide and silently excluded two new docs while tracked
  docs were grandfathered. It is now `/*.md`. Any new `docs/<feature>.md` must be
  verified with `git check-ignore -v` before assuming it was committed.

**Where to start next.** §2.2 leaves two things: merge-request review and merge actions
(read-only today), and a workspace status list once a bounded list of workspaces exists --
`GET /v1/git-workspaces/{identity}` is per-identity, so a dirty-count panel has nothing to
enumerate. §2.3 is the polish backlog (timeline date separators, a global `aria-live`
channel, the stale `recent_screenshots` field name). The artifact-contract lifecycle in
§2.1 is complete end to end.

**Three specs are red at HEAD, and predate this work.** `delivery.spec.ts` (both tests) and
`milestone.spec.ts` ("default board, in-page agent tabs, recipients…") fail deterministically
on a freshly built bundle against a fresh fixture server, and they fail identically with the
source tree checked out at `4048e81` and at `4385c4c` — i.e. before the day separators and
before the shell notice. The first assertion that trips is `expect "1 unread"` receiving
`2 unread`, and the conversation the milestone test looks for is not in the list at all, so
the fixture and the assertions disagree about what the seed contains. A green run of the
whole suite was recorded earlier at `4048e81`, which means either that run used a bundle that
did not match its commit or the discrepancy is seed-order dependent: **verify this pair
before trusting a green total.** Do not "fix" it by relaxing the assertion until you know
which side is wrong.

**Known-broken-at-HEAD traps.** Nothing else is broken at HEAD, but two things look broken
if you verify the wrong way. First, do **not** use `git stash push -u` to test the
committed tree: it removes untracked runtime dependencies, which is exactly how a
coherent tree was twice mistaken for a broken one. (`hivemind/run_stream.py` and
`hivemind/protocols.py` are now tracked — `git ls-tree -r HEAD --name-only | grep -c
hivemind/run_stream.py` returns 1 — so a stash no longer hides them, but the habit is
still wrong.) Second, `*.md` in `.gitignore` was repo-wide until `3401c94` narrowed it
to `/*.md`; if a new `docs/<feature>.md` seems absent from a commit, check
`git check-ignore -v` before concluding it was dropped.

**Verification baseline.** The whole suite is the real gate: `pytest -q` → **1895
passed, 30 skipped, 0 failed** (18m07s on this host, including the new blocked-task and
capture-health modules). The nine-file subset
(`tests/test_chat_images.py tests/test_chat_media.py tests/test_agent_studio.py
tests/test_goal_board.py tests/test_operations_metrics.py tests/test_delivery_requeue.py
tests/test_budget_surface_disabled.py tests/test_workspace_navigation.py
tests/test_run_stream_capture.py`) → 70 passed, which is the fast check while iterating.
`npx tsc --noEmit` clean, `npx vite build` green. Playwright specs each boot their own
vite on 5214–5219; `reuseExistingServer` stays false, and a stray
`scripts/browser_fixture.py` on 8766 must be killed before a fixture-backed run.

**Two traps in that run, both now fixed, worth not re-learning.** A failing
`test_blocked_task_sdk_integration` / `test_task_run_workspace` pair meant the root
registration was seeding `BlockedTasksPolicy()` (whose `explain_enabled` defaults to
True), so blocked-task explanations were published everywhere without an operator
opt-in; the default is now explicitly disabled (`d515b2a`). And `Path.as_uri()` emits
`file:///C:/...`, which Git for Windows 2.56 reads as the POSIX path `/C:/...` and
rejects, so `tests/test_worker_repository.py` now builds `file://C:/...` instead
(`c356544`). A plain local path is not a substitute: Git ignores `--depth` for local
clones.
