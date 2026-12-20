# Milestone boundaries

The [autonomous integrations](autonomous-agents.md) are locally implemented and
offline contract-tested. Bounded paid-live Factory and OMP tests now cover file tools,
independent Git review, and durable messaging, with OMP interruption/reopen/checkpoint
consumption. Factory interruption passed, but SDK 0.5.0 resume workspace discovery
failed closed before another prompt; Factory restart recovery remains unvalidated.
See [live evidence and metering limits](validation.md).
Strict Linux vendor filesystem/direct-network isolation requires bubblewrap,
fresh real namespace proof and an explicit origin-allowlisted model/Hivemind
gateway. Windows and missing/failed prerequisites still fail closed.
Automatic process-token/UID and protected-directory attestation is wired into
explicit service configuration and native Git boundaries. The approved Windows
test accounts and ACL-separated root were provisioned and independently verified;
this is not a migrated production service or a Windows vendor sandbox.
Ubuntu WSL namespace/gateway enforcement was verified with synthetic local HTTP
traffic, denied direct networking and hidden host files. Live sandboxed Factory/OMP
provider sessions and proxy compatibility remain unvalidated; filesystem-only mode
still shares networking and is not strict isolation. See [OS isolation](os-isolation.md).
Concurrent worker messaging uses a separate canonical auxiliary run while the
primary remains assigned. Opted-in post-reply recovery uses exact durable evidence,
never an uncertain model retry. Unknown turns or insufficient evidence still
require operator reconciliation. Git bundles alone do not restore
canonical state or private effect/runtime journals.

Local [Git collaboration](git-collaboration.md) now uses the standard installed
Git CLI with protected `main`, exact source/base/candidate hashes, checks/reviews,
and fenced Nexus publication. Agent clones and receive hooks are not hostile
same-user OS isolation. Keep bare storage service-owned; authentication/HTTPS are
required before any future cross-machine Git transport is enabled. Git is not bundled.

Latest non-UI integration boundaries are documented in
[agent integration operations](agent-integrations.md). Vendor SDK/RPC wiring is
locally contract-tested and paid-live tested only to the bounded scope above.
Windows child-process cleanup is
not a filesystem/network sandbox; required unavailable OS isolation fails closed.
Trusted in-process callbacks remain cooperative. Operator effect adjudication is
not proof of external success. Authorized extraction does not implicitly install,
download, or invoke a generative model. Authorization enhancements remain deferred.

Implemented as a local single-administrative-domain reference, not the full MVP release.

Chat images are bounded (512 KiB, sniffed format, dimension caps) and carry no
metadata route: a caption travels on the message segment, so an image read is
always bytes-or-404 and never discloses an image the caller may not see. There is
no thumbnail generation, no re-encoding, no EXIF scrubbing, and no image
transcoding; a client that needs any of those must do it before upload.

The dashboard's live studio, task/run, coordination, context, operations, and privacy/audit
workspaces are bounded views of the existing canonical APIs, not new guarantees
of execution, completion, or recovery. Privacy exports contain metadata only.
Physical erasure, external-provider deletion, cache purge, and background retention
sweeping are disabled prerequisites. See [project workspaces](dashboard-search.md#project-workspaces).

- **Authorization:** project-level participants plus agent-private memories/notifications,
  owner/agent identity binding, human observer separation, and project-wide coordinator grants.
  Project-bound administrators can review impact, rotate tokens once, and revoke
  credentials without deleting principal-owned work. Revocation protects the last
  usable administrator. OIDC, enterprise policies, and remote TLS deployment remain
  future work. Freshness counters
  are project-wide, not private visibility-partition counters; stronger metadata isolation
  is also a release gate.
- **Storage:** canonical domain records, append-only ordinary events, revisions, command
  idempotency, index jobs, and canonical relationship facts. There is not yet a complete
  event-only shadow-reducer rebuild/conformance profile or broad crash-kill fault matrix.
  Narrow ingestion crash/rollback/replay harnesses have been validated.
- **Messages:** bounded at-least-once delivery, fenced receipts, exponential retry delays,
  dead-letter/manual recovery, structured history, and per-principal explicit unread markers.
  Delivery leases can be renewed with run/receipt fences. There is no exactly-once
  side-effect guarantee, jitter, push-based recipient
  execution, or unlimited inbox pagination. Counts/inboxes consider at most 1,000 recent
  messages. Conversations support full-history literal search and 100-item stable pages;
  dashboard rendering is bounded to 20 pages per source. See [delivery semantics](message-delivery.md)
  and [dashboard paging](dashboard-search.md).
- **Search:** real pinned EmbeddingGemma 2, tokenized 1,024/128 chunks, sqlite-vec scalar cosine
  distances over pre-authorized bounded candidates, FTS5, and reciprocal-rank fusion.
  At most 1,000 recent candidates per kind are considered. This is not ANN/HNSW.
  Index lag and unavailable model fallback are explicit. Large-dataset latency and
  relevance benchmarks have not been established.
- **Graph:** LadybugDB projection with current SQL endpoint/edge authorization, idempotent
  retries, bounded traversal, and canonical fallback when LadybugDB cannot open.
  The graph schema is generic Entity/Link rather than separate tables for every node kind.
- **Context:** explicit/semantic union/intersection, current state, claims, permitted verified
  memory, lexical/vector retrieval, and bounded graph expansion. Token estimates use a
  conservative UTF-8 byte upper bound in legacy `context:query`, whose budget excludes
  envelope metadata. `context:assemble` instead ranks full-history bounded canonical scans,
  uses a local tokenizer or labeled byte fallback, and budgets the complete canonical JSON
  envelope. A local tokenizer need not match the caller's LLM. Index waits return a bounded
  `index_not_ready` immediately rather than waiting for the requested timeout.
- **Memory:** immutable content versions, same-scope replacement proposals, human contradiction
  review/quarantine/resolution, UTC validity/expiry, pinned evidence, and a dashboard review
  workflow. Current authorization/source checks apply to history and cached replies.
  Review/history lists are bounded; selected-source deterministic extractive proposals
  and agent review outcome notifications are implemented, including a private
  `memory_dispute_review` notice to the reporting agent when a dispute is reviewed and
  the dispute owner principal is an agent. These agent notifications stay in the agent
  inbox API/SDK; there is no operator notification inbox UI for them. Optional injected-model jobs,
  advisory duplicate/contradiction suggestions, the opt-in read-only memory steward
  (default-off token-overlap duplicate clusters over verified memories, with a Duplicates
  perspective in Memory review for admin and human operators only; the tab is hidden for
  observers, who get 403 from the endpoint), and configured
  repository-drift retrieval filtering are implemented, all disabled by default. Human
  review reminders, authoritative semantic contradiction detection, retention erasure,
  and automatic fact invalidation remain future work.
  Verification is available to local human/observer roles, not agents.
  See [memory lifecycle](memory-lifecycle.md), [memory steward](memory-steward.md).
  See [agent automation scope](agent-memory-automation.md).
- **Control:** existing-owner-first exact/parent-child conflict denial, canonical claims,
  single Nexus lease with fencing, typed target capabilities, replacement reservations,
  pause/resume/cancel/assign/steer result validation, and cooperative file permits.
  There is no automatic safe-pause policy for already-running uninstrumented legacy work,
  nor semantic conflict auto-resolution. Unsupported tools fail closed.
- **Agent tasks:** opt-in injected execution loop, maintenance, dependency/capability
  scheduling, bounded retries, checkpoints and restart journal. Independent verification
  requires allowlisted trusted checks and a separate reviewer; completion/dependencies
  remain self-reported. Opt-in post-task reflection proposes agent-private memories from
  decided verifications and the reviewer policy adds exclusion, recusal, opt-in
  multi-reviewer quorum (1..3 with per-reviewer votes, default single reviewer) and
  per-tick caps. Arbitrary runtime effects/application state are
  not transactionally preserved. Unknown effects block automatic restart. Runtime
  controls are cooperative.
  See [integrated agent capabilities](agent-capabilities.md).
- **Trigger rules:** opt-in and default off (no background tick without configured
  `project_ids` and operator). A scan observes the latest revision of each source row
  past a per-rule cursor, so intermediate revisions between ticks can be skipped; scans
  are bounded (100 source rows per rule, 64 rules, firing budget per tick reported as
  truncated). Actions are limited to creating a queued task or an agent notification,
  never models or shell, and a firing row is an audit record, not proof of an external
  effect.
- **Dashboard placement:** Automation (trigger rules, supervisor, playbooks, reflection
  tabs) is admin/human only in the Agents group; Reviews (verification queue, quorum
  votes, recusal, stats, auto-review preview/tick) is admin/human/observer with the role
  limits described under Review policy below; Timers v2 extends the Timers view; Duplicates extends Memory review;
  intake triage actions are inline on shared board posts, standup briefs and taskboard
  cards. The new pages are harness-tested with policies at their default off and make
  no model calls or shell commands; no operator inbox UI exists for agent dispute or
  review notifications. See [dashboard automation](dashboard-automation.md).
- **Floor supervisor:** opt-in and default off. Ticks only dispatch tasks that are
  already queued with an explicit `scheduling.assigned_agent_id` to an existing live run
  through `dispatch_exact`; it never starts runs, unassigned backlog stays pull-only,
  canonical gates can still refuse, and a refused dispatch is not retried inside the
  same tick. Conversation escalation needs an admin operator and standup reminders are
  a separate opt-in flag.
- **Playbooks:** opt-in and default off. Suggestions are deterministic token-overlap
  ranking (no semantic retrieval or model), playbooks stay drafts until an operator
  approves them (no auto-approval), and verification proposals are wired automatically
  when both reflection and playbooks are installed with `PlaybookPolicy(enabled=True)`
  and the reflection `playbooks` toggle is true; an explicit Python `playbook_propose`
  hook wins and JSON configuration cannot carry callables. Playbook text is untrusted
  task text. Apply lives only in the Automation Playbooks panel (no quick-apply from
  task cards), and that edit form cannot clear `summary` or `suggested_runtime` because
  blank optional fields are omitted from the PATCH; replace the text or keep it.
- **Reflection:** opt-in and default off, admin operator only on the tick. Deterministic
  with no model calls; writes at most one proposed agent-private memory per verification
  revision plus an optional draft playbook when a callable hook is wired, never verifies
  a task or memory and never approves a playbook. Each tick scans up to 200 verifications
  and caps created records; review follows the ordinary memory review lifecycle. The
  dashboard Automation Reflection tab is admin/human with a view-only note for humans
  and an admin-only tick button; records are also readable by project members through
  the API.
- **Intake triage:** opt-in and default off, admin or human operator only. Drafts are
  extractive text from board posts, standup updates or taskboard tasks with no intent
  model or model call, and write nothing; task creation is explicit, revision-pinned
  and bounded. Nothing is auto-created from chat or standups. Dashboard triage actions
  are inline on shared board posts, standup briefs and taskboard card detail for
  admin/human operators only; the drawer has no scope picker and sends `scope_ids: []`.
- **Memory steward:** opt-in and default off, read-only, admin or human operator only.
  Groups visible verified memories by lowercase token Jaccard overlap over at most 500
  memories per call; advisory clusters only, never merges, disputes, verifies, rejects
  or invalidates memory, and truncation is implicit in the bounds rather than reported.
  The Memory review Duplicates perspective is hidden for observers (403 from the API)
  and offers 0.3/0.5/0.7/1.0 thresholds with a 0.5 default.
- **Timers v2:** cron is a closed 5-field subset (ASCII digits only, no names, seconds,
  `L`, `W` or `#`; day-of-month and day-of-week combine with AND rather than Vixie OR).
  Non-UTC timezones need stdlib `zoneinfo` data and on Windows the optional `tzdata`
  package, otherwise they fail closed. Webhooks are loopback plain HTTP by default;
  remote HTTPS is opt-in through the private `timers.webhook` policy (at most 16
  allowlisted base prefixes, exact scheme/host/port and path-segment matching, no
  credentials/query/fragment, plain ASCII DNS hostnames, plain ASCII remote paths
  without percent-escapes, backslashes or `.`/`..` segments, omitted port equal to
  443 and explicit port 1..65535, public-DNS gate on every resolved address rejecting
  multicast and special-purpose ranges as well as private/loopback/link-local, optional
  HMAC-SHA256 signature, no redirect following or environment proxies). The DNS gate
  still leaves a residual DNS-rebinding window between check and connect. Delivery is
  at most once attempted with a durable attempted marker, not guaranteed success and
  with no retries or backoff. A stored `webhook_url` cannot be cleared through `PATCH`
  (explicit `null` answers 422 `invalid_request`, an empty string answers 422
  `invalid_webhook_url`), and the dashboard refuses to empty a stored URL and asks for
  a replacement. The signing secret is read once at install, so rotating it requires
  restarting the service or reinstalling the integration configuration. The dashboard
  Timers view edits cron, timezone, skip-if-busy, webhook URL, shows webhook_result
  badges and a read-only fire digest.
  Skip-if-busy reads at most 1000 recent tasks; the digest reads at
  most the newest 200 fires and 50 tasks per fire and omits `execution_status` unless a
  checkpoint carries one.
- **Review policy:** `excluded_reviewer_agent_ids` (at most 128 unique ids), per-
  verification recusal through `:recuse` (at most 16 recused agents, admin or assigned
  reviewer, optional `reviewer_agent_id`, withdraws that reviewer's own votes), a
  per-tick per-reviewer decision cap (default 2, max 16) and read-only `reviewer-stats`
  over up to 1,000 recent verifications. Opt-in multi-reviewer quorum
  (`verification_review.quorum` 1..3, default 1) snapshots `required_reviews` and records
  per-reviewer `review_votes`: `verified` needs `quorum` distinct reviewer votes while
  `rejected` and `needs_corrections` stay single-vote terminal decisions. Review
  automation assigns all required reviewers and reports `waiting_review_quorum` when the
  eligible pool is short; reputation scoring remains unimplemented. The dashboard
  Reviews destination is admin/human/observer: observers are read-only with no stats,
  human operators can assign, preview, tick and read stats but recusal and decisions
  require an administrator or the assigned reviewer's own credentials (the UI shows a
  note and hides those controls for humans), and action 403s stay inline without
  revoking the session.
- **Capture:** opt-in runtime hooks and SDK spool, not a continuous filesystem watcher,
  full tool proxy, or private-transcript collector. No hidden reasoning is captured.
  Hook daemons run explicitly. Explicit lifecycle reconciliation and bounded hash-only
  file drift scans are available. Confirmed termination needs authoritative observations
  and existing capture/operator grants; stale presence alone cannot end a run. Real vendor
  lifecycle adapters and forced process isolation remain unimplemented.
- **Browser:** same-origin HttpOnly session cookies, CSRF-protected writes, text-safe rich
  segments, snapshots plus SSE invalidations, deep links, keyboard mentions, tabs, role styles,
  and responsive layout. Focused thread replies, agent evidence drawers, richer rosters,
  caret-anchored mentions, and measured timeline virtualization are implemented.
  Snapshot-bound SSE reconnects request canonical resnapshots, not retained notification
  replay; terminal access revocation clears protected views and requires explicit recovery.
  Human posts and thread replies have memory-only pending/failed rows and explicit
  idempotent retries. Typed unresolved mentions require plain-text confirmation;
  queued feedback comes from author-scoped notification receipts, not presence.
  Agent-tab mention prefill is optional, default-off, and retains the shared audience.
  Board unread markers are per-principal and revision-aware, separate from delivery
  acknowledgments. Count scans are bounded (2,000 candidates by default) and report
  incomplete totals explicitly; loaded page markers remain exact.
  Timeline search and stable keyset pagination are implemented; large-history scan latency
  is not benchmarked. See [dashboard views and paging](dashboard-search.md).
- **Interoperability:** Python client/capture/controlled adapter, a TypeScript HTTP client,
  stdio MCP tools, Droid hook bridge, and Oh my Pi extension. Local-only, contract-tested
  surfaces also include A2A and Agent Client Protocol protocol runtimes, OpenTelemetry
  trace export, vendor-hosted session control surfaces (vendor runtimes and runtime
  lifecycle reconciliation), and memory product provider adapters. These stay explicitly
  opted in and fail closed: no live cross-machine transport, no live provider or host
  validation, and no OS sandbox claim. See [protocol runtimes](protocol-runtimes.md),
  [telemetry](telemetry.md), and [memory provider integration](memory-provider-integration.md).
- **Decisions:** optional local decision models are admin-only, with thirteen strategies,
  a `GET`/`PUT /decision-settings` revision contract and an `effective` block reporting
  the clamped mode and limits. Only `agent_routing` reaches automatic (with explicit
  trusted policy approval); the other strategies power advisory or preview-only workflow
  integrations (queue priority preview, task/card hints, duplicate and conflict
  suggestions, operator relations, goal decomposition advice plus approved plan-provider
  proposal/apply, MemoryReview label and retention suggestions, review triage preview,
  inline context-assembly reranking and Workfloor recipient intent). None of those
  surfaces edits records without an explicit operator command through the existing
  authorized API. Inline context reranking is advisory and not persisted as evaluation
  rows. Phase 6 real pilot evidence (operator-reviewed data, calibration, approved
  promotion thresholds, recorded model comparison) is pending; `scripts/evaluate_decisions.py`
  runs a synthetic proxy dataset only, so automatic mode remains unvalidated and requires
  explicit trusted policy approval.
  Scheduled preselection is best-effort and bounded by the policy timeout, concurrent
  provider calls are capped at two per process, and a timed-out provider thread may still
  finish in the background. Decision events are paged at 200 per poll and background work
  scans the 64 most recently updated background-enabled workspace settings rows per pass.
  The TAMEV calibration exponents are fixed synthetic constants. Embedded Laya loads
  its weights lazily (about 12 s cold on CPU here) and serializes predictions per
  model; its confidence uses the Jev-compatible field when available. Confidence
  thresholds should be validated against the deployed stack and checkpoint.
  Administrators are
  global to this single-owner design and can read every project's decision history;
  decision rows are admin-only. See [local decision models](decisions.md) for the full
  list of limitations and safety boundaries.
- **Operations:** explicit canonical backups, index replay, source hiding and dependent memory
  invalidation. Automated retention compaction, dependency-wide deletion verification,
  encrypted spools, crypto-erasure, backup tombstone reconciliation, and multi-OS testing
  remain release gates.

Deleted resources stop appearing in authorized reads/search/context immediately. Background
jobs remove current vectors/graph exposure. SQLite free pages/WAL, old backups, adapter spools,
and old dependent memory versions may retain bytes until an appropriate retention/erasure
workflow runs. Do not claim complete physical erasure or restore stale backups into use.

The initial protocol proposal has not been ratified. Generated schemas describe implemented
command shapes; semantic checks, UTF-8 limits, authorization, and source validity are also
enforced server-side. Some command bodies use reduced milestone fields rather than every
optional field in the plan. Discovery advertises only available feature surfaces.
