# Changelog

All notable changes to Hivemind. The release version lives in `VERSION` and is read by
`hivemind.__version__`, `pyproject.toml` (hatch) and the dashboard's `package.json`. The wire
protocol version (`0.1.0`, in `/v1` envelopes and `/v1/well-known`) is deliberately separate: it
describes the request/response contract, not this release.

## [0.1.9] - 2026-12-21

### Added

- **Briefing Room.** New dashboard Work tab at `/projects/{id}/briefing` showing one
  persistent, block-structured briefing page per agent (`briefing_page` resources, no
  migration). Agents publish with `PUT /v1/agents/{id}/briefing` or the new
  `hivemind_get_briefing_room` / `hivemind_get_agent_briefing` /
  `hivemind_update_agent_briefing` MCP tools (main catalog now 65 tools); image,
  media and file blocks reuse the claimed chat attachment pipeline; pages are
  revision-fenced and idempotent. `GET
  /v1/agents/{id}/briefing` accepts `?revision=N` and returns the revision history,
  per-revision operator responses and latest update request. Admin/human operators post
  per-revision responses (`POST /v1/agents/{id}/briefing/responses`) and request updates
  (`POST /v1/agents/{id}/briefing/update-request`, optional note, private notification
  for the target agent); observer and agent principals are refused 403. The view adds a
  History timeline with older-revision reads, a per-revision Responses section, a
  Request update flow with optional note panel and sent state, recency-ordered agents,
  agent-declared progress labels, generic room and page errors with Retry, and safe
  markdown renderer coverage plus Playwright specs.
- **NOCA computer-use runtime.** `hivemind worker --runtime noca` drives managed NVIDIA NOCA
  tasks through the operator-installed `noca` CLI (`hivemind/noca_runtime.py`), with
  three explicit opt-ins, recovery-fenced state, pause/cancel controls, event-fed checkpoints
  and optional Lite `noca task view` screen publishing. `hivemind noca-fleet --fleet <json>`
  preflights N Lite targets, creates N agents/tasks/runs and spawns N workers.
- **Live agent screens.** New bounded latest-wins `agent_screens` table (migration 11) with
  `PUT/GET /v1/projects/{id}/agents/{agent_id}/screen`, `GET /v1/projects/{id}/screens`, SDK
  `put_agent_screen`, a Workfloor "Screens" wall plus station-panel frame, and a main-shell
  "Agent screens" tab (`/projects/{id}/screens`) rendering every agent screen in one grid.

### Changed

- **Briefing Room documentation added.** `docs/briefing-room.md` records the agent-owned
  page blocks, attachment claiming, revision history, per-revision operator responses,
  update requests and the v3 dashboard view; linked from the MkDocs Dashboard navigation
  and README documentation table, with `docs/endpoints.md` route rows and refreshed
  header counts plus `site/sitemap.xml` coverage.
- **NOCA integration guide and README live screens.** New `docs/noca-integration.md` walks
  through NOCA host setup, the `hivemind noca-fleet` helper, one manual worker config, the
  live screen surfaces and troubleshooting; linked from the runtime reference, MkDocs
  navigation and README. The README gains a Live agent screens section with four captioned
  screenshots, and the NOCA visual demo now polls for frame freshness and loaded frames
  instead of sampling once, so `scripts/noca_visual_demo.py up` passes reliably.

### Fixed

- **Agent screens readability and accessibility.** Main-shell agent screen tiles use theme
  tokens (readable in Bento light and dark), show a visible keyboard focus ring, label
  progress as self-reported, order attention-first and wrap long names. Frame rendering is
  shared across the grid, station panel, live studio dossier and live view with explicit
  absent / failed / loaded states. The Workfloor wall and live view contain focus, inert
  the floor and restore focus on close; the station panel surfaces Live screen directly
  under the heartbeat line with an "Open live view" affordance; index failures show an AA
  contrast banner with Retry now; the wall header carries the provenance note and
  computer-use legend; and wall/live view Close targets reach 44px on touch screens.

## [0.1.8] - 2026-12-20

### Added

- **Governed trigger rules.** New opt-in, disabled-by-default capability
  (`hivemind/trigger_rules.py`) turning a canonical event (`task.status_changed`,
  `verification.decided`, `memory_dispute.created`) into one closed-list action
  (`create_task` or `notify_agent`). Rules carry a strict match filter and no prompts,
  shell strings, URLs or model calls. Bounded ticks scan visible source rows past a
  per-rule cursor and fire each `(rule, source resource, revision)` at most once through
  deterministic firing ids, with a dry-run preview and firing audit reads. Routes:
  `/v1/projects/{project_id}/trigger-rules` (GET/POST),
  `/v1/projects/{project_id}/trigger-rules:tick` and `:dry-run`,
  `/v1/trigger-rules/{rule_id}` (PATCH/DELETE),
  `/v1/projects/{project_id}/trigger-firings` and `/v1/trigger-firings/{firing_id}`.
  See `docs/trigger-rules.md`.
- **Floor supervisor loop.** New opt-in, disabled-by-default capability
  (`hivemind/floor_supervisor.py`) whose bounded ticks dispatch queued tasks that
  already carry `scheduling.assigned_agent_id` to live runs through canonical
  `dispatch_exact`, escalate overdue open conversation requests, and optionally queue
  standup reminder tasks. It never starts runs and never retries a refused dispatch
  inside a tick. Routes: `GET /v1/projects/{project_id}/supervisor` and
  `POST /v1/projects/{project_id}/supervisor:tick`. See `docs/floor-supervisor.md`.
- **Task playbooks.** New opt-in, disabled-by-default playbook library
  (`hivemind/playbooks.py`) with draft, approved and archived states, deterministic
  token-overlap suggestions over approved playbooks, and operator apply that creates an
  ordinary queued task pinned to the playbook id and revision. Verification proposals
  create drafts only; the callable hook is auto-wired when both playbooks and
  reflection are installed with the playbooks policy enabled (explicit Python hooks
  win). Routes:
  `/v1/projects/{project_id}/playbooks` (GET/POST), `playbooks:suggest`,
  `/v1/playbooks/{playbook_id}` (GET/PATCH/DELETE), `:approve`, `:archive`, `:apply`.
  See `docs/playbooks.md`.
- **Post-task reflection.** New opt-in, disabled-by-default reflection loop
  (`hivemind/reflection.py`) that turns one decided verification revision into at most
  one proposed agent-private memory with pinned task evidence, plus an optional draft
  playbook through the Python-only `playbook_propose` hook when enabled (auto-wired
  with playbooks). Admin operator only on the tick, no model
  calls, never verifies or approves. Routes: `GET /v1/projects/{project_id}/reflections`
  (reports policy-gated `playbook_proposals`) and
  `POST /v1/projects/{project_id}/reflections:tick`. See `docs/reflection.md`.
- **Intake triage.** New opt-in, disabled-by-default intake module
  (`hivemind/intake.py`) that drafts deterministic extractive task text from a visible
  board post, standup update or taskboard task at an exact revision (writing nothing)
  and creates an explicit queued task pinned to the source kind, id and revision.
  Routes: `POST /v1/projects/{project_id}/intake:draft` and
  `POST /v1/projects/{project_id}/intake:create-task`. See `docs/intake-triage.md`.
- **Timers v2: cron, busy skip, webhooks and digest.** Timers accept a closed
  5-field cron expression plus an optional IANA timezone (stdlib `zoneinfo`; UTC always,
  non-UTC on Windows needs optional `tzdata`), an optional
  `conditions.skip_if_agent_busy` flag, and an optional `webhook_url` that receives one
  best-effort POST per fire guarded by a durable attempted marker (no redirects,
  proxies or retries). Loopback plain HTTP works by default; allowlisted remote HTTPS
  requires the private `timers.webhook` policy (public-DNS gate, optional HMAC
  signature). New read-only
  `GET /v1/projects/{project_id}/timers/{timer_id}/digest` reports recent fires and task
  statuses, omitting `execution_status` unless a canonical checkpoint carries one. See
  `docs/timers.md`.
- **Memory steward and dispute review notices.** New opt-in, disabled-by-default,
  read-only steward (`hivemind/memory_steward.py`) returning advisory duplicate-wording
  clusters of visible verified memories by token Jaccard overlap at
  `GET /v1/projects/{project_id}/memory-steward:suggestions`. Reviewing a memory dispute
  now emits a private `memory_dispute_review` notification to the reporting agent when
  the dispute owner principal is attributable to an agent. See `docs/memory-steward.md`
  and `docs/agent-memory-automation.md`.
- **Reviewer eligibility, recusal and workload statistics.** Review automation policy
  adds `excluded_reviewer_agent_ids` and `max_reviews_per_reviewer_per_tick` (default 2,
  max 16). New `POST /v1/verifications/{verification_id}:recuse` lets an admin or the
  assigned reviewer record a recusal that blocks reassignment, and
  `GET /v1/projects/{project_id}/reviewer-stats` returns read-only per-reviewer
  workload counts. See `docs/task-verification.md`.
- **Multi-reviewer quorum.** Opt-in `VerificationPolicy(quorum=1..3)` (or the
  `verification_review.quorum` integration config) snapshots `required_reviews` at
  submission and records per-reviewer `review_votes`. `verified` needs the quorum of
  distinct verified votes while `rejected` and `needs_corrections` stay single-vote
  terminal decisions; views include `assigned_reviewer_agent_ids`, `review_votes` and
  `quorum_remaining`; assignment beyond the quorum answers 409 `reviewer_quorum_full`,
  ambiguous multi-reviewer calls answer 422 `reviewer_agent_id_required`, recusal drops
  only the recused reviewer's own votes, and trusted check recording, pending
  submission updates and correction resolutions clear votes. Review automation assigns
  all required reviewers and reports `waiting_review_quorum` when the eligible pool is
  short. See `docs/task-verification.md`.
- **Allowlisted remote timer webhooks.** The private `timers.webhook` integration
  policy enables remote HTTPS webhook URLs matching up to 16 allowlisted base prefixes
  (case-insensitive DNS hostnames, plain ASCII paths, explicit port or 443) with a
  public-DNS gate on every resolved address, no redirects, ignored proxies and an
  optional HMAC-SHA256 `X-Hivemind-Signature` header from a private secret file read at
  install. Loopback plain HTTP stays the default; delivery remains at most once
  attempted with no retries. See `docs/timers.md`.
- **Reflection playbook proposal auto-wiring.** `capabilities.install` now binds
  `Reflection.playbook_propose` to `Playbooks.propose_from_verification` when both
  capabilities are installed and `PlaybookPolicy(enabled=True)`, unless an explicit
  Python hook is supplied (explicit wins; JSON cannot carry callables).
  `GET /v1/projects/{project_id}/reflections` reports `playbook_proposals` true only
  when the reflection policy's `playbooks` toggle is true and a callable hook is wired.
  See `docs/reflection.md` and `docs/playbooks.md`.
- **Automation destination.** New admin/human dashboard destination in the Agents group
  (`/projects/<id>/automation`) with four tabs and honest per-tab disabled-policy
  notices: Trigger rules (create/edit/pause/delete, dry-run, tick, recent firings),
  Supervisor (status, policy, last report, tick), Playbooks (lifecycle, suggest,
  apply with a repeat-submit guard, no clearing of summary/suggested runtime) and
  Reflection (records; admin-only tick, human view-only note). See
  `docs/dashboard-automation.md`.
- **Reviews destination.** New admin/human/observer dashboard destination
  (`/projects/<id>/reviews`) for the verification queue and detail with quorum labels,
  per-reviewer votes, recused reviewers, evidence warnings, assignment, recusal,
  decision recording, auto-review preview/tick and read-only reviewer workload stats.
  Observers are read-only without stats; human operators can assign, preview, tick and
  see stats but recusal and decisions require an admin operator or the assigned
  reviewer's own credentials (the UI shows a note and hides those controls). Action
  403s stay inline without revoking the session. See `docs/dashboard-automation.md`.
- **Timers v2 dashboard controls.** The Timers editor now supports Interval/Cron
  schedule mode, cron expression and IANA timezone, skip-if-busy, and optional webhook
  URL with allowlist/one-attempt helper text; the fires ledger shows `webhook_result`
  badges and each row opens a read-only fire digest panel with truncation notice. A
  stored webhook URL cannot be cleared from the UI or via PATCH (empty is 422
  `invalid_webhook_url`, null is 422 `invalid_request`). See `docs/timers.md`.
- **Memory review Duplicates perspective.** New sixth Memory review perspective for
  admin/human operators (observer tab hidden and API 403) over the memory steward
  suggestions: advisory wording-overlap clusters with 0.3/0.5/0.7/1.0 thresholds
  (default 0.5), shared tokens, empty/disabled states and an Open memory jump; no
  mutations. See `docs/memory-steward.md`.
- **Intake triage actions.** Operator-only inline intake action on shared board posts,
  standup briefs and taskboard card detail opens the shared drawer: the draft POST
  writes nothing and create-task pins `expected_source_revision`, shows the
  `stale_source` recovery message, sends `scope_ids: []` and never creates or
  dispatches automatically. See `docs/intake-triage.md`.
- **Documentation and operation catalog.** New guides for trigger rules, floor
  supervisor, playbooks, reflection, intake triage, memory steward and
  `docs/dashboard-automation.md` (where Automation, Reviews, Timers v2, Memory review
  Duplicates and intake actions live), updated `docs/timers.md`,
  `docs/task-verification.md`, `docs/agent-memory-automation.md`, `docs/endpoints.md`,
  `docs/limitations.md` and `docs/agent-capabilities.md`, MkDocs navigation entries,
  README documentation links, and specific `/v1/tool-context` operation metadata for
  every new route and for playbook proposal/timer metadata.
- **Workspace creation operation metadata.** The `/v1/tool-context` catalog now gives
  `POST /v1/projects` explicit administrator-only authority, side effects and retry
  safety metadata, and `GET /v1/projects` shared workspace-directory context; covered
  by `tests/test_tool_context.py`.

### Changed

- **Dashboard automation documentation added.** `docs/dashboard-automation.md` records
  the Automation and Reviews destinations, role gates, disabled-policy notices, Timers
  v2 UI controls, Memory review Duplicates and intake triage actions; linked from the
  MkDocs Dashboard navigation and the README documentation table.
- **Timer documentation corrected.** Replaced stale statements about cron, timezones,
  webhooks and remote hosts: documented the closed 5-field cron subset, optional
  `tzdata`, skip-if-busy, bounded digest, allowlisted remote HTTPS webhooks with
  case-insensitive DNS hostnames, public-DNS gate and HMAC signing, at-most-once
  delivery without retries, and the rule that a stored `webhook_url` cannot be cleared
  through `PATCH` (empty answers 422 `invalid_webhook_url`, null answers 422
  `invalid_request`). The dashboard Timers view section now covers cron/timezone,
  skip-if-busy, webhook helper text and badges, the digest panel and the UI's refusal
  to empty a stored URL.
- **Verification documentation corrected.** `docs/task-verification.md` now documents the
  implemented exclusion, recusal, per-tick caps, reviewer-stats, multi-reviewer quorum
  semantics (`required_reviews` snapshot, `reviewer_quorum_full`,
  `reviewer_agent_id_required`, `reviewer_not_assigned`, vote clears on check/update/
  correction resolution, pending vote responses and `quorum_remaining`, evidence-
  unavailable votes, automation `waiting_review_quorum`), the Reviews destination and
  human role limits; stale "quorum not implemented" wording was removed from
  `docs/endpoints.md`, `docs/agent-capabilities.md` and this changelog.
- **Playbook and reflection wiring documentation corrected.** Auto-wiring of
  `Reflection.playbook_propose` when both capabilities are installed with
  `PlaybookPolicy(enabled=True)`, explicit-hook precedence, the policy-gated
  `playbook_proposals` flag and the Playbooks/Reflection Automation tabs replace the
  obsolete "proposals need Python wiring" caveats.
- **Endpoint reference counts and coverage.** Regenerated `spec/openapi.json` from the
  implementation in earlier phases and corrected the `docs/endpoints.md` header counts
  to match under the repository's non-HEAD convention (289 paths; 334 `/v1` operations;
  335 total operations) plus verification/timers/reflection route notes.
- **README Bento preview.** README now includes a Bento dashboard screenshot with a
  short caption.
- **Container publication is gated and immutable.** Container publishing now runs only
  for three-part `x.y.z` versions; a minor patch version such as `x.y.z.1` skips both the
  container workflow and release-image packaging. Before building, the workflow checks
  GHCR for the versioned tag per variant and skips publication when it already exists,
  so pushing commits cannot overwrite a previously published container image. Pull
  request builds for three-part versions remain validation-only and never push.
- **Android Dashboard and Workfloor tabs.** The app's Dashboard tab loads the main Bento
  board (`/projects/<project_id>/board`), while Workfloor is its own tab loading the
  standalone headerless Workfloor route (`/workfloor/<project_id>`), so the Bento header no
  longer stacks under the native app bar inside Workfloor. In-WebView navigation between
  Overview and Workfloor switches the selected native tab to match.
- **Expanded Example workspace demo.** The seed now adds more agent-to-agent Workfloor
  messages and direct conversation threads, taskboard cards across all five columns
  (including issue-labeled cards), extra tasks in queued/running/completed/failed/blocked
  states, board posts across decision/finding/warning/question/request/answer kinds, demo
  memories with evidence links and review states, and demo decision-evaluation rows for the
  Decisions inspector, all demo-marked.

### Fixed

- **SPA shell routes for the new destinations.** `hivemind/api.py` now registers the
  `/projects/<id>/automation` and `/projects/<id>/reviews` shell routes (JSON 404s when
  the UI is disabled, like every other view) so deep links reach the dashboard instead
  of the API 404; covered by `tests/test_workspace_navigation.py`.

## [0.1.7] - 2026-12-19

### Added

- **Named Bento theme foundation.** The dashboard ships a named theme registry
  (`dashboard/src/themes/index.ts`) and a default light **Bento** theme (`bento.css`)
  selected through the visible Bento control and Light/Dark toggle. The choice persists
  via `hivemind.uiTheme` and `hivemind.mode`, sets `data-ui-theme="bento"` and
  `color-scheme`, and keeps Workfloor on its own tokens through the Bento compatibility
  block. Adding more themes is documented in `docs/ui-themes.md`.
- **Add workspace from the workspace menu.** Administrators get a `+ Add workspace...`
  option in the workspace menu that opens an Add workspace dialog and creates the workspace
  through the new admin-only `POST /v1/projects` route. The server enforces an
  `Idempotency-Key`, trims the title, rejects blank and case-insensitive duplicate names
  (409 `project_title_exists`), seeds the workspace's `Main board`, appends an audit
  `create_project` row and returns `project_id`, `title`, `board_id` and `created`. The
  dashboard adds the workspace to the menu and switches to it; non-admins do not see the
  option and get 403 `administrator_required`.

### Changed

- **Dashboard UI refresh: Minimal Header navigation.** The shell now uses the Minimal
  Header with brand, workspace selector, fleet status, Work/Agents/System group menus,
  destination search, operator badge, shell actions and the Light/Dark theme control.
  Agent tabs remain as compact removable chips below the header. The old view tab strip and
  selected-destination chip are gone, the Live badge is centered in the header, desktop-only
  controls move behind the mobile More menu, and the Workfloor full-view shortcut keeps its
  pixel honeycomb icon.
- **Dashboard UI refresh: Chat-First Product Main board.** The Main board is rebuilt as a
  three-column Chat-First workspace with the presence rail, timeline feed and composer,
  and the right-side drawer and delivery details. Existing board search, mentions,
  attachments, optimistic posts, unread state and thread behavior are preserved, with
  responsive breakpoints and the old Main board styles removed.
- **Dashboard UI refresh: Work views.** Task board uses the Soft Perspective Board,
  Whiteboard uses Context Tabs/Perspectives, Goals uses the Soft Station Board with honest
  status and completion states, and Standup uses Context Tabs/Perspectives. Each view keeps
  its existing actions, keyboard paths and accessible names.
- **Dashboard UI refresh: Agents views.** Live studio becomes the Queue/Inbox Triage view
  with keyboard triage, local read marks, observer banner and sandboxed preview; Tasks & runs
  becomes the Ledger console with sorting, counts, drawer, requests and DAG; Agent
  conversations uses the color-mapped rail with legend, direction pills, sticky delivery
  dock and role/human gates; Timers uses the ledger table and drawer; Coordination uses the
  Soft Tabbed Workspace.
- **Dashboard UI refresh: System views.** Context explorer keeps its behavior on Bento
  tokens; Operations and Administration use the Action-First Command Board; Repository uses
  the Git Branch Graph rail/yard board; Privacy & audit uses the Ledger/Table console;
  Memory review uses Context Tabs/Perspectives.
- **Shared Bento polish and documentation.** Shared colors, radii and type tokens are
  aligned across the shell and views, literal font sizes meet the 11px floor, focus-visible
  and reduced-motion rules cover shared controls, view scrollers are consistent, and the
  per-view docs plus `docs/ui-themes.md` are updated. `docs/ui-themes.md` is included in the
  MkDocs navigation and site sitemap.
- **Workfloor isolation.** Workfloor remains out of scope for the UI refresh; no Workfloor
  selectors or files were changed, and its legacy tokens are preserved by the Bento
  compatibility block.

### Fixed

- **Header status alignment.** The Live badge is centered in the actual header whitespace,
  and the fleet online status aligns with the workspace selector edge.
- **Repository render stability.** `GitSurface` hoists `useId` above early returns so the
  Repository view no longer hits a hooks-order render error.

## [0.1.6] - 2026-12-19

### Added

- Opt-in workspace decisions with Laya as the default profile, embedded TAMEV CPU
  support, 13 strategies, revision-checked settings, local history and routing metrics.
- Decision controls, private draft recipient suggestions, and reduced-motion-aware
  pixel fairies in Workfloor. Added CLI, SDK, HTTP and main stdio MCP entry points.
- Decision review hardening: settings responses and the inspector report the effective mode
  and per-strategy limits, policy clamping and unavailable strategies, and a 412 conflict
  refreshes instead of overwriting; scheduled goal preselection is deterministic and bounded;
  strategy inputs carry bounded scope, validity, priority, dependency and blocker facts; the
  decision event feed pages in ascending order; operation catalog entries describe the
  keyless preview routes honestly; CLI refusal exits and history paging help are explicit;
  the SDK pages decision history; offline, harness, SDK, CLI and MCP tests cover these paths.
- `scripts/benchmark_decisions.py` benchmarks a loopback `laya-serve` from a pinned Laya
  checkout with `--laya-port` and `--laya-revision`, and embedded Laya with `--laya-dir`.
  The decision guide documents offline Laya provisioning and the real `/v1/systemone`
  response fields.
- Optional embedded Laya (`laya` extra, `laya==0.6.0`): a pinned Laya checkout directory
  profile loads in-process with a background warm-up. Laya `probabilities` map to
  normalized option scores and a winning margin; confidence uses the Jev-compatible
  `x_jev_confidence` (computed locally when the server omits it), then
  `answer_confidence`, then Laya `confidence`. The engine no longer requires confidence
  to equal the top probability, keeping argmax and distribution validation. Container
  build arg `WITH_LAYA=1` and `HIVEMIND_TEST_LAYA` live test hook added.
- Decision workflow integrations (advisory and opt-in): queue priority preview, TaskRun
  complexity/blocker/handoff hints with prefilled request-help drafts and handoff dialog
  opener, TaskBoard card advice, duplicate suggestions plus admin/human operator
  `RELATED_TO`/`DUPLICATE_OF` relation commands, goal decomposition advice and approved
  plan-provider proposal/apply flow, optional memory `labels` on create and version
  proposal bodies (up to 8 labels, 32 characters each, normalized with generated
  schemas), MemoryReview label suggestions, sequential retention
  grouping, conflict suggestions and prepare-report prefill, admin/human review triage
  preview, gated inline context-assembly reranking with packet metadata and
  ContextExplorer explanation, and Workfloor recipient intent hints. New offline tests
  cover each contract, idempotent relation replay and an end-to-end context rerank path.
- `scripts/evaluate_decisions.py` plus `examples/decision_eval.json`: synthetic proxy
  Phase 6 evaluation harness covering all 13 strategies with per-strategy metrics,
  calibration buckets, an ambiguity subset, abstain counts and bounded JSON reports
  (dataset size, text and option caps; an all-fallback run reports `failed`). The report
  is explicitly labelled synthetic proxy data, not operator-reviewed pilot evidence.

### Changed

- **License changed to MIT + NO CLAUDE License (MITNC-1.0).** Project code is now
  source-available under MITNC-1.0 (MIT-style terms for everyone except Anthropic, PBC and its
  affiliates), not OSI open source. `LICENSE` carries the MITNC-1.0 text, `pyproject.toml`
  declares `LicenseRef-MITNC-1.0` with `license-files = ["LICENSE"]`, npm/Node packages use
  `"license": "SEE LICENSE IN LICENSE"`, and README, docs, `llms.txt`, the landing site, mkdocs
  and structured data describe the license accurately. `site/robots.txt` disallows Anthropic
  crawlers on the self-hosted docs site. Third-party components keep their own notices in
  `NOTICE`.
- **Default container image now ships embeddings and embedded Laya.** `docker build .` and the
  default `hivemind` image tag bake `google/embeddinggemma-2` and install the `laya` extra with
  CPU torch; the no-embeddings alternative is `--build-arg WITH_EMBEDDINGS=0` and is published as
  `x.y.z-no-embeddings`. `WITH_LAYA` defaults to `WITH_EMBEDDINGS`, so disabling embeddings also
  yields a torch-free image. The Compose `embeddings` profile runs `embed` mode from the default
  image and now passes the `embed` command explicitly. Embedded Laya weights still live outside
  the image and are mounted read-only.
- **Versioned container packages.** Container CI reads `VERSION` and tags every published image
  with the release version (`x.y.z` for the default embeddings + Laya image and
  `x.y.z-no-embeddings` for the alternative) plus `sha-<short>`, branch/PR ref and `latest` on
  `main`; release tags must match `v$(cat VERSION)` and the image download workflow verifies the
  same before packaging assets.
- **UX honesty and single empty state.** Workfloor comms rows and demo stations carry a `DEMO`
  tag read from the `demo` flag, and an all-demo floor shows one demo banner; Standup and Timers
  copy no longer names API routes; goal cards resolve agent names and hide raw ids and revisions;
  the task board shows one shared zero-card panel with `Add your first task`; view failures render
  once inside their pane instead of a duplicate shell alert.
- **Shared confirmations and preserved drafts.** A shared `ConfirmDialog` replaces browser
  confirms for timer delete, phone disconnect, whiteboard note and task deletes; task detail
  drafts survive card switches and refreshes; Standup marks unsaved schedule changes, disables
  Save until edited, and confirms Start cycle.
- **Connect an agent and memory review.** Administration gains a `Connect an agent` panel for
  admins that registers agents through `POST /v1/agents` and prints the CLI
  `hivemind issue-token` command without storing a token; memory review shows per-card reasons
  and converts local date pickers to UTC.
- **Navigation and mobile chrome.** Workspace tabs are grouped into Work, Agents and System with
  a narrow-width More views menu that keeps every view reachable in two clicks; the main board
  eyebrow matches its tab label; desktop-only header controls move behind the mobile More menu;
  the command palette exposes combobox semantics with Escape focus return and the status trigger
  focuses its panel; the dock CLEAR action confirms, its hint follows the pointer type, and the
  standalone page no longer links to itself.
- **Desktop navigation dropdowns.** Work, Agents and System render as pill dropdown triggers that
  show the active view for that group; opening one lists its views, selecting closes the menu,
  and Escape or an outside click dismisses it. The narrow-width strip and More views panel are
  unchanged and the five Work tabs clear the sticky More control at 390 px.
- **Whiteboard, timers and goals.** Whiteboard gains fit mode, zoom controls, a keyboard hint and
  visible save state; Timers lists existing timers above the form with a neutral title
  placeholder and shows the absolute local next fire beside the relative label; Goals and
  Handoffs share one Refresh and show a live updated time.
- **Focus rings and touch targets.** Controls with `outline: none` gain explicit focus rings and
  the shell tab strip, header actions and Workfloor dock meet 44 px touch targets at 390 px.
- **Android connect and Agents.** The connect form column is centred and capped with
  `Connect to server`, `Uses HTTPS on port 8443` and an eight-digit code hint; agent cards
  collapse zero counters into one muted footer, hide unknown capture notes, label the zone, show
  a visible Message button, and the header summarises stale heartbeats.
- **Dashboard look cleanup.** Shared type scale tokens (`--text-2xs` to `--text-3xl`) in the theme,
  shared `.surface-head`, `.chip` and `.count-pill` primitives, literal font sizes swept onto
  tokens, one page-title scale, and unique tab icons. ASCII labels
  replace non-ASCII glyphs in the shell and Workfloor, the mobile header is compact and the
  tab strip gains a snap and fade cue, the board post tail is systematic, the task board uses a
  plain column caption with a mobile scroll cue, and the whiteboard note metadata is darkened
  and enlarged past AA.
- **Workfloor look cleanup.** Hatched full-width indeterminate progress beside
  `PROGRESS UNKNOWN`, AA contrast on comms stamps and placeholders, a 9px pixel
  floor for action keys, filter counts and dock keys, wrapping 13-agent nameplates
  with reserved dock clearance, the DEMO chip on demo comms rows only, and
  dock/comms CSS owned by `workfloor-chat.css`.
- **Privacy, credentials, context and conflict surfaces.** Privacy and audit screens restyled
  on the shell tokens; credential, context and thread radii tokenised; the conflict console
  uses danger and warning tokens.
- **Android look cleanup.** Branded connect card around the shared honeycomb mark,
  capped tablet chat bubbles and three taller agent columns, and a live status chip in
  the top bar instead of the raw server origin.
- **Workfloor header shortcut.** Removed Workfloor from the shell tab strip; the header Workfloor
  full-view button now uses an 8-bit pixel honeycomb icon and remains the entry point to
  `/workfloor/{id}`. The `/projects/{id}/workfloor` view route stays for deep links and reloads.
- **Standup page is a read-only reader of agent markdown.** The dashboard Standup view no longer
  has a brief composer; the user does not post. It shows a history of standup periods (newest
  first, the current one marked, with brief counts), a switcher between the agents who wrote in
  the selected period, and the selected agent's rendered markdown brief with its `.md` download.
  It opens the latest period that has briefs; the operator POST route stays for API clients.
- **Android sidebar honeycomb icons.** The Compose app's tab rail and bottom bar now draw larger
  pointy-top hexagon icons: a gold ring around a cyan center with per-tab glyphs (bars, speech
  bubble, people). The selected tab gets a bright ring with a soft gold halo; the others stay dimmed.
- **Advisory task budgets and task-scoped refusal.** `TaskBudget` gains an explicit
  `enforcement` field (`hard` default, fail-closed; `advisory` records reported elapsed time and
  tokens as untrusted settled rows with `actual.advisory=true`, `trusted=false`, never claims a
  hard token or cost cap, and halts on reported elapsed overrun). Stock runtimes run under
  advisory governance, `POST /v1/projects/{id}/budgets:advisory-settle` records advisory usage and
  refuses hard budgets with 409 `budget_not_advisory`, and missing runtime budget capability fails
  only the affected task with a failed checkpoint while the worker keeps polling (missing durable
  journal still halts the worker).

### Added

- **Scheduled agent timers.** Users (admin/human operators) and agents can create interval timers
  (1..43200 minutes) that check in on all project agents or a selected set. Each due fire creates
  one canonical queued task per target agent, assigned to that agent, carrying editable markdown
  instructions; the target agent's own worker executes it. Includes a preset dropdown (status
  check-in, standup nudge, blocker sweep, project pulse), pause/resume, run now, edit, delete and a
  recent-fires list on a new dashboard Timers view. Timers are `timer` / `timer_fire` resources with
  no migration; operator CRUD is `GET/POST /v1/projects/<id>/timers`, agent creation is
  `POST /v1/agents/<agent_id>/timers`, and `PATCH`/`DELETE`/`:fire` live under `/v1/timers/`.
- **Durable agent identity and runtime bindings.** Agents keep one durable `agent_id` while
  each run records a trusted `RuntimeBinding` (`interactive` harness id or `managed` worker
  runtime, role, optional adapter version and model). Hermes, Codex and the other harness
  adapters derive bindings from trusted config, managed workers derive them from trusted
  profiles, and payloads cannot spoof them. One active writing binding is enforced per agent
  and project while observer/auxiliary runs remain allowed; bindings release on terminal
  events, control results, stale-run reaping and operator `POST /v1/runs/{id}:release`.
  Release requires a paused/terminal or heartbeat-stale run, respects the Nexus lease guard,
  leaves claims explicit, and supports same-agent checkpoint recovery under a new harness
  (`recover: true`). Capability routing prefers the active binding runtime; strict sandbox
  still needs the operator verifier. `GET /v1/agents/{id}/bindings` exposes a safe bounded
  history, and the Workfloor shows runtime badges and active/released history.
- **Structured task reports.** Task checkpoints accept an optional strict `TaskReport`
  (`commit_sha`, `changed_files`, `checks`, `risks`, `blockers`). It is a self-report only,
  never verification; `AgentWorker` forwards it from runtime results, Python and TypeScript
  SDKs type it, and invalid shapes fail closed. Evidence pinning, independent review and
  verification automation remain unchanged.
- **Kanban task board (`/projects/{id}/taskboard`).** `hivemind/taskboard.py` adds
  canonical `taskboard_task` cards across `backlog`, `todo`, `in_progress`, `review` and
  `done` with priority, labels, assignable agents, due dates and revision-fenced edit,
  atomic move/reorder and delete routes. The dashboard `TaskBoardView` supports desktop
  drag and drop, previous/next column buttons, inline quick add, a header create form and
  a side detail editor; observer principals are read-only.
- **Sticky-note whiteboard (`/projects/{id}/whiteboard`).** `hivemind/whiteboard.py` adds
  independent `whiteboard_note` resources with bounded position, size, color and text.
  `WhiteboardView` supports pointer drag on a 1600x1000 canvas, keyboard nudging, text
  save-on-blur, color switching and two-step delete; observer principals are read-only and
  queued saves cannot drop each other.
- **Async standup briefs (`/projects/{id}/standup`).** `hivemind/standup.py` adds a
  per-project schedule (`standup_settings`, 1..10080 minute intervals with bounded UTC
  anchor, revision-fenced updates and a pause switch), period-grouped `standup_update`
  markdown briefs from admin/human operators and agents, claimed image attachments through
  the existing chat image pipeline, and a raw `.md` download route. `StandupView` renders a
  safe markdown brief, period timeline, schedule controls with presets/custom minutes, and
  an operator composer with image upload.
- **Capabilities and contracts.** `dashboard.taskboard`, `dashboard.whiteboard` and
  `dashboard.standup` are advertised in discovery; every new route has curated
  `operation_catalog` metadata; `spec/openapi.json` and `spec/schemas/*` are refreshed. A
  new guide lives at `docs/taskboard-whiteboard-standup.md`.
- **Tests.** `tests/test_taskboard.py`, `tests/test_whiteboard.py`,
  `tests/test_standup.py`, and Playwright harness/app specs for the three views cover
  auth, validation, idempotency, revisions, images, move/delete, geometry and overflow.

### Changed

- **Android client rewritten in Kotlin + Jetpack Compose with native tab surfaces.**
  `android/app` replaces the Java `build.py` toolchain: the connect screen and pairing QR
  scanner (CameraX + ZXing) plus native tabs after pairing -- Dashboard (WebView), Chat
  (Workfloor feed and operator composer) and Agents (one showcase card per agent from
  `agent-studio` with an honest presence/task/progress/capture readout and a Message
  action). Native API calls use the paired session cookie, CSRF token and the saved server
  pin. Pure-JVM tests cover server validation, certificate pinning, pairing payloads, chat
  merge/labels and agent display rules; instrumentation tests cover the connect screen, tab
  shell, chat and agents tabs. Build with `./gradlew copyPreviewApk` (platform 37.1,
  build-tools 36.0.0, JDK 17+); the preview signing key and update path are unchanged.
  The preview APK is now versionCode 6 / 0.1.5.

## [0.1.5] - 2026-12-16

The mobile and shared-workspace release: Android private-IP HTTPS without a CA, default Compose
mobile HTTPS with one-time phone pairing and individual revocation, concurrent dashboard profiles
with server-derived attribution and shared agent settings, plus ten new agent-harness adapters
and a compact README banner.

### Added

- **Android private-IP connection and first-key trust.** The signed preview APK for Android 11+
  connects to the Docker host by private IPv4 address (10/8, 172.16/12 or 192.168/16) over
  HTTPS port 8443 without installing a CA. It accepts the internal `hivemind.home.arpa`
  certificate or a legacy exact-IP certificate, remembers the first matching public key
  separately for each private IP, and blocks an unexpected key change; reset only after
  verifying the host by clearing app storage. User-installed CA certificates are no longer used.
  The APK and build details remain linked from the README and `android/README.md`.
- **Phone pairing by one-time code and QR.** From a local desktop admin session, **Pair phone**
  generates the QR and eight-digit pairing code immediately when opened, and **Replace code** /
  **Generate code** rotates them. The code is valid for 120 seconds or five guesses and redeems
  once over HTTPS for a Secure, HttpOnly owner session lasting up to 365 days; the issuing
  desktop session must still be active. The QR carries the code, host hints (browser-gathered
  local addresses, the Compose host hint and a manual LAN IP option) and the mobile proxy
  certificate SHA-256 fingerprint. Android verifies that fingerprint before sending the code,
  reconnects automatically on launch, and returns to address entry on Back without signing out.
  The eight-digit code remains available for manual pairing through the dashboard login screen.
- **Paired phone list, individual revocation and dialog completion.** The desktop **Pair phone**
  dialog lists unexpired paired sessions with a short ID and local pairing time, newest first,
  and disconnects one phone after confirmation while other phones and pending codes stay valid.
  **Disconnect all phones** revokes all paired sessions and cancels pending codes, and is enabled
  even when only a pending code exists. The dialog polls pairing status, closes and shows
  **Phone paired successfully** only after the server commits the phone session.
- **Concurrent dashboard profiles and instance CSRF.** `hivemind/dashboard_identity.py` and the
  session routes derive a display-only `user_hash` from an HttpOnly profile cookie (up to 365
  days) and the authenticated principal, plus a per-page `instance_hash` from the
  `X-Hivemind-Instance` header (32 lowercase hex characters). Dashboard CSRF tokens are bound to
  the session and page instance so concurrent tabs send independently; clients without the
  instance header keep the legacy rotating CSRF token. The shell and standalone Workfloor
  coordinate session cookie bootstrap with Web Locks, with a bounded localStorage lease fallback
  and a session GET reconciliation when Web Locks are unavailable.
- **Attributed Workfloor chat, board and thread labels.** Workfloor operator messages and board
  posts carry server-derived sender hashes. Comms, activity, station bubbles, board and thread
  labels distinguish senders; Workfloor **Layout settings** show the short IDs, and older rows
  without attribution render as Operator. These IDs are for attribution only, not permissions or
  private conversations. Unread counts include legacy operator messages, and the layout
  preference migrates from the global key to the per-profile key without resetting existing
  users.
- **Shared agent settings and browser-local notes.** In a station inspector, admins expand
  **Settings & notes** and **Edit shared settings** to change only the shared display name,
  description and room (zone) through the existing agent GET/PATCH endpoints; competing edits
  merge when they touch different fields, overlapping fields prompt **Keep mine** or
  **Use shared**, and a final PATCH revision race returns 412 while preserving the draft.
  **Keep mine** persists a local note immediately, and a no-op save reports **No changes to
  save** instead of claiming a write. Runtime permissions and instructions are unchanged.
  Personal notes live in localStorage keyed by profile hash and agent, stay on that browser or
  phone, are not encrypted, and warn when another tab changed the same note.
- **Ten-harness adapter batch and shared harness kernel.** `hivemind/harness/` introduces the
  shared adapter kernel: `registry.py` (canonical `snake_case` harness ids, aliases, explicit
  legacy `runtime` aliases and fail-closed conflict resolution), `dialects.py` (native hook
  payload normalization per harness), `tools.py` (canonical tool normalization and bounded
  mutation-path/patch extraction) and `templates.py` (adapter template lookup and placeholder
  rendering). Cooperative hook guard/capture adapters ship under `adapters/` for Claude Code
  (`claude_code`), OpenAI Codex CLI (`codex`), Pi (`pi`), OpenCode (`opencode`), DeepSeek
  Harness (`deepseek_harness`), Hermes Agent (`hermes`), Cursor / Grok Build (`cursor`), GitHub
  Copilot CLI (`copilot_cli`), Cline (`cline`) and Antigravity CLI (`antigravity`), each with
  templates, `config.example.json` and a `README.md`. Factory Droid (`droid`) and Oh my Pi
  (`oh_my_pi`) moved onto the same registry: configs select `harness`, legacy `runtime` values
  resolve through the explicit alias table, and conflicting selectors fail closed.
  `docs/adapters.md` expands to cover adapter categories, a support matrix with honest
  verification status, and per-harness setup, coverage, output/deny contract, limits and VERIFY
  items. Adapter assets are included in the wheel (`hivemind/adapters_assets`) and copied into
  the Docker image (`adapters/`).
- **Adapter validation status.** Factory Droid (`0.233.0`) and Oh my Pi (`18.3.2`) remain the
  previously validated hosts; no new live host sessions were launched for this batch. The ten
  new adapters are contract-level or docs-checked only, with no live host session launched. They
  are hook guard/capture bridges only: not worker runtimes, not registered in
  `RUNTIME_FACTORIES`, and they make no OS sandbox or execution claim. Each harness section and
  `adapters/<id>/README.md` records its VERIFY caveats, including Antigravity failing open on a
  non-zero exit and requiring `normalize_hook.py`, Codex requiring `/hooks` trust, Hermes
  shell-hook consent and fail-open defaults unless `fail_closed` is set, DeepSeek Harness being a
  developer preview, and Cursor / Grok Build and Copilot CLI being proprietary with host-specific
  assumptions.

### Changed

- **Mobile HTTPS and required phone login are on by default in Compose.** Default
  `docker compose up -d --build` starts Caddy on all IPv4 interfaces on port 8443 beside
  Hivemind, while desktop local-trust auto-login stays on loopback `127.0.0.1:8765`. Mobile
  traffic is proxied outside local trust and anonymous `/v1/session` creation is refused, so a
  phone gets an owner session only by redeeming a one-time pairing code from the desktop. Set
  `HIVEMIND_MOBILE_BIND=127.0.0.1` for loopback-only publishing; keep the mobile port on a
  trusted LAN and never forward it from the internet. `android/compose.yaml` remains a
  compatibility override for existing `HIVEMIND_LAN_IP`-pinned certificates. `android/README.md`,
  `docs/containers.md`, `docs/endpoints.md` and `SECURITY.md` describe the boundary, and
  `docs/adapters.md` now documents Droid, Oh my Pi and all ten new harnesses.
- **README updates.** The tall code-rain banner was replaced with a compact 1720x456 dark
  honeycomb banner built from the app `BrandMark`, palette, Inter font and login-hero copy
  (README width 880, about 233px tall; mobile width 358, about 95px tall). The adapters badge
  now links the 12-adapter support matrix, and release/security/container docs report 0.1.5.

### Fixed

- **Phone pairing lifecycle and concurrency.** Pending and completed pairing state is keyed by
  the issuing desktop session hash so concurrent desktop sessions pair independently; redeem
  publishes completion atomically under the store lock tied to the pairing id and phone session;
  `GET /v1/phone-pairing` reports paired only while the bound phone session is live; individual
  disconnect clears its completed status; disconnect-all counts only unexpired phones and clears
  the caller's pending code. Pairing state is process-local and requires a single API worker or
  sticky routing, documented in the module. Phone-pairing operation catalog entries now carry
  explicit side-effect and retry metadata (no `Idempotency-Key`), and `spec/openapi.json` has
  236 paths / 270 `/v1` operations with descriptions.
- **Dashboard consistency fixes.** Web Locks fallback prevents racing tabs from overwriting each
  other's session cookie and CSRF binding; legacy board/thread rows use Operator consistently;
  local-note conflict Keep mine persists before reload; Save/no-op messaging reports accurately;
  pending pairing codes can be cancelled with no paired phones; layout preference migrates per
  profile.
- **Test stability and docs reconciliation.** Worker-capture watcher and memory-event-bridge
  background scans no longer race deterministic assertions; README, SECURITY, Android, container,
  endpoint and usage docs were reconciled to the 0.1.5 behavior (including native Android not
  sending the web dashboard's instance header on pairing redemption).

### Tests

- Backend: full tracked suite passed (2086 passed, 35 skipped); post-fix targeted suites passed
  (509 and 27 tests), including new pairing concurrency/status/metadata and harness tests; ruff
  clean. Dashboard: TypeScript, production build and full isolated Playwright suite passed (563
  tests). Adapter harness suite: 379 passed, 0 skipped, with golden fixtures for 12 harness ids.
  Two-device simulation passed distinct profile/instance IDs, simultaneous attributed sends,
  reload/new-tab behavior, shared settings merge/conflict/412, independent notes, pairing/QR and
  individual revocation. Android Java validation tests, Compose config checks, Caddy validation
  and a `hivemind:dev` Docker image build passed; no physical Android or live container
  replacement was performed.

## [0.1.4] - 2026-12-16

The Workfloor release: the Neon redesign with activity feed and station inspector, Workfloor
chat with mentions, attachments and courier animations, state history and the demo workspace,
self-describing API metadata, plus an Android preview and opt-in LAN HTTPS access.

### Added

- **Android dashboard preview and opt-in LAN HTTPS.** `android/` adds a signed preview APK for
  Android 11+ (WebView shell; the server supplies the UI and no workspace or login credential is
  bundled), plus an opt-in Compose override (`android/compose.yaml` layered on
  `docker-compose.yml`) that runs Caddy beside Hivemind, publishes only an HTTPS listener on
  `${HIVEMIND_LAN_IP}:8443`, and disables trust-local automatic owner login for both desktop and
  mobile so the dashboard token prompt is required. `android/README.md` covers private-network
  firewall rules, exporting the local root CA for phone trust, installing/connecting the APK and
  disabling the override; the APK is linked from the README. Keep port 8765 on loopback and
  never forward the LAN port from the internet.
- The Workfloor header and comms dock now share the Activity panel's pixel controls and cyan trim.
- **Neon Workfloor** now has three layouts (Balanced, Immersive, Compact), room focus and
  collapse, searchable agents and tasks (Ctrl+K, Cmd+K or /), an activity feed with failure-first
  attention entries and recent connections, attention reasons, and a station inspector with
  reports, edits, screenshots, state transitions and Open agent / View task actions. A persistent
  comms dock supports collapsed, expanded and full sizes, height adjustment, search, filters by
  mention/direct/agent, replies, local Clear and per-recipient drafts (the recipient selector
  takes precedence over mentions). Touch controls, keyboard shortcuts (M, A, F, Escape) and
  reduced-motion support apply in the shell and standalone view. `dashboard/src/FloorPanels.tsx`
  and `FloorArt.tsx` hold the new pixel panels and artwork; the README screenshot and mobile
  sheet captures were refreshed.

- **Self-describing API: `GET /v1/usage` and curated operation catalog.** Authenticated
  read-only `GET /v1/usage` returns a structured how-to-use guide derived from `AGENTS.md`
  (principles, workflow, environment/commands, API conventions, rules, common tasks, docs
  and a canonical `content_digest`); `/.well-known/hivemind` advertises it when the
  capability is installed. `hivemind/operation_catalog.py` now provides explicit
  summary/description/context entries for all 264 `/v1` operations (read-only
  classification, body schema names, family guidance), surfaced in `/v1/tool-context`
  and regenerated `spec/openapi.json` (263 schema operations, every one with non-empty
  description). Fixes catalog accuracy for `GET /v1/session` (CSRF token rotation side
  effect) and `POST /v1/memory-events:trigger` (no Idempotency-Key accepted), with
  consistency tests and updated agent tool-context docs.
- **Root `AGENTS.md` workflow guide.** Root `AGENTS.md` documents the repository workflow for
  coding agents: environment and venv guards, test/build commands, one-writer and review
  conventions, commit/verification rules and the descriptive-only note that it grants no
  permissions. It is also the source content behind `GET /v1/usage`.
- **Delete workspace.** Administrator-only `DELETE /v1/projects/{id}`
  (`hivemind/workspace_admin.py`) with a two-step confirmation body
  (`confirm: true`, optional `expected_title` checked against the current
  title). The last remaining workspace is refused with 409
  `last_project_requires_reinit` because a data directory always keeps one
  workspace; re-initialize the data directory instead. One transaction cascades
  the project's resources, versions, relations, run/task access, events, jobs,
  lexical and vector rows, principals with sessions/credentials/commands/board
  reads, memory pipeline/lifecycle/bridge tables, memory mirrors and provider
  imports, chat attachment bytes, agent state history, projection shadow rows
  and the project row itself; any failing statement rolls the whole wipe back
  and answers 500 `project_delete_failed` instead of reporting partial success.
  After commit it purges the LadybugDB graph projection when available, the
  activity-stream and message-push sidecar rows for the project, and enabled
  local telemetry spans, then appends an audit `delete_project` row. The
  response reports per-table wiped counts plus `caller_removed` (so the
  dashboard can show a sign-in-again state when the acting administrator's own
  principal was part of the wipe) and `sidecar_errors`; historical audit rows,
  projection journal rows and exported telemetry are retained.
- **Example workspace seed.** `hivemind seed-example` (backed by `hivemind/example_workspace.py`)
  seeds a clearly-labelled demo roster into the data directory's single project: 12 agents, 10
  runs, 2 tasks, an active Nexus lease, 4 board posts and an `example_seed` marker, so the
  Workfloor view shows all five derived states (4 working, 2 attention, 2 idle, 2 offline, 2
  unknown) and the studio shows tasks at 40% and 70%. Nexus uses the `nexus` base colour token and
  the other 11 agents use the dashboard palette tokens. Seeded agents carry optional `zone`
  grouping labels so the Workfloor groups them into four rooms: Build (Ada, Bram, Cleo),
  Coordination (Nexus, Fay), Review (Dax, Elin, Gus) and Research (Hana, Ivo, Jae, Kai); the
  seed summary and `example_seed` marker record the zone counts. Every seeded row carries
  `demo: true` plus
  a note saying it is demo data, board posts start with `Example:`, and the project title becomes
  `Example workspace`. The seed is idempotent (a second call writes nothing). It runs from the
  Docker entrypoint on an empty `/data` and from `scripts/serve_ui.py` only on a fresh dev store
  (freshly initialized: one project, no agents or other non-board rows); an existing store with
  real agents is refused unless `--force` / `force=True` is passed, and the API and plain
  `hivemind serve` never seed. `HIVEMIND_EXAMPLE=0` turns it off. A new `example_workspace`
  automation refreshes only demo run heartbeats and the demo lease every ~10s (lightweight saves
  with no versions row or embedding/graph jobs; the lease is extended only when under 30 minutes
  remains) so demo presence stays inside the 15s/30s windows, and never touches real rows.
- **Example workspace demo roster loop.** `ExampleWorkspaceAutomation` now also alternates an
  ephemeral demo-agent spawn/despawn every 8 seconds per example-seeded project:
  `step_demo_roster` adds one clearly demo-marked visitor (rotating Nova / Tess / Pip / Wren,
  roles Demo Scout / Demo Courier / Demo Intern / Demo Tester across Build, Coordination, Review
  and Research, with one terminal completed demo run so the Workfloor card reads idle/online),
  holds it for one interval so the 4s Workfloor poll shows the spawn animation, then deletes it
  through the real admin delete path (`200 deleted`, no pending marker) so the despawn animation
  plays. Loop state is derived from live `demo_ephemeral` rows (restart-safe, no double add),
  non-example projects and non-demo rows are never touched, and old ephemeral cycle artifacts are
  pruned to the two newest cycles so long-running demos stay bounded. The automation report adds
  `roster_action`, `roster_agent_id`, `roster_agent_name`, `roster_projects`, `roster_added` and
  `roster_deleted`.
- **Workfloor view.** A new dashboard tab at `/projects/{id}/workfloor` shows the live agent roster
  as rooms of state-sorted cards (working, attention, idle, offline, unknown), built from the
  existing studio projection (`GET /v1/projects/{id}/agent-studio`) with no new API surface. Each
  card reuses the studio's measured state rules (`needsAttention` / `isLive`) and never invents
  data: unknown progress renders as "Progress unknown" with an empty ring, never 0%, and ETA/token
  figures that the projection does not carry are absent. Rooms group agents by their optional `zone` label when set (the example workspace seeds Build, Coordination, Review and Research); a zoneless roster falls back to Coordination for the nexus holder and Studio for the rest. A state-count
  strip and an attention callout filter or open agents; clicking a card or chip opens the real
  agent tab. The view is **Neon only** (8-bit pixel studio at night with self-hosted Press Start
  2P / VT323 pixel fonts, glowing room signs, speech bubbles and pixel sprites); the earlier
  Studio theme, its toggle and its stored preference were removed. Registered in
  `PROJECT_VIEWS` and the SPA routes so reloads boot into it.
- **Workfloor state history.** Derived agent states stay derived: `hivemind/workfloor_state.py`
  records only transitions (state, reason, run_id, run_status, presence, task_id, progress,
  observed_at) into a new `agent_state_history` table (migration 10) when the computed
  `(state, reason)` changes for an agent. Recording runs on a background tick every 15 seconds,
  registered as an automation and ticked by the API worker, and can be triggered with the
  admin-only `POST /v1/projects/{id}/workfloor-state:tick` route. The
  `GET /v1/projects/{id}/workfloor-state-history` route returns rows newest first, bounded by
  `limit` and `since_seconds` and limited to agents the caller can see. Each Workfloor card now
  shows an `in state since <age>` line from the newest row.
- **Stale-run reaping and admin cleanup.** A run whose heartbeat is older than 900 seconds is
  cancelled by the background tick: status `cancelled`, `control_revision` bumped, `stale_reaped`
  metadata added and an audit row `reap_stale_run` written; its active nexus leases are expired and
  history rows older than 30 days pruned. New admin-only, revision-checked routes
  `DELETE /v1/runs/{id}` and `DELETE /v1/agents/{id}` remove residue: the agent route refuses with
  `409 agent_has_active_runs` while a run is live and revokes the agent's tokens.
- **Workfloor messaging.** New capability `hivemind/workfloor_chat.py` backed by a new
  `workfloor_message` resource kind: `GET /v1/projects/{id}/workfloor-messages` returns a bounded
  feed (oldest to newest, `limit`/`after` cursor) merging Workfloor chat rows with real durable
  `message` resources (`agent_message`), `POST /v1/projects/{id}/workfloor-messages` lets an
  operator send a single-line message to an agent, and `POST /v1/agents/{id}/workfloor-messages`
  lets an agent post a quick one-sentence bubble (`to` omitted) or an agent-to-agent message.
  Text is normalized to one line, 1..280 chars. The example workspace seeds 12 demo
  `workfloor_message` rows and its automation appends a scripted demo line every ~12s (both
  `demo: true`). In the Workfloor UI: right-click (or Shift+F10) a station opens a context menu
  with **Send message**, **Open agent** and **Copy id**; Send message opens a honey composer
  bubble beside the station; an agent-to-agent message flies a courier packet between stations,
  flashes the receiver and lands as an incoming `FROM <NAME>` bubble; agent quick lines render as
  `CHAT` bubbles; and a scrollable comms history bar sits in flow under the floor window
  (newest last, auto-follow, `LATEST` / `NEW MESSAGE` jump pill, `CLEAR` just outside the
  bottom-right corner, tooltip below).
- **Workfloor floor broadcasts, @mentions, and attachments.** `POST /v1/projects/{id}/workfloor-messages`
  now accepts `to` omitted/null as a floor broadcast (`kind: "operator"`, `to: null`), optional
  `mentions` (up to 10 deduplicated agent ids in the same project; unknown/foreign/deleted -> 404),
  and optional `attachments` (up to 10 image/file/media `Segment` references with optional `alt`).
  Text may be empty when attachments are present, but a message with neither text nor attachments
  is `422 invalid_request`; text-only messages keep the 1..280 single-line rules. Attachments must
  be the caller's unattached uploads in the project (`POST /v1/chat-images`, `/v1/chat-files`,
  `/v1/chat-media`) and are claimed onto the new `workfloor_message` parent inside the command
  transaction via `Service.claim_images`; already-attached, foreign, other-project, or wrong-kind
  ids fail with `422` (`image_unavailable`/`file_unavailable`/`media_unavailable`). Feed items keep
  the original eight keys for plain rows and add `mentions`/`attachments` only when non-empty; real
  `message` rows can surface attachment/mention segments too. The agent quick-say route stays
  text-only.
- **Workfloor operator packet flight and README GIFs.** Sending from the bottom dock composer or
  the right-click station composer to an agent now flies an operator packet from the composer's
  SEND button to the target station (`OPERATOR_FLIGHT_MS = 600`) before the `YOU -> <NAME>` bubble
  and comms dock line land; reduced-motion lands immediately and a rapid second send flushes the
  previous pending landing so no message is lost. The README Workfloor section embeds four
  real-capture GIFs with centered captions: message send from the dock composer (mention chip,
  image attachment and the camera tracking the `YOU -> <NAME>` packet), an agent-to-agent
  `NEXUS -> BRAM` message with its courier packet tracked by the camera, and the example
  workspace demo visitor being added (whole window zooming into its spawn animation) and being
  deleted (whole window zooming into its despawn animation). All four GIFs were refreshed for
  the redesigned Neon Workfloor (1024x640, 20-25 fps, loop 0, under 8 MB each); README media
  and captions use GitHub-compatible centered `<p align="center">` blocks.
- **Agents sidebar removed.** The left `#agent-roster` aside (and its mobile drawer, backdrop and
  Agents button) is gone; the workspace spans the shell. `AgentDetailsDrawer` stays on disk but
  is unmounted (the evidence API is unchanged). Agents are reached from the Workfloor, agent
  tabs and the command palette.
- **Standalone Workfloor page.** `GET /workfloor/{project_id}` (served from a new Vite
  `workfloor.html` entry) renders only the Neon Workfloor with no shell header, tabs or sidebar
  for wall-display/kiosk use; it bootstraps the same session (trust-local, injected dev
  credential, or a link back to `/`), refreshes every 4s, and links back into the shell when an
  agent is opened. The dev auto-login injector covers every dashboard document path
  (`/`, `/projects/...` deep links and `/workfloor/...`) so reloading or reopening a project
  view still signs in, and the dashboard build step watches the new HTML entry. The dashboard
  header has a **Workfloor** button that
  opens this full view in the same tab, and the full view's HUD top bar carries an **Overview**
  link back to the project overview (`/projects/{id}/board`), so the two are a toggle.
- **Workfloor station nameplate: two-word role + status/progress/elapsed block.** Each station's
  `.plate` block now has row 1 = status square + agent name + two-word role label (derived from
  the leading role clause of the agent description, capped at two words; falls back to
  Coordinator for the nexus holder and Agent otherwise), and row 2 inside the same block = a
  progress bar with the self-reported percentage for working agents, an indeterminate striped
  bar + `PROGRESS UNKNOWN` when no report exists (never 0%), `COMPLETE` for a finished task, or
  `IDLE` / `ATTENTION` / `OFFLINE` / `UNKNOWN`, plus `ON TASK <age>` computed from the earliest
  state-history row for the current `task_id` (omitted when unknown). Old `.meta` /
  `in state since` lines are folded into the aria-label. Role labels wrap instead of truncating.
- **Workfloor spawn/despawn sprite animations.** New agent stations play one of six spawn
  animations (transporter beam, CRT power-on on the sprite only, print head build, hex pad boot,
  data rain resolve, pixel swarm); removed agents leave a ghost station playing one of six
  despawn animations (CRT power-off, pixel dissolve, teleporter beam-out, VHS glitch collapse,
  log-off courier packet, hex portal vacuum) before unmounting. Modules live in
  `dashboard/src/workfloor-anims/`; the Workfloor diffs snapshots (baseline on first load),
  picks animations through a stable FNV-1a hash per agent, keeps the room alive while despawn
  ghosts play, cleans up after each animation's `durationMs`, and skips FX under reduced motion.
- **Admin DELETE AGENT from the Workfloor, delivered to the harness.** The station context menu
  now shows **DELETE AGENT** for admin roles only, with honey-red danger styling and an explicit
  in-menu confirmation step (`CONFIRM DELETE <NAME>` + `CANCEL`, safe focus on `CANCEL`, Escape
  closes, `role=menuitem`). Confirming reads the current agent revision, calls
  `DELETE /v1/agents/{id}`, shows `AGENT DELETED` or `DELETE SENT TO HARNESS` as a non-blocking
  status, and refreshes the studio roster so the existing despawn animation plays; 403/409/network
  errors keep the station and leave the confirmation open with the error text for retry or cancel.
  Backend: deleting an idle agent is unchanged (`200`, immediate tombstone plus principal removal,
  token revocation and lease release). When the agent has non-terminal runs, the route answers
  `202` with `pending: true`, `run_ids` and `control_ids` instead of `409`, records an
  `agent_deletion` pending marker, and queues one admin-issued `cancel` control (`admin_delete:
  true`, no coordinator lease) per active run. `service.live_control` admits such a control only
  for an admin issuer before expiry so the agent's harness can read it from
  `GET /v1/agents/{id}/controls` and ack/result it while its credential is still valid. The
  deletion finalizes when the cancel result is applied (after the command commits), on the next
  workfloor automation tick (`deletions_finalized`), or on a repeat DELETE: agent, principals and
  sessions removed, tokens revoked, leases released, pending controls superseded. A failed or
  unsettled cancel never deletes; repeated DELETE with the current revision reuses the queued
  control and a stale revision stays `412`.

### Changed

- **Local trust is ON by default in `hivemind serve` and the Docker image.** A trusted local peer
  (loopback, or the Docker bridge gateway as a single address) can open an admin dashboard session
  without pasting the owner token out of the box. This only changes how the dashboard credential is
  presented: same session row, owner principal, CSRF check and expiry, and `/v1` stays bearer-only
  for agents and scripts. `--no-trust-local` or `HIVEMIND_TRUST_LOCAL=0` (also `false`/`no`/`off`)
  turns it off; `--trust-local` and `HIVEMIND_TRUST_LOCAL=1`/`true` remain accepted for backwards
  compatibility. Precedence: explicit CLI flag beats the environment variable, which beats the
  default (on); an unrecognized non-empty env value fails closed (off) with a warning. Startup logs
  a clear warning when trust-local is on while bound to a non-loopback address (including the
  container's internal `0.0.0.0` bind; the published port remains the boundary, so keep it pinned
  to 127.0.0.1 or opt out on untrusted networks). The Dockerfile sets `HIVEMIND_TRUST_LOCAL=1`,
  `docker-compose.yml` keeps its default-1 wiring, and `scripts/serve_ui.py` now passes
  `trust_local=True` directly (no owner credential embedded in the page; `--no-auto-login` sets
  `trust_local=False`).

## [0.1.3] - 2026-12-14

The orchestrator role, local-trust dashboard sessions, and the container healthcheck fix. These
landed after `0.1.2` was recorded but before anything was published, so `VERSION` moves here.

### Added

- **Local trust: no login screen for your own dashboard.** `serve --trust-local` (or
  `HIVEMIND_TRUST_LOCAL=1`) lets a peer you have declared your own open a dashboard session without
  pasting the owner token -- the friction of finding `owner.json` and typing 43 characters to look at
  your own board. It is not a second authorization path: the session is the same row, for the same
  owner principal, with the same CSRF check and expiry, and `/v1` stays bearer-only so agents are
  unaffected. The trusted set is loopback plus, in a container, the docker bridge gateway as a
  single address -- `docker-proxy` forwards from the host, so the peer is 172.17.0.1 and never
  127.0.0.1, while another container on that bridge has its own address and is not trusted. Off by
  default in the image and CLI at the time; on in `docker-compose.yml`, whose port is pinned to
  loopback (now ON by default in `hivemind serve` and the image; see 0.1.4). The
  server logs each session it opens this way.
- **`--role nexus`**, a first-class orchestrator credential. Being an orchestrator already existed as
  a grant plus a lease (`issue-token --coordinator` then `nexus:acquire`), and `agent_studio` already
  reported `effective_role: "nexus"` for the lease holder, but reaching it required knowing the
  incantation. `issue-token --role nexus --agent <id>` now mints it in one command, **restricted from
  birth**: the credential may not lease or control anything until a `nexus-grant` names its targets
  and actions. The stored role stays `agent` with the coordinator bit set, so every existing
  authorization check keeps its meaning. `--role nexus --capture-authority` is refused: a credential
  that both orchestrates and writes findings can author the evidence it acts on.

### Fixed

- **The embeddings image was permanently `unhealthy`.** One `HEALTHCHECK` was hard-coded to
  `http://127.0.0.1:8765/healthz`, but `embed` mode serves on 8767 and `mcp-http` on 8766 with no
  health route at all -- so `docker inspect` showed `unhealthy` (streak 24 in the live test) while the
  container answered requests perfectly. Harmless until something waits on health, at which point
  `depends_on: condition: service_healthy` hangs forever. The entrypoint now records the mode's
  endpoint in `/tmp/hivemind-health-port` and `docker/healthcheck.sh` follows it. The check **fails
  closed**: a missing or unreadable spec exits 1 instead of reporting healthy, and `none` (stdio
  `mcp`, one-shot `init`) is an explicit statement that only liveness can be verified. `start-period`
  is 120s so the first model load is not mistaken for a sick container, and `docker-compose.yml` no
  longer carries a second, drifting copy of the port logic.
- **Orchestrators could be unbounded while the docs said they were not.** `NexusDelegation` only
  enforces grants for agents listed in `nexus_restrictions`, and that row was written only when a
  grant was first created -- so an orchestrator in a project that never had one could control any
  agent. `issue-token --role nexus` now writes the row, making the new role scoped by default; the
  legacy `--coordinator` flag keeps its historical behaviour and the docs say so.
- **The baked weights no longer depend on application code.** The model is fetched in the `deps`
  stage, before `COPY hivemind/`, so editing the package no longer invalidates 1.49GB of layers. The
  id and revision are repeated there as ARGs because that stage cannot import the package, and
  `tests/test_dockerfile_model_pin.py` fails if they drift from `hivemind/indexes.py`.

## [0.1.2] - 2026-12-14

### Added

- **One container image for the API, the dashboard and MCP**, with a second tag that carries the
  embedding model. Multi-stage build: node builds `dashboard/dist`, uv installs the locked deps
  (plus the `mcp` extra), the runtime is `python:3.12-slim-bookworm` as uid 10001 with `git`
  (the repository and worker surfaces shell out to it) and `/data` as the volume. Four entrypoint
  modes: `serve` (uvicorn on `0.0.0.0:8765`, dashboard enabled, initializes an empty volume),
  `embed` (the embedding service), `mcp` (stdio) and `mcp-http` (streamable HTTP on `:8766/mcp`).
- **An embedding service for `google/embeddinggemma-2`.** `hivemind/embedding_service.py` exposes
  `/healthz`, `/documents` and `/query`; it holds no authority (no token, no store) and validates
  every vector through the same `vector_blob` contract the store enforces. `hivemind/embedding_client.py`
  is the same two-method encoder contract over HTTP, with **no fallback**: an unreachable service
  raises instead of storing a zero vector that would look like a successful write. The
  `-embeddings` image bakes the pinned model (Apache-2.0, 744M parameters, revision
  `914f7f89`) into `/opt/hf` at build time, so a container never downloads at start.
- **`hivemind serve --host`** (default stays loopback), **`hivemind embed-serve`**, and
  **`HIVEMIND_DASHBOARD_DIST`** so the dashboard directory is explicit rather than inferred from
  where the package happens to be installed.
- **`hivemind.mcp_http`**, the streamable HTTP transport for MCP clients that cannot spawn a
  process. It authenticates nothing by itself and defaults to loopback.
- **Container CI**: `.github/workflows/container.yml` builds both variants on every push and PR and
  smoke-tests the API, the dashboard shell, an MCP handshake, and -- for the embeddings variant --
  a real 768-float normalised vector from the baked model. Releases get
  `hivemind-x.y.z[-embeddings]-image.tar.gz` (split into `part.*` above 1.9GB) plus checksums from
  `.github/workflows/release-image.yml`, so the image can be downloaded without a registry login.
- **`docs/containers.md`** and a README section for running the image.

### Fixed

- **The `-embeddings` image installed the CUDA stack.** `uv pip install -r <export>` installs every
  listed line, and the lock's linux resolution of `torch==2.14.1` carries `nvidia-*` and `triton` as
  hard requirements -- so the export step *replaced* the CPU torch wheel installed a layer earlier
  and pulled several gigabytes that cannot run without a GPU. The export is now filtered (and the
  filter is asserted, so it fails the build instead of shipping) and the runtime asserts
  `torch.version.cuda is None` before downloading weights. Verified inside the image:
  `torch 2.14.1+cpu`, `cuda None`, zero nvidia/triton packages.
- **The cgroup drain test patched the process clock.** `linux.time` *is* the `time` module, so
  stubbing `monotonic` on it applied process-wide and any other thread's timer call drained the
  test's two-value iterator -- one failure in 1921 during a full-suite run, passing in isolation.
  The stub is installed on the module reference, with a guard test that hammers the clock from a
  thread.

## [0.1.1] - 2026-12-14

A dashboard release. The backend gains a live studio, attachments, goals, handoffs, budgets and
metrics; the front end goes from one board to a full cockpit, and gets a visual language.

### Added

**Agent studio** -- a live view of an agent's screen, with a screenshot strip, live strip, status
bar, file browser and a shared `useStudio` hook. Backed by `hivemind/agent_studio.py`.

**Chat attachments** -- images, files and arbitrary media on a post, each with its own create
contract, schema and download surface (`hivemind/chat_images.py`, `chat_media.py`,
`ChatFileCreate`/`ChatImageCreate`/`ChatMediaCreate` schemas). Client-side: `ChatImage`,
`ChatFileAttach`, `ChatMediaAttach`, `ComposerAttach` with drop-to-attach on one composer row.

**Goals and handoffs** -- a goal board with a detail column, a handoff inbox, and creation from the
dashboard (`hivemind/goal_board.py`, `GoalBoardView`, `GoalBoard`, `HandoffInbox`, `QuickCreate`).

**Task and run surfaces** -- a run cockpit with measured capture health, run artifacts exposed with
the checksum that exact evidence pins, artifact contracts with declare/revise/revoke and
dependency gates, blocked-task resolution requests filed from the workspace, and a per-task budget
panel.

**Metrics and operations** -- `hivemind/metrics.py` plus an operations dashboard: indexing queue,
delivery queue, telemetry counters, node-wide metrics labelled as process-global, and every
unmeasured value rendered as `Unknown` rather than `0`.

**Repository tab** -- read-only git surface per project (`GitSurface`), 409 "no repository yet"
handled as a state, not an error.

**Serving** -- `hivemind/serving.py` and `scripts/serve_ui.py`: one command builds the dashboard
when the bundle is stale and serves it, signs the dev dashboard in with the owner credential it
serves, and prints the URL that actually answers. `hivemind/__main__.py` for `python -m hivemind`.

**Live state** -- `hivemind/live_state.py` streams board and conversation updates over SSE, with
bounded reads and explicit truncation.

**Docs** -- `docs/dashboard-feature-plan.md` (the feature plan and history), `docs/chat-images.md`,
`docs/dashboard-live-studio.md`.

### Changed

**The dashboard has a visual language.** Deep ink with a blue-violet cast, periwinkle accent
`#8ea6ff`, pastel semantics, chunky rounded shapes, hairline edges and lifted cards, in the spirit
of Clay Labs' published design. Controls are pills, cards are tiles, inputs are filled, empty
states carry an 18px dot grid, and the primary action is a gradient with a glow. Tab strips wrap
instead of scrolling sideways. The honeycomb header stays.

**The mark is a honeycomb cell, not a letter in a hexagon.** Honey gradient face, a darker inner
wall for the comb edge, a bold H cut from it, and two neighbour cells as light outlines
(`dashboard/src/BrandMark.tsx`, shared with the login card). The wordmark is
white-to-warm-cream with tight tracking, and "Memory & coordination" moved under it: beside the
title it competed for the eye and spent 200px the header needed for controls.

**The Goals tab is a page.** A gutter and a measure, one panel per surface, header counts, dashed
empty states with a second explanatory line, and the detail as a second sticky grid track that
collapses to one column below 1080px.

**The composer is one row** with one `+` and drop-to-attach, instead of a growing stack.

**The Operations tab prints Delivery queue once**: the state summary stays, the full inspector is
unmounted but kept with its harness (requeue therefore has no UI entry point right now).

**Tabs wrap** instead of scrolling, so no view is hidden behind a scrollbar.

### Fixed

- **Ctrl+C now returns with a dashboard open.** Uvicorn drains open connections before the lifespan
  shutdown and a browser `EventSource` never closes, so shutdown hung past 12s; the exit handler
  releases the streams and the server stops in 0.17s, with a 3s graceful timeout as a backstop.
- **The Repository tab no longer 404s the whole panel.** `repository` was missing from
  `PROJECT_VIEWS`, so the tab was treated as an agent id and fetched a non-existent agent's
  conversation. The view list is now the single source for both URL shape and agent-id checks, and
  a route test parses the TypeScript list so a view cannot ship without a route.
- **A rebuild no longer kills open tabs.** The shell is served `no-store` with immutable hashed
  assets, and a page that lost its chunk heals with one reload.
- **Shell-level failures are announced once**, at shell level, instead of per panel.
- **An already-exited child is no longer reported as a containment breach.**
- **The capture line stopped claiming to be the cockpit's live status.**
- **A constant `Sparkline` drew a flat accent line** under stat tiles, reading as decoration or as
  a trend; a series with no variance is a 1px hairline baseline now.
- **The under-800px header overlapped the tab strip.** Four children were placed in the grid and the
  rest auto-flowed into implicit rows; it is a wrapping flex row now, with no overlap at 760px, and
  icon-only buttons keep their icons instead of rendering as empty pills.
- **The shallow-clone fixture works with Git for Windows.**
- **Blocked-task explanations are installed disabled by default**, as documented, and their
  recommendation tests opt into the capability explicitly.
- **The published schema was regenerated**; it was missing the goal-board route.
- **The day-separator wiring the pagination spec exposed was parked**, with the reason recorded.
- **The browser fixture left a store behind on every run.** Each Playwright start created
  `.hivemind-test/browser_<id>` and nothing removed the previous one, so roughly thirty runs had
  accumulated **199MB** of dead databases. The fixture prunes to the newest two before it starts.
- **`.gitignore` names the test artifacts explicitly** -- `test-results/`, `playwright-report/`,
  `blob-report/`, `.hivemind-test/`, `.pytest_cache/`, `.ruff_cache/`, coverage output, logs and OS
  cruft -- instead of relying on two rules that only happened to cover Playwright's defaults.

### Tests

- Backend: agent studio, chat images, chat media, goals, metrics, delivery requeue, run artifacts,
  run capture, serve UI, serving shutdown, shell cache, budget surface disabled, blocked tasks,
  function improvements, contract and evidence coverage.
- Dashboard: soft-surface language, agent studio (isolated and live), app notice, auto-login, chat
  files/images/media, chunk reload, composer layout, day separators, delivery inspector, git
  surface, goal board geometry, handoff inbox, quick create, repository view, run capture, task
  budget, workspace navigation (a route per project view), UI improvements.
- Three app-level Playwright specs are red on fixture contamination, not on product behaviour:
  `delivery.spec.ts` twice ("1 unread" vs "2 unread") and `milestone.spec.ts` (conversation absent
  from the list).

## [0.1.0] - 2026-10-20

First tagged baseline: the reference memory-and-coordination plane -- SQLite store, permissioned
posts and conversations, agent memory with version proposals, MCP server, CLI, and the dashboard
shell. `VERSION` became the single release-version source.
