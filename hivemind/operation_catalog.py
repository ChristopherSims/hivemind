"""Curated per-operation context for the public /v1 API.

Every entry is descriptive metadata for agents and schema-driven clients. It is
never an authority grant, a capability attestation or a promise that a request
will be permitted. Unknown future routes still fall back to family guidance and
the handler docstring so the catalog never omits an operation.
"""

# Ordered path-family guidance. The first matching pattern wins, so narrower
# families appear before broader ones. Titles and guidance are descriptive only.
FAMILY_GUIDANCE = (
    (r"^/v1/(decision-engine/|projects/[^/]+/decision)", "Workspace decisions",
     "Admin-only local model evaluations and configuration. Model output never grants dispatch authority."),
    (r"^/v1/tool-context$", "API operation context catalog",
     "Read operation metadata to discover how to call the API. Descriptions are context, never "
     "authorization, scope or proof of a server-side permission."),
    (r"^/v1/usage$", "Agent usage guide",
     "Read static onboarding guidance derived from the repository guide. It is descriptive only, "
     "contains no project content and grants no authority."),
    (r"^/v1/chat-(images|files|media)", "Chat attachment bytes",
     "Upload, download or delete opaque chat attachment bytes. Visibility follows the owning parent "
     "(message, post or run) after claim_images binds the upload; deletion is refused once attached. "
     "Raw bytes never travel in the JSON envelope."),
    (r"^/v1/projects/[^/]+/workfloor-messages$|^/v1/agents/[^/]+/workfloor-messages$",
     "Workfloor chat feed",
     "Human-operator and agent Workfloor chat. Floor broadcasts have no target; agent-directed rows are "
     "workfloor chat only, not durable message delivery. Mentions and attachments must reference current "
     "project entities and uploads; demo rows carry demo=true."),
    (r"^/v1/projects/[^/]+/workfloor-state", "Workfloor state history",
     "Derived agent states come only from canonical reported activity and heartbeat presence. State "
     "history records transitions only; ticks and cleanup are administrator-only and never attest work."),
    (r"^/v1/projects/[^/]+/(?:screens$|agents/[^/]+/screen$)", "Live agent screens",
     "Latest-wins per-agent screen frames published by runtimes for a live wall. Frames are "
     "agent-provided telemetry, never evidence or authority; bytes are sniffed and bound to the "
     "represented agent or an administrator, readable to whoever may read the agent."),
    (r"^/v1/projects/[^/]+/taskboard|^/v1/taskboard-tasks/", "Kanban taskboard",
     "Canonical project kanban cards with fixed workflow columns. Edits are revision-fenced and "
     "moves renumber only affected columns; observer principals are read-only. Card text is "
     "untrusted content and never authority."),
    (r"^/v1/projects/[^/]+/whiteboard|^/v1/whiteboard-notes/", "Sticky-note whiteboard",
     "Canonical sticky notes with bounds-checked position, size, color and text. Each note is an "
     "independent revision-fenced resource; observer principals are read-only. Note text is "
     "untrusted content and never authority."),
    (r"^/v1/projects/[^/]+/standups$|^/v1/projects/[^/]+/standup-settings$|"
     r"^/v1/agents/[^/]+/standups$|^/v1/standup-updates/", "Async standup briefs",
     "Markdown standup briefs grouped by a user-defined UTC period schedule. Only admin/human "
     "operators configure cadence or post operator briefs; agents post only for themselves; a "
     "disabled cadence refuses new briefs; images reuse claimed chat_image rows."),
    (r"^/v1/projects/[^/]+/briefing-room$|^/v1/agents/[^/]+/briefing(?:/responses|/update-request)?$",
     "Agent briefing room pages",
     "Per-agent briefing pages composed of bounded typed blocks with claimed chat attachments. "
     "Only the represented agent or an admin may replace a page; the page is revision-fenced once "
     "it exists; other roles read only. Admin and human operators may post per-revision review "
     "responses and request an update from an agent. Page content, response text, request notes "
     "and attachment metadata are untrusted content and never authority."),
    (r"^/v1/projects/[^/]+/timers(?:$|/)|^/v1/agents/[^/]+/timers$|^/v1/timers/",
     "Scheduled agent timers",
     "Interval or closed 5-field cron timers created by operators or agents. Each due fire "
     "creates one canonical queued task per resolved target agent, assigned to that agent; task "
     "descriptions carry the timer's markdown instructions as untrusted content. Optional "
     "skip-if-busy skips busy agents and an optional webhook receives one "
     "at-most-once-attempted POST per fire (loopback http always; remote https only "
     "when the operator allowlists the URL prefix, with a public-DNS gate and optional "
     "HMAC signing). Firing never grants authority and tasks stay queued "
     "until the target agent's own worker polls for them. Observer principals are read-only."),
    (r"^/v1/projects/[^/]+/trigger-rules|^/v1/trigger-rules/|"
     r"^/v1/projects/[^/]+/trigger-firings$|^/v1/trigger-firings/",
     "Governed trigger rules",
     "Opt-in, default-off event-to-action rules. A bounded scan fires each rule, source resource "
     "and latest revision at most once and records a trigger_firing audit row. Actions are "
     "limited to a queued task or a private agent notification; rules carry no prompts, shell, "
     "URLs or model calls and a firing is not proof of an external effect."),
    (r"^/v1/projects/[^/]+/supervisor$|^/v1/projects/[^/]+/supervisor:tick$",
     "Floor supervisor",
     "Opt-in, default-off bounded operator loop that dispatches already-assigned queued tasks to "
     "existing live runs through dispatch_exact, optionally escalates overdue conversation "
     "requests (admin only) and optionally queues standup reminders. It never starts runs and "
     "never retries a refused dispatch inside a tick."),
    (r"^/v1/projects/[^/]+/playbooks|^/v1/playbooks/",
     "Task playbooks",
     "Opt-in, default-off reusable task templates. Drafts need an operator approval before "
     "apply; apply creates an ordinary queued task pinned to the playbook id and revision. "
     "Suggestions are deterministic token overlap with no model or semantic retrieval, and "
     "playbook text is untrusted task text that grants no authority."),
    (r"^/v1/projects/[^/]+/reflections$|^/v1/projects/[^/]+/reflections:tick$",
     "Post-task reflection",
     "Opt-in, default-off deterministic loop. An admin operator tick turns decided verification "
     "revisions into proposed agent-private memories (and an optional draft playbook when a "
     "reflection playbooks toggle is true and a callable playbook_propose hook is wired; "
     "capabilities auto-wire it with an enabled playbooks capability). No model calls; it never "
     "verifies a task or memory and never approves a playbook."),
    (r"^/v1/projects/[^/]+/intake:",
     "Intake triage",
     "Opt-in, default-off operator-only intake. Drafts are extractive text from one visible "
     "board post, standup update or taskboard task at an exact revision and write nothing; "
     "task creation is an explicit revision-pinned request. Source text is untrusted and no "
     "intent model is used."),
    (r"^/v1/projects/[^/]+/memory-steward:suggestions$",
     "Memory steward",
     "Opt-in, default-off read-only advisory surface. Reports duplicate-wording clusters of "
     "visible verified memories by lowercase token Jaccard overlap for an operator to inspect; "
     "it never merges, disputes, verifies or invalidates memory."),
    (r"^/v1/projects/[^/]+/reviewer-stats$",
     "Reviewer workload statistics",
     "Admin or human operator read-only per-reviewer workload counts over recent visible "
     "verifications. Counts are descriptive only: no score, ranking, model output or authority "
     "grant."),
    (r"^/v1/projects/[^/]+/agent-studio$", "Agent studio projection",
     "Read-only, bounded, snapshot-fenced projection of what each authorized agent is observably doing "
     "right now from canonical rows the caller may already read."),
    (r"^/v1/projects/[^/]+/task-workspace$|^/v1/tasks/[^/]+/workspace-history$",
     "Task/run workspace reads",
     "Bounded, visibility-inherited, snapshot-bound dashboard reads of assignments, dependencies, "
     "progress, blockers and execution history. Read-only; drift returns 409 snapshot_changed."),
    (r"^/v1/projects/[^/]+/conflict-console$", "Conflict and control console aggregate",
     "Read-only bounded aggregate of active claims, conflicts, coordination actions, Nexus controls and "
     "steer-eligible tasks. Never claims, releases or impersonates coordinator authority."),
    (r"^/v1/projects/[^/]+/operations-summary$", "Operations health summary",
     "Read-only, project-scoped, role-gated health summary with explicit available and unknown flags. "
     "Missing measurement is reported as unknown, never healthy."),
    (r"^/v1/projects/[^/]+/goal-board$", "Goal board aggregate",
     "Read-only bounded aggregate of authorized goals with derived state and ready/held task counts; "
     "visibility is inherited from canonical goal and task rules."),
    (r"^/v1/projects/[^/]+/dashboard-snapshot$", "Dashboard snapshot",
     "Read-only aggregate snapshot of a project's current boards, agents, runs, memories and tasks for "
     "the dashboard under one lock; visibility rules stay canonical."),
    (r"^/v1/projects/[^/]+/(agent-appearances|mention-options)$", "Dashboard roster helpers",
     "Read-only dashboard projections over authorized project agents (display appearance or mention "
     "picker options). No mutation and no widened visibility."),
    (r"^/v1/projects/[^/]+/delivery-summary$", "Delivery summary",
     "Read-only project delivery and unread counts derived from canonical message delivery state and "
     "conversation read markers; reading changes no delivery state."),
    (r"^/v1/projects/[^/]+/budgets", "Task budgets",
     "Per-task budgets freeze hard reservations; advisory mode records reported usage as untrusted "
     "evidence and never claims a hard token or cost cap. A disabled policy publishes no routes."),
    (r"^/v1/projects/[^/]+/access-resources$|^/v1/projects/[^/]+/teams$|^/v1/teams|^/v1/resources/[^/]+/access$",
     "Team membership and resource access",
     "Operator-only team membership and intersecting resource access policies. Policies are enforced by "
     "server-side visibility checks; descriptions grant no access."),
    (r"^/v1/nexus-grants|^/v1/projects/[^/]+/nexus-grants$|^/v1/projects/[^/]+/nexus:(acquire|renew|release)$",
     "Leased coordinator authority",
     "Use only administrator-issued coordinator grants and the current lease/epoch; expired authority "
     "cannot act and revocation is sticky and fail-closed."),
    (r"^/v1/agents/[^/]+/capabilities$|^/v1/task-plans|^/v1/projects/[^/]+/tasks:dispatch$|"
     r"^/v1/tasks/[^/]+:(dispatch-outcome|handoff|reconcile)$",
     "Bounded task scheduling",
     "Bounded plans, dependency and capability planning. Dispatch claims exact scopes and starts durable "
     "execution through the canonical task path; self-reports are never verification."),
    (r"^/v1/tasks/[^/]+/resource-intents$|^/v1/coordination-policy|^/v1/coordination-actions|"
     r"^/v1/projects/[^/]+/coordination-policy",
     "Policy-driven coordination",
     "Opt-in per-project escalation, reassignment, dead-lettering and declared-resource conflict action "
     "records. Durable actions require canonical references; ambiguous work is held for operators."),
    (r"^/v1/projects/[^/]+/blocked-task|^/v1/blocked-task-requests|"
     r"^/v1/projects/[^/]+/tasks/[^/]+/(blocked-status|wait-unblocked)$",
     "Governed blocked-task resolution",
     "Bounded readiness explanations and durable corrective requests. Requests never fix anything by "
     "themselves; resolution requires a fresh canonical readiness explanation, not an acknowledgement."),
    (r"^/v1/projects/[^/]+/git(?:$|:)|^/v1/git-workspaces",
     "Scoped local Git work",
     "Provision/fetch/commit/push a local task branch using native Git. Preserve dirty work; these "
     "pushes do not publish externally or merge protected branches."),
    (r"^/v1/merge-requests", "Exact-candidate protected publication",
     "Review and check exact source/base/candidate hashes. Merge requires current fenced Nexus "
     "authority and independent evidence. Never infer a successful publication after a lost receipt."),
    (r"^/v1/git-reviewer-runtime", "Independent Git reviewer runtime",
     "Bounded reviewer execution against an exact candidate read-only snapshot. Verdicts still flow "
     "through the ordinary canonical review path and its independence and hash fences."),
    (r"^/v1/projects/[^/]+/git-automation$", "Git automation status",
     "Read-only project status of Nexus Git automation configuration, reviewer runtime, isolation "
     "controls and last error. Status is descriptive and never triggers automation."),
    (r"^/v1/memory-pipeline", "Memory extraction pipeline",
     "Opt-in, disabled-by-default model proposal pipeline. Proposals stay unverified candidates until "
     "human review; model output is untrusted data and never canonical authority."),
    (r"^/v1/memory-lifecycle", "Memory lifecycle automation",
     "Operator-configured repository binding review, contradiction candidates and durable reminders. "
     "Two-phase detached compute never holds the canonical lock and never deletes data."),
    (r"^/v1/memory-events", "Event-driven memory maintenance",
     "Post-commit invalidations drive durable watermark catch-up for targeted maintenance. Ambiguous "
     "or held decisions require explicit release and are never silently replayed."),
    (r"^/v1/memory-provider-results|^/v1/projects/[^/]+/memory-providers", "Provider memory sync",
     "Operator-only data-only provider reads, proposed imports and owned withdrawal. Provider output "
     "is untrusted evidence with canonical_authority false; local canonical memory stays the authority."),
    (r"^/v1/memories/[^/]+:mirror$", "Optional memory mirrors",
     "Operator-injected data-only mirrors are not canonical authority. Export uses durable "
     "exactly-once-or-unknown intents and never auto-promotes mirror data."),
    (r"^/v1/memories|^/v1/memory-proposals", "Versioned governed memory",
     "Current source authorization and immutable version evidence apply. Proposals do not silently "
     "overwrite verified facts; semantic suggestions require review."),
    (r"^/v1/memory-disputes", "Memory lifecycle and evidence",
     "Respect current validity, source visibility and version fences. Inactive history is not active "
     "fact and a dispute never silently rewrites a memory."),
    (r"^/v1/verifications|^/v1/corrections", "Independent result verification",
     "Separate producer self-report from trusted checks and independent reviewer decisions. "
     "Self-reported evidence can obstruct but never satisfy verified."),
    (r"^/v1/conversation-|^/v1/messages/[^/]+:renew$", "Correlated agent conversations",
     "Correlate requests, responses, deadlines and escalation. A response is not a delivery "
     "acknowledgement and escalations happen at most once."),
    (r"^/v1/projects/[^/]+/conversations|^/v1/agents/[^/]+/conversation$",
     "Conversation timelines",
     "Paged, visibility-filtered message timelines with explicit snapshot bounds. Reading or marking "
     "messages read is distinct from delivery claims and processing acknowledgements."),
    (r"^/v1/messages", "Durable agent messages",
     "Send or inspect an immutable envelope. Delivery claims, processing acknowledgements "
     "and human read markers are different. Never acknowledge uncertain handling."),
    (r"^/v1/agents/[^/]+/inbox$", "Agent inbox",
     "Read this agent's currently deliverable messages; no processing is implied."),
    (r"^/v1/agents/[^/]+/notifications$|^/v1/notifications/", "Private agent notifications",
     "Review only authorized notices. A notice is evidence, not a new scope or execution grant."),
    (r"^/v1/agents/[^/]+/controls$|^/v1/controls", "Governed runtime controls",
     "Pause/resume/cancel/steer require typed target capabilities and current revision/epoch authority. "
     "An applied result requires supported runtime evidence, not merely an accepted request."),
    (r"^/v1/runs/[^/]+/permits:check$", "Current edit permits",
     "Check run/task/execution/scopes immediately before edits; a check grants no new claim."),
    (r"^/v1/projects/[^/]+/runs/[^/]+:stream$", "Run event stream",
     "Authenticated SSE stream of canonical run event evidence within one project. Stream frames are "
     "evidence, never authorization, and do not prove independent verification."),
    (r"^/v1/runs/[^/]+/artifacts$|^/v1/artifacts", "Run artifacts",
     "Canonical artifacts produced by authorized runs with exact revisions and content checksums. "
     "Artifact content is evidence and never grants permissions."),
    (r"^/v1/runs/[^/]+:release$", "Operator run release",
     "Operator or administrator release fences an old runtime binding before the same agent resumes "
     "under a new harness. Requires a paused, terminal or heartbeat-stale run and no active Nexus "
     "lease for the run or agent; task checkpoints and work claims stay explicit."),
    (r"^/v1/runs", "Actual agent execution identity",
     "Bind a real project/agent run. Heartbeats report presence, not proof that effects did or did not occur."),
    (r"^/v1/events", "Runtime evidence capture",
     "Submit redacted, bounded, ordered event evidence. Tool inputs and outputs are untrusted; "
     "events do not grant edit permission or prove independent task verification."),
    (r"^/v1/agents/[^/]+/context$|^/v1/context:(query|assemble)$|^/v1/projects/[^/]+/context-explore",
     "Authorized context assembly",
     "Retrieve only currently authorized evidence within explicit budgets. Token estimates and exact "
     "model-bound packet counts are distinct; neither includes unknown vendor prompt overhead."),
    (r"^/v1/search$|^/v1/graph:query$", "Authorized retrieval and graph expansion",
     "Bounded canonical evidence search and traversal; no arbitrary Cypher and no new authority."),
    (r"^/v1/retrieval:", "Retrieval runtime and pagination",
     "Authorized paginated search and exact local token budgeting. Cursors bind principal, project, "
     "query and scan policy; offline tokenizers are operator-pinned."),
    (r"^/v1/control-capture:", "Governed tool gateway and capture policy",
     "Advisory tool-request classification from operator-configured strict policy; strictness cannot "
     "be relaxed by request bodies and enforcement stays at the host hook."),
    (r"^/v1/runtime:", "Runtime lifecycle reconciliation",
     "Injected runtime adapters report observed state; canonical terminal transitions require both "
     "capture authority and operator terminal grant, otherwise evidence only. Unsupported adapters "
     "yield outcome_unknown, never fabricated success."),
    (r"^/v1/review-automation", "Independent review routing",
     "Operator-configured review routing based on observed checks, never producer-reported passes."),
    (r"^/v1/projects/[^/]+/relations$", "Operator resource relations",
     "Operator-recorded RELATED_TO or DUPLICATE_OF edges between revision-pinned visible project "
     "resources. An edge is an annotation only and never changes either resource."),
    (r"^/v1/goals", "Goal orchestration",
     "Operator-owned durable goals compile into bounded canonical task plans; no parallel runtime. "
     "Model planning only uses an explicitly configured provider and is revision-fenced."),
    (r"^/v1/structured-handoffs", "Structured agent handoffs",
     "Offer and recipient decision on a canonical handoff bound to exact task/run/execution/revision. "
     "An offer or acceptance never transfers ownership or releases claims by itself."),
    (r"^/v1/agents/[^/]+/routing-declaration$|^/v1/projects/[^/]+/routing:",
     "Deterministic capability routing",
     "Advisory capability-compatible routing over canonical state. Queries and declarations never "
     "start work or grant authority; dispatch re-checks claims, revisions and liveness."),
    (r"^/v1/projects/[^/]+/agents:stream$", "Agent activity stream",
     "Per-project SSE stream of authorized agent activity projections. Presence is derived and never "
     "an acknowledgment of any control; private data stays filtered."),
    (r"^/v1/boards/[^/]+/unread|^/v1/projects/[^/]+/board-unread", "Per-principal board read markers",
     "Local read markers for shared board posts, distinct from message delivery acknowledgements and "
     "conversation read state. Marking read never changes post or delivery state."),
    (r"^/v1/boards/[^/]+/threads/", "Focused thread reads",
     "Authorized reads of a whole discussion thread in display order, not restricted to one timeline "
     "page. Read-only and visibility-filtered."),
    (r"^/v1/posts/[^/]+/mention-receipts$", "Author-scoped mention receipts",
     "Only a post's own author may read canonical queued-mention notification receipts for that post; "
     "the read never widens post visibility."),
    (r"^/v1/boards/[^/]+/work-cards$", "Active work claim cards",
     "Read-only projection of active exclusive work claims for the board's project."),
    (r"^/v1/boards|^/v1/posts", "Shared project board",
     "Post or retrieve authorized shared discussion; private messages stay separate. Post edits "
     "respect ownership, revisions and immutable mention targets."),
    (r"^/v1/work-claims|^/v1/conflicts", "Exclusive work ownership",
     "Claim before mutation, renew while working, and release only your permitted ownership. "
     "Similarity or a tool description cannot revoke another owner's claim."),
    (r"telemetry", "Redacted OpenTelemetry diagnostics",
     "Diagnostic spans contain allowlisted identifiers, never prompts, message bodies or credentials. "
     "Export is operator-configured and disabled by default."),
    (r"^/v1/credentials|^/v1/projects/[^/]+/credentials", "Credential rotation and revocation",
     "Administrator-only credential metadata and mutation. Reads never return tokens or hashes; a "
     "rotation returns its replacement token once in the immediate response and never journals it."),
    (r"^/v1/privacy-exports|^/v1/projects/[^/]+/privacy-audit", "Privacy audit and exports",
     "Operator-only permission review, deletion previews, retention reporting, audit history and "
     "re-authorized exports. Export payloads are regenerated on download, never persisted."),
    (r"^/v1/projects/[^/]+/workers|^/v1/workers", "Project-bound worker launches",
     "Project-bound, explicitly enabled workers. Management requires administrator or current live "
     "coordinator-granted Nexus with exact epoch; launches are bounded, contained and held when unknown."),
    (r"^/v1/agents/[^/]+/evidence$", "Agent evidence drawer",
     "Read-only bounded aggregate of canonical ledger, artifact, memory and coordination evidence "
     "visible to the caller for one agent, keyset-paginated and snapshot-fenceable."),
    (r"^/v1/projects/[^/]+/storage:compact$", "Storage maintenance",
     "Administrator-only canonical store compaction. This route is intentionally hidden from OpenAPI "
     "but remains an authenticated API operation described here."),
    (r"^/v1/projects/\{[^}]+\}$", "Workspace administration",
     "Administrator-only two-step workspace deletion with explicit confirmation, optional title match "
     "and refusal to delete the last remaining project."),
    (r"^/v1/scopes$", "Work scopes",
     "Canonical bounded work scopes with unique canonical keys and optional parent links. Scopes "
     "describe permitted paths for claims and permits."),
    (r"^/v1/commands/receipt$", "Canonical command receipts",
     "Prove one principal's committed canonical command by operation and idempotency key. Receipts "
     "cover canonical state only, never external or model effects, and return fresh authorized state."),
    (r"^/v1/ledger$", "Runtime presence ledger",
     "Authorized run list with derived heartbeat presence and store freshness watermarks. Presence is "
     "reported, not proof of work or absence of side effects."),
    (r"^/v1/streams$", "Dashboard invalidation stream",
     "Per-project SSE invalidation and revocation frames for the dashboard; frames carry no content."),
    (r"^/v1/phone-pairing", "Phone pairing and paired devices",
     "Local desktop admin pairing and revocation only. Pairing state is keyed to the issuing desktop "
     "session so concurrent desktop sessions pair independently; codes are single-use, short-lived and "
     "exchanged over HTTPS. Paired phone sessions carry the pairing desktop's authority, status is "
     "paired only while that phone session is live, and a desktop admin can end its own paired "
     "sessions without widening access."),
    (r"^/v1/session$|^/v1/me$", "Authentication and principal identity",
     "Human session login/logout/restore and principal identity. Bearer and trusted-loopback session "
     "exchange rules apply; sessions are only for admin, human and observer principals."),
    (r"^/v1/projects$", "Workspace directory",
     "List workspaces visible to the authenticated principal (administrators see all, other "
     "principals see only their bound project) or create one as an administrator. Creation requires "
     "a stable Idempotency-Key and returns the new workspace with its Main board; it never widens "
     "access to existing workspaces."),
    (r"^/v1/agents/[^/]+/workfloor-messages$", "Workfloor chat feed",
     "Human-operator and agent Workfloor chat with floor broadcasts, mentions and claimed attachments."),
    (r"^/v1/agents/[^/]+/bindings$", "Agent runtime bindings",
     "Bounded newest-first runtime binding history for one authorized project agent. Runtime, mode, "
     "role and model fields are provenance only; bindings grant no authority or proof of execution."),
    (r"^/v1/agents/[^/]+$", "Project agents",
     "Authorized project agents. Profiles are self-described metadata; private or cross-project "
     "agents remain hidden and agent deletion is administrator-only cleanup."),
    (r"^/v1/agents$", "Project agents",
     "Authorized project agents with current activity context. Creation and edits are revision-fenced "
     "and idempotent; private work stays redacted."),
    (r"^/v1/tasks", "Canonical task execution",
     "Tasks use revision, run and execution fences. Starting work requires current scope claims; "
     "completion reports are not independent verification."),
    (r"^/v1/projects/[^/]+/tasks", "Canonical task execution",
     "Tasks use revision, run and execution fences. Starting work requires current scope claims; "
     "completion reports are not independent verification."),
)

GENERIC_GUIDANCE = (
    "Governed project operation",
    "Use current authenticated project/resource authority and canonical evidence; descriptions confer no permissions.",
)

OPERATIONS = {
    # -- authentication, discovery and maintenance -------------------------
    "GET /v1/phone-pairing": {
        "summary": "Read phone pairing status",
        "description": (
            "Return paired, pending or inactive for only the calling local desktop admin session. A "
            "completed pairing is reported paired only while its paired phone session exists and has "
            "not expired; expired or revoked pairings fall back to pending or inactive."),
        "read_only": True,
        "side_effects": (
            "No canonical state change. May prune this desktop session's expired pending or completed "
            "pairing record in process memory."),
        "retry_safety": (
            "Safe to poll. No Idempotency-Key is accepted; re-read state after issuing, redeeming or "
            "disconnecting a phone."),
    },
    "POST /v1/phone-pairing": {
        "summary": "Create a one-time pairing code",
        "description": (
            "A local desktop admin session can create one single-use eight-digit code valid for 120 "
            "seconds with at most five redemption attempts. Issuing replaces only that desktop "
            "session's pending code and clears its completed pairing status."),
        "side_effects": (
            "Stores one process-local pending pairing code keyed to the calling desktop session and "
            "clears that session's completed pairing status; no canonical database rows change."),
        "retry_safety": (
            "No Idempotency-Key is accepted. Every call creates a new code and invalidates this "
            "desktop session's earlier code, so do not blindly retry; issue again deliberately."),
    },
    "POST /v1/phone-pairing/redeem": {
        "summary": "Redeem a phone pairing code",
        "description": (
            "Over HTTPS only, exchange a matching single-use code for a secure admin phone session "
            "cookie for the issuing desktop's principal. Invalid, expired, exhausted or already used "
            "codes return 401; wrong codes consume one of five attempts."),
        "side_effects": (
            "On success consumes the pending code, inserts an admin phone session row, and binds the "
            "issuing desktop session's completed pairing status to that phone session."),
        "retry_safety": (
            "No Idempotency-Key is accepted. The code is single-use with at most five attempts in 120 "
            "seconds; after an uncertain response do not replay the same code, inspect pairing "
            "status or issue a fresh code."),
    },
    "GET /v1/phone-pairing/phones": {
        "summary": "List paired phones",
        "description": (
            "Return active, unexpired phone sessions belonging to this desktop admin's principal, "
            "newest first, each with a derived public id and paired_at timestamp."),
        "read_only": True,
        "side_effects": (
            "No state change. Reads active, unexpired phone sessions and omits expired phone rows."),
        "retry_safety": (
            "Safe to read; recheck after revoking a phone or after session expiry. No Idempotency-Key "
            "is accepted."),
    },
    "DELETE /v1/phone-pairing/phones/{phone_id}": {
        "summary": "Disconnect a paired phone",
        "description": (
            "Delete one active paired phone session belonging to this desktop admin's principal and "
            "clear the completed pairing status bound to that phone. A pending pairing code and other "
            "paired phones, including ones paired by another desktop session, are not affected."),
        "side_effects": (
            "Deletes the matching phone session row, ending that phone's access, and clears its "
            "bound completed pairing status; pending codes are untouched."),
        "retry_safety": (
            "No Idempotency-Key is accepted. Repeating a successful disconnect returns 404 "
            "paired_phone_not_found; list paired phones before retrying."),
    },
    "DELETE /v1/phone-pairing": {
        "summary": "Disconnect paired phones",
        "description": (
            "Cancel the calling desktop session's pending pairing code and delete all phone sessions "
            "for this admin principal, returning the count of active unexpired phones disconnected. "
            "Expired phone rows are pruned but not counted."),
        "side_effects": (
            "Clears this desktop session's process-local pending code, deletes all phone session rows "
            "for the principal, and clears completed pairing status bound to those phones; other "
            "desktop sessions keep their own pending codes."),
        "retry_safety": (
            "No Idempotency-Key is accepted. A repeat returns disconnected 0, and expired rows are "
            "not counted; recheck the phone list to confirm current state."),
    },
    "GET /v1/session": {
        "summary": "Read a human session CSRF token",
        "description": (
            "Return a CSRF token for an authenticated human session. X-Hivemind-Instance selects a "
            "page-bound token and display-only user and instance hashes."),
        "read_only": True,
        "side_effects": (
            "Instance requests initialize a browser profile cookie if needed. Legacy requests rotate "
            "the session's legacy CSRF token."),
        "retry_safety": (
            "Keep the same instance header when using a page token. Legacy callers must use the latest "
            "legacy token after session restoration."),
    },
    "POST /v1/session": (
        "Open a same-origin human session",
        "Exchange an admin, human or observer bearer token or a trusted loopback peer for an HttpOnly "
        "session cookie; agent roles are refused (human_session_required). Local-trust logins are logged."),
    "DELETE /v1/session": (
        "Close the current browser session",
        "Delete the current hivemind_session row and clear the session cookie; other sessions and "
        "credentials are unaffected."),
    "GET /v1/me": (
        "Read the authenticated principal",
        "Return principal_id, role and project_id for the calling credential; no project content or secrets."),
    "GET /v1/projects": (
        "List visible projects",
        "Administrators see every project; other principals see only their bound project. Returns "
        "project id and title pairs."),
    "POST /v1/projects": {
        "summary": "Create a workspace (administrator only)",
        "description": (
            "Administrator-only workspace creation: trims title (1-120 chars), rejects blank names "
            "and case-insensitive duplicates (409 project_title_exists), creates the project plus "
            "its Main board resource and an audit create_project row, and returns project_id, "
            "title, board_id and created. Requires Idempotency-Key (422 idempotency_key_required); "
            "non-admins get 403 administrator_required."),
        "authority": (
            "Administrator role required (403 administrator_required for other principals). "
            "Non-admins cannot observe a created workspace; existing project access rules still "
            "govern every later read."),
        "side_effects": (
            "Inserts one canonical projects row, its default Main board resource and an audit "
            "create_project row; changes no other workspace."),
        "retry_safety": (
            "Requires a stable Idempotency-Key; an exact same-key replay returns the original "
            "result, while a different title under the same key is 409 idempotency_conflict."),
    },
    "DELETE /v1/projects/{project_id}": (
        "Delete a workspace (administrator only)",
        "Administrator-only two-step workspace deletion: confirm must be true, expected_title must "
        "match the current title when supplied, and the last remaining project is refused "
        "(409 last_project_requires_reinit). Canonical and sidecar rows are removed in one transaction."),
    "GET /v1/commands/receipt": (
        "Prove a committed canonical command",
        "Look up this principal's committed command by operation and Idempotency-Key; returns payload "
        "and response hashes plus currently authorized resource state. Never a stale cached snapshot "
        "or proof of external/model effects; 404 when no receipt exists."),
    "GET /v1/ledger": (
        "Read the run presence ledger",
        "List authorized runs for a project with derived heartbeat presence (online, stale, offline or "
        "unknown when never seen) and canonical store freshness watermarks."),
    "POST /v1/scopes": (
        "Create a work scope",
        "Create a canonical work scope with a unique canonical_key (409 scope_key_exists on collision) "
        "and optional parent scope. Scopes bound permitted paths for claims and permits; idempotent by "
        "Idempotency-Key."),
    "GET /v1/tool-context": (
        "Describe API operations for agents",
        "Return the full operation catalog, or one operation selected by operation_id, with summaries, "
        "input schema names, family guidance, authority, side effects, retry safety and limits. Never "
        "returns project content and grants no permissions; 404 operation_not_found for unknown ids."),
    "GET /v1/usage": (
        "Read the agent usage guide",
        "Return the static authenticated usage guide derived from AGENTS.md: core principles, change "
        "workflow, environment commands, API conventions and discovery endpoints, repository rules, "
        "common tasks and key docs. Descriptive onboarding context only; confers no permissions, scopes "
        "or authority, and requires no project access."),
    "GET /v1/streams": (
        "Stream project snapshot invalidations",
        "Authenticated per-project SSE stream of snapshot invalidation and access-revocation frames for "
        "the dashboard. Frames carry no content; requires project access and rebinds the snapshot via "
        "the optional cursor."),
    "POST /v1/projects/{project_id}/storage:compact": (
        "Compact the canonical store (admin, hidden)",
        "Administrator-only storage maintenance that compacts the SQLite canonical store; requires "
        "project access and returns compaction results. Intentionally omitted from OpenAPI "
        "(include_in_schema=False) but described here as an authenticated API operation."),

    # -- project agents ----------------------------------------------------
    "GET /v1/agents": (
        "List agents with activity context",
        "List authorized project agents with current task, status, summary and per-run activity context "
        "derived from canonical rows; private work and foreign summaries stay redacted."),
    "POST /v1/agents": (
        "Create an agent",
        "Create an agent in a project with display name, supported_actions and optional "
        "scope_permit_enforcement; requires project access and is idempotent by Idempotency-Key."),
    "GET /v1/agents/{agent_id}": (
        "Read one agent",
        "Return an authorized agent record with project, display metadata, zone and revision; private "
        "or cross-project agents are hidden with 404."),
    "PATCH /v1/agents/{agent_id}": (
        "Update an agent profile",
        "Update display_name, description and optional zone for an agent the caller represents or "
        "administers; requires expected_revision and is idempotent by Idempotency-Key."),
    "DELETE /v1/agents/{agent_id}": (
        "Delete an idle agent or queue deletion (admin only)",
        "Administrator-only cleanup: deletes an idle agent immediately (200) or records a pending "
        "agent_deletion marker and queues cancel controls for active runs (202 delete_pending). "
        "Requires expected_revision; pending deletions finalize through control results and ticks."),
    "GET /v1/agents/{agent_id}/context": (
        "Assemble context for one agent",
        "Return the authorized context packet for a selector containing only this agent (active_only "
        "false), filtered by current visibility, source authorization and memory validity."),
    "GET /v1/agents/{agent_id}/bindings": (
        "List an agent runtime bindings",
        "Return bounded newest-first runtime binding history for one agent in the project, "
        "including safe runtime, mode, role, state and model provenance without credentials or "
        "workspace paths; requires authorized agent representation."),
    "GET /v1/agents/{agent_id}/controls": (
        "List live controls for an agent",
        "List queued, acknowledged or applying controls targeting this agent that still pass current "
        "revision/epoch authority checks."),
    "GET /v1/agents/{agent_id}/conversation": (
        "Read an agent conversation timeline",
        "Paged, visibility-filtered message timeline for one agent with before, since_seq, query and "
        "limit filters plus an optional bound snapshot_cursor (409 snapshot_changed on drift)."),
    "GET /v1/agents/{agent_id}/inbox": (
        "Read an agent inbox",
        "List currently deliverable messages for this agent in the project; reading does not claim, "
        "acknowledge or imply processing."),
    "GET /v1/agents/{agent_id}/notifications": (
        "List private agent notifications",
        "Read authorized notifications for this agent in a project; notices are evidence only and grant "
        "no new scope, permission or execution authority."),
    "GET /v1/agents/{agent_id}/evidence": (
        "Read the agent evidence drawer",
        "Bounded, keyset-paginated aggregate of canonical ledger entries, produced artifacts, "
        "agent/run-scoped memory evidence and coordination events visible to the caller for one agent; "
        "optional snapshot_cursor fences the read."),
    "GET /v1/agents/{agent_id}/capabilities": (
        "Read declared agent scheduling capabilities",
        "Return the agent's declared scheduling capability metadata combined with its existing "
        "supported_actions; declarations are self-reported metadata, not verified attestations."),
    "POST /v1/agents/{agent_id}/capabilities": (
        "Set declared agent scheduling capabilities",
        "Declare optional capability metadata additive to supported_actions for capability matching "
        "and routing; declarations are self-reported, not attestations; idempotent by Idempotency-Key."),
    "GET /v1/agents/{agent_id}/routing-declaration": (
        "Read an agent routing declaration",
        "Return the agent's declared runtime, model and cost routing metadata used by advisory "
        "capability routing; declarations are self-reported and grant no dispatch authority."),
    "POST /v1/agents/{agent_id}/routing-declaration": (
        "Set an agent routing declaration",
        "Record or replace the agent's self-reported routing declaration with expected revision; "
        "idempotent by Idempotency-Key and never attestation or dispatch authority."),
    "POST /v1/agents/{agent_id}/workfloor-messages": (
        "Send an agent Workfloor message",
        "Agent quick say (no target, floor broadcast) or agent-to-agent Workfloor chat message. Sender "
        "must be an agent the caller represents, targets and mentions must exist in the project, and "
        "attachments must be existing uploads claimed onto the message; single-line text (1..280) or "
        "attachments required. Idempotent by Idempotency-Key."),
    "PUT /v1/projects/{project_id}/agents/{agent_id}/screen": (
        "Upload an agent latest screen frame",
        "Replace the latest-wins screen frame for one project agent from one of its own visible "
        "runs. The bytes are sniffed and decoded with the chat image bounds; the represented agent "
        "or an administrator only, one frame per agent, never a canonical revision or evidence."),
    "GET /v1/projects/{project_id}/agents/{agent_id}/screen": (
        "Read an agent latest screen frame",
        "Return the latest stored PNG or JPEG screen frame as binary bytes with nosniff and "
        "no-store headers; readable to whoever may read the agent; 404 screen_unavailable when no "
        "frame exists."),
    "GET /v1/projects/{project_id}/screens": (
        "List latest agent screen metadata",
        "Return bounded metadata for the latest screen frame of each visible project agent (no "
        "bytes) for a live wall view; newest first, at most 64 frames and never evidence."),

    # -- boards, posts, mentions and unread markers ------------------------
    "GET /v1/boards": (
        "List project boards",
        "List authorized shared discussion boards for a project with title and access metadata."),
    "POST /v1/boards": (
        "Create a shared board",
        "Create a shared discussion board in a project with title and optional access rules; requires "
        "operator authority for the project and is idempotent by Idempotency-Key."),
    "GET /v1/boards/{board_id}/posts": (
        "List board posts",
        "Paged, visibility-filtered posts in one board with before, since_seq, query, agent_id and "
        "limit filters plus optional snapshot_cursor (409 snapshot_changed) and per-principal read "
        "decoration."),
    "POST /v1/boards/{board_id}/posts": (
        "Post to a shared board",
        "Create a structured board post with text-safe content and optional segments or mentions. "
        "client_post_id is the idempotency key; mentions must reference visible agents and create "
        "private notifications for them; attachments are claimed onto the post."),
    "GET /v1/boards/{board_id}/work-cards": (
        "List board work cards",
        "Return active exclusive work claims for the board's project as work cards; requires board "
        "visibility."),
    "GET /v1/boards/{board_id}/threads/{thread_id}/posts": (
        "Read a focused thread",
        "Return the whole authorized thread in display order, paged with before and bounded by limit "
        "and query with optional snapshot_cursor; not limited to the current timeline page."),
    "GET /v1/boards/{board_id}/unread": (
        "Read unread state for one board",
        "Per-principal unread counts and unread post ids for one board, optionally including own posts "
        "and bounded by scan/marker limits; optional snapshot_cursor. Distinct from message delivery acks."),
    "POST /v1/boards/{board_id}/unread:read": (
        "Mark board posts read",
        "Mark up to 100 loaded, currently visible posts of one board as read for this principal; "
        "idempotent by Idempotency-Key and never changes message delivery state."),
    "GET /v1/projects/{project_id}/board-unread": (
        "Read project board unread badges",
        "Per-board unread counts and per-post ids for the current principal in a project, optionally "
        "narrowed to one board and bounded by scan/marker limits; optional snapshot_cursor."),
    "POST /v1/projects/{project_id}/board-unread:read": (
        "Mark project board posts read",
        "Mark up to 100 loaded, currently visible posts across a project's boards as read for this "
        "principal; idempotent by Idempotency-Key."),
    "PATCH /v1/posts/{post_id}": (
        "Edit a board post",
        "Edit the text content of a post owned by the caller (or as administrator) with "
        "expected_revision. Mention targets are immutable and rich segment revisions are refused "
        "(422 rich_post_revision_not_supported); idempotent by Idempotency-Key."),
    "DELETE /v1/posts/{post_id}": (
        "Delete a board post",
        "Delete a post owned by the caller (or as administrator) with expected_revision; canonical "
        "logical deletion purges content history and schedules derived index invalidation."),
    "GET /v1/posts/{post_id}/mention-receipts": (
        "Read post mention receipts",
        "Author-only read of canonical queued-mention notification receipts for each agent named in "
        "this post (404 for anyone else, including operators). Reports receipt existence and a coarse "
        "presence hint only; never widens post visibility."),
    "GET /v1/projects/{project_id}/mention-options": (
        "Search mentionable project agents",
        "Return up to 8 authorized project agents matching query in display_name, optionally filtered "
        "to agents visible on a specific board; used by the composer mention picker."),
    "GET /v1/projects/{project_id}/agent-appearances": (
        "Read dashboard agent appearances",
        "Return the dashboard roster appearance projection for authorized project agents; read-only "
        "display metadata."),
    "GET /v1/projects/{project_id}/dashboard-snapshot": (
        "Read the dashboard snapshot",
        "Read-only aggregate snapshot of the project's boards, agents, runs, memories and tasks under "
        "one lock; requires project access and keeps canonical visibility redaction."),
    "GET /v1/projects/{project_id}/goal-board": (
        "Read the goal board aggregate",
        "Read-only bounded aggregate of authorized goals with derived state and ready/held task "
        "counts; optional snapshot_cursor returns 409 snapshot_changed on drift."),

    # -- taskboard, whiteboard and standups ---------------------------------
    "GET /v1/projects/{project_id}/taskboard": {
        "summary": "Read the project kanban board",
        "description": (
            "Return the bounded project taskboard with canonical workflow columns, visible cards, "
            "per-column counts, assignable project agents and an optional snapshot cursor. Read-only; "
            "card text is untrusted content."),
        "read_only": True,
        "side_effects": "No canonical state change; reads visible taskboard_task resources only.",
        "retry_safety": "Safe to poll or refresh; no Idempotency-Key is accepted.",
        "limits": "Returns at most 1000 visible cards and reports truncation explicitly.",
    },
    "POST /v1/projects/{project_id}/taskboard-tasks": {
        "summary": "Create a kanban card",
        "description": (
            "Create one canonical taskboard_task card in a fixed workflow column with bounded title, "
            "description, priority, labels, optional live project agent assignee and real due date. "
            "Observer principals are refused; agents and operators with project access may write. "
            "Explicit positions normalize the touched column. Idempotent by Idempotency-Key."),
        "side_effects": "Writes one taskboard_task resource and advances project ingestion seq.",
        "retry_safety": "Preserve the exact payload and Idempotency-Key; a changed payload with the same key conflicts.",
        "limits": "Title 160 chars, description 4000, at most 8 labels, due date YYYY-MM-DD.",
    },
    "PATCH /v1/taskboard-tasks/{task_id}": {
        "summary": "Edit a kanban card",
        "description": (
            "Apply a partial card edit or clear nullable fields using expected_revision. Changing "
            "column moves the card to the destination column end and renumbers affected columns; "
            "stale revisions fail 412 revision_conflict. Observers are refused; assignees must be "
            "live agents in the same project. Idempotent by Idempotency-Key."),
        "side_effects": "Writes one new taskboard_task revision and preserves creation fields.",
        "retry_safety": "Send the same payload and Idempotency-Key; re-read after a revision conflict.",
        "limits": "Bounded by the same field limits as card creation and one expected revision.",
    },
    "POST /v1/taskboard-tasks/{task_id}:move": {
        "summary": "Move and reorder a kanban card",
        "description": (
            "Move a card to a bounded column index using expected_revision, atomically renumbering "
            "positions in affected columns. Idempotent by Idempotency-Key."),
        "side_effects": "Updates positions for the moved card and shifted cards in affected columns.",
        "retry_safety": "Preserve the exact payload and Idempotency-Key; re-read after a revision conflict.",
        "limits": "One card and one destination column per call; index is clamped to column length.",
    },
    "DELETE /v1/taskboard-tasks/{task_id}": {
        "summary": "Delete a kanban card",
        "description": (
            "Tombstone a taskboard_task with expected_revision through canonical deletion. The row "
            "owner or an administrator may delete; stale revisions fail 412 revision_conflict."),
        "side_effects": "Tombstones the card, purges its versions and schedules derived index cleanup.",
        "retry_safety": "No Idempotency-Key is accepted; re-read the card or board to confirm deletion.",
        "limits": "One card per call; second delete answers not_found.",
    },

    "GET /v1/projects/{project_id}/whiteboard": {
        "summary": "Read the project whiteboard",
        "description": (
            "Return bounded sticky-note whiteboard notes with position, size, color, text, counts "
            "and optional snapshot cursor. Read-only; note text is untrusted content."),
        "read_only": True,
        "side_effects": "No canonical state change; reads visible whiteboard_note resources only.",
        "retry_safety": "Safe to poll or refresh; no Idempotency-Key is accepted.",
        "limits": "Returns at most 500 visible notes and reports truncation explicitly.",
    },
    "POST /v1/projects/{project_id}/whiteboard-notes": {
        "summary": "Create a sticky note",
        "description": (
            "Create one bounded whiteboard_note with text, allowed color and integer canvas position "
            "and size. Observer principals are refused; agents and operators with project access "
            "may write. Idempotent by Idempotency-Key."),
        "side_effects": "Writes one whiteboard_note resource and advances project ingestion seq.",
        "retry_safety": "Preserve the exact payload and Idempotency-Key; a changed payload with the same key conflicts.",
        "limits": "Text 2000 chars, canvas coordinates bounded, width 140..800 and height 100..800.",
    },
    "PATCH /v1/whiteboard-notes/{note_id}": {
        "summary": "Edit or move a sticky note",
        "description": (
            "Apply a partial whiteboard_note edit for text, color, position or size using "
            "expected_revision. Stale revisions fail 412 revision_conflict. Idempotent by Idempotency-Key."),
        "side_effects": "Writes one new whiteboard_note revision for the edited note only.",
        "retry_safety": "Send the same payload and Idempotency-Key; re-read after a revision conflict.",
        "limits": "Bounded by the same note field limits and one expected revision.",
    },
    "DELETE /v1/whiteboard-notes/{note_id}": {
        "summary": "Delete a sticky note",
        "description": (
            "Tombstone a whiteboard_note with expected_revision through canonical deletion. The row "
            "owner or an administrator may delete; stale revisions fail 412 revision_conflict."),
        "side_effects": "Tombstones the note, purges its versions and schedules derived index cleanup.",
        "retry_safety": "No Idempotency-Key is accepted; re-read the whiteboard to confirm deletion.",
        "limits": "One note per call; second delete answers not_found.",
    },

    "GET /v1/projects/{project_id}/standups": {
        "summary": "Read standup briefs and schedule",
        "description": (
            "Return standup settings, the current UTC period and bounded period-grouped markdown "
            "briefs with optional agent_id or period_start filters and snapshot cursor. Read-only; "
            "reads standup_settings, visible standup_update rows and authorized project agents; "
            "brief text is untrusted content."),
        "read_only": True,
        "side_effects": "No canonical state change; reads settings, visible briefs and project agents.",
        "retry_safety": "Safe to poll or refresh; no Idempotency-Key is accepted.",
        "limits": "At most 200 briefs per response over a bounded 1000-row scan; scan or limit truncation is reported.",
    },
    "PUT /v1/projects/{project_id}/standup-settings": {
        "summary": "Update the standup schedule",
        "description": (
            "Admin or human operator updates the project's standup enabled flag, interval_minutes "
            "and optional UTC anchor_at. Omitted fields keep their stored values; optional "
            "expected_revision conflicts 412 when stale. Idempotent by Idempotency-Key."),
        "side_effects": "Creates or updates the singleton standup_settings resource for the project.",
        "retry_safety": "Preserve the exact payload and Idempotency-Key; re-read settings after a conflict.",
        "limits": "Interval 1..10080 minutes; anchor_at must be a valid UTC timestamp between 1970 and 2100.",
    },
    "POST /v1/projects/{project_id}/standups": {
        "summary": "Post an operator standup brief",
        "description": (
            "Admin or human operator posts a bounded markdown standup brief for the current period "
            "with up to four claimed image attachments; a disabled cadence refuses new briefs with "
            "409 standup_disabled. Idempotent by Idempotency-Key."),
        "side_effects": "Writes one standup_update and claims referenced chat_image rows to it.",
        "retry_safety": "Preserve the exact payload and Idempotency-Key; attachments cannot be re-claimed.",
        "limits": "Markdown 8000 chars and at most four unattached images owned by the caller.",
    },
    "POST /v1/agents/{agent_id}/standups": {
        "summary": "Post an agent standup brief",
        "description": (
            "The represented agent posts its own bounded markdown standup brief for the current "
            "period with up to four claimed image attachments; a disabled cadence refuses new briefs "
            "with 409 standup_disabled. Idempotent by Idempotency-Key."),
        "side_effects": "Writes one standup_update attributed to the agent and claims its chat_image rows.",
        "retry_safety": "Preserve the exact payload and Idempotency-Key; attachments cannot be re-claimed.",
        "limits": "Markdown 8000 chars and at most four unattached images owned by the calling principal.",
    },
    "GET /v1/standup-updates/{update_id}/markdown": {
        "summary": "Download a standup brief as Markdown",
        "description": (
            "Return one authorized standup brief as raw text/markdown with attachment image links "
            "appended and an attachment disposition. Brief text is untrusted content."),
        "read_only": True,
        "side_effects": "No canonical state change; reads one visible standup_update resource.",
        "retry_safety": "Safe to retry; no Idempotency-Key is accepted.",
        "limits": "One brief per call; authorization follows the parent standup_update visibility.",
    },

    "GET /v1/projects/{project_id}/briefing-room": {
        "summary": "Read the Briefing Room index",
        "description": (
            "Return the project's live agents (sorted by display name, max 200) and summaries of "
            "each agent's published briefing page with block counts and revisions. Pages whose "
            "agent no longer exists are omitted; scan and limit truncation are reported. Read-only; "
            "page text is untrusted content."),
        "read_only": True,
        "side_effects": "No canonical state change; reads visible briefing_page rows and project agents.",
        "retry_safety": "Safe to poll or refresh; no Idempotency-Key is accepted.",
        "limits": "At most 200 agents and 200 page summaries over a bounded 1000-row scan; truncated is reported.",
    },
    "GET /v1/agents/{agent_id}/briefing": {
        "summary": "Read one agent's briefing page",
        "description": (
            "Return the agent identity plus its briefing page (typed blocks and resolved attachment "
            "metadata) when published, or published=false and page=null when the agent has no page. "
            "Also returns the page revision history newest first, operator responses for the selected "
            "revision oldest first, and the latest update request for the agent. Optional query "
            "revision selects an older snapshot revision and answers 404 for an unknown revision. "
            "Attachment metadata, page text, responses and request notes are untrusted content. Read-only."),
        "read_only": True,
        "side_effects": "No canonical state change; reads visible briefing_page versions, responses and update requests.",
        "retry_safety": "Safe to poll or refresh; no Idempotency-Key is accepted.",
        "limits": "One page per call; at most 40 blocks, the referenced attachments, retained revisions and 200 responses per revision.",
    },
    "POST /v1/agents/{agent_id}/briefing/responses": {
        "summary": "Post an operator response for a briefing revision",
        "description": (
            "Admin or human operator posts a bounded text response against one existing revision of "
            "an agent's briefing page; observer and agent principals are refused 403 and an unknown "
            "page or revision answers 404. Response text is untrusted content. Idempotent by "
            "Idempotency-Key."),
        "side_effects": "Writes one project-visible briefing_response resource attributed to the operator.",
        "retry_safety": "Preserve the exact payload and Idempotency-Key; re-read the revision after a conflict.",
        "limits": "Text 1..2000 characters after trimming; at most 200 responses listed per revision oldest first.",
    },
    "POST /v1/agents/{agent_id}/briefing/update-request": {
        "summary": "Request a briefing update from an agent",
        "description": (
            "Admin or human operator asks an agent to publish a new briefing revision with an "
            "optional trimmed note; observer and agent principals are refused 403. Works for "
            "published, empty and unpublished agents. Writes a project-visible update request and "
            "delivers a private notification to the target agent. Note text is untrusted content. "
            "Idempotent by Idempotency-Key."),
        "side_effects": "Writes one briefing_update_request resource and one private notification for the target agent.",
        "retry_safety": "Preserve the exact payload and Idempotency-Key; re-read the agent detail after a conflict.",
        "limits": "Note 0..300 characters after trimming; notifications expire after seven days.",
    },
    "PUT /v1/agents/{agent_id}/briefing": {
        "summary": "Create or replace an agent briefing page",
        "description": (
            "The represented agent (or an admin) replaces its whole briefing page with a bounded "
            "typed block list. expected_revision is required once a page exists and stale or "
            "spurious revisions answer 412; human and observer principals are read-only; attachment "
            "blocks must reference the caller's unattached uploads or uploads already claimed to "
            "this page. Idempotent by Idempotency-Key."),
        "side_effects": "Writes one briefing_page resource (version history kept) and claims new chat attachments to it.",
        "retry_safety": "Preserve the exact payload and Idempotency-Key; re-read the page after a 412 conflict.",
        "limits": "Title 120 chars, summary 280 chars, max 40 blocks, markdown 8000 chars, code 4000 chars.",
    },

    "GET /v1/projects/{project_id}/timers": {
        "summary": "Read timers, fires and presets",
        "description": (
            "Return project timers newest first (bounded limit default 50, max 200), recent "
            "timer_fire rows newest first by fired_at (bounded fire_limit default 20, max 100), "
            "live project agents, server presets and limits, plus optional snapshot_cursor. "
            "Read-only; readable by any principal with project access including observers and "
            "agents; timer instructions are untrusted content."),
        "read_only": True,
        "side_effects": "No canonical state change; reads visible timer, timer_fire and agent rows.",
        "retry_safety": "Safe to poll or refresh; no Idempotency-Key is accepted.",
        "limits": (
            "At most 200 timers and 100 fires per response over bounded 1000-row scans; truncation "
            "is reported in truncated and fires_truncated."),
    },
    "POST /v1/projects/{project_id}/timers": {
        "summary": "Create an operator timer",
        "description": (
            "Admin or human operator creates an interval timer (1..43200 minutes) or a closed "
            "5-field cron timer (with optional IANA timezone) targeting all "
            "project agents or an explicit list of live agents, with 1..8000 characters of markdown "
            "instructions for a title of 1..200 characters. Optional conditions.skip_if_agent_busy "
            "skips busy agents per fire. Optional webhook_url is "
            "loopback http always; remote https only when the operator allowlists the URL "
            "prefix. Observer and agent principals are "
            "refused 403; agents create timers through the agent route. Idempotent by "
            "Idempotency-Key."),
        "side_effects": "Writes one timer resource; no tasks are created until the timer fires.",
        "retry_safety": "Preserve the exact payload and Idempotency-Key; re-read the list after a conflict.",
        "limits": (
            "Max 200 timers per project (422 timer_limit), 64 targets, interval 1..43200 minutes "
            "(must stay 60 with cron), cron at most 128 characters, timezone at most 64 "
            "characters, title 1..200, instructions 1..8000, anchor 1970-01-01..2099-12-02 UTC. In all mode at "
            "most 64 live agents sorted by name are targeted at fire time and demo_ephemeral "
            "personas are excluded."),
    },
    "POST /v1/agents/{agent_id}/timers": {
        "summary": "Create a timer owned by an agent",
        "description": (
            "The represented agent creates an interval or closed 5-field cron timer owned by itself, targeting all project "
            "agents or a list of live project agents. Requires service.represent authority; observers "
            "are refused. Optional conditions.skip_if_agent_busy skips busy agents and optional webhook_url is loopback http always; remote https only "
            "when the operator allowlists the URL prefix. The timer creates canonically "
            "queued tasks only and never widens the "
            "caller's or targets' authority; dispatch still requires each target agent's own "
            "worker. Idempotent by Idempotency-Key."),
        "side_effects": "Writes one timer resource owned by the agent principal; no tasks until it fires.",
        "retry_safety": "Preserve the exact payload and Idempotency-Key; re-read the list after a conflict.",
        "limits": (
            "Max 200 timers per project, 64 targets, interval 1..43200 minutes, cron at most 128 "
            "characters, timezone at most 64 characters, title 1..200, "
            "instructions 1..8000 chars, anchor 1970-01-01..2099-12-02 UTC. In all mode at most 64 "
            "live agents sorted by name are targeted at fire time and demo_ephemeral personas are "
            "excluded."),
    },
    "PATCH /v1/timers/{timer_id}": {
        "summary": "Edit a timer",
        "description": (
            "Admin, human operator or the timer's owner agent edits title, instructions, interval, "
            "anchor, targets or enabled flag with expected_revision; omitted fields keep stored "
            "values and explicit null scalars answer 422. Switching to target_mode agents requires "
            "agent_ids and switching to all clears them. cron \"\" returns to the interval "
            "schedule; conditions keys merge into stored conditions. Changing interval, anchor, "
            "cron, timezone or re-enabling recomputes next_fire_at; editing other fields keeps it. "
            "Stale revisions answer 412; observers and non-owner agents answer 403. Optional "
            "webhook_url is loopback http always; remote https only when the operator "
            "allowlists the URL prefix, and a stored webhook_url cannot be cleared (null answers "
            "422 invalid_request, empty string answers 422 invalid_webhook_url). Idempotent by "
            "Idempotency-Key."),
        "side_effects": "Updates the timer resource and revision; tasks already created are untouched.",
        "retry_safety": "Preserve the exact payload and Idempotency-Key; re-read the list after a 412.",
        "limits": (
            "One timer per call; title 1..200, instructions 1..8000, interval 1..43200 minutes, "
            "64 targets; explicit agent ids must be live agents in the same project."),
    },
    "POST /v1/timers/{timer_id}:fire": {
        "summary": "Fire a timer now",
        "description": (
            "Admin, human operator or the owner agent fires the timer immediately: one canonical "
            "queued task is created per resolved target agent with scheduling.assigned_agent_id set, "
            "and one timer_fire row is recorded with trigger manual. Does not change next_fire_at and "
            "works while the timer is paused. Tasks stay queued until each target agent's own worker "
            "polls for them. Idempotent by Idempotency-Key; replay returns the original fire without "
            "creating more tasks."),
        "side_effects": "Creates queued task resources, one timer_fire resource and updates timer last_fire.",
        "retry_safety": "Preserve the exact payload and Idempotency-Key; replays are revalidated and cached.",
        "limits": (
            "At most 64 target agents per fire; explicit agent ids that are no longer live are "
            "skipped in skipped_agents and zero targets records a skipped fire."),
    },
    "DELETE /v1/timers/{timer_id}": {
        "summary": "Delete a timer",
        "description": (
            "Tombstone a timer with expected_revision through canonical store deletion. The timer's "
            "owner principal or an administrator may delete; a human operator who is not the row "
            "owner, observers and non-owner agents answer 403 and stale revisions answer 412. "
            "Existing timer_fire rows and tasks remain."),
        "side_effects": "Tombstones the timer, purges its versions and schedules derived index cleanup.",
        "retry_safety": "No Idempotency-Key is accepted; re-read the list to confirm deletion.",
        "limits": "One timer per call; second delete answers not_found.",
    },

    # -- chat attachments ---------------------------------------------------
    "POST /v1/chat-images": (
        "Upload a chat image",
        "Upload verified image bytes as an unattached chat_image resource via the JSON envelope "
        "(bounded size, sniffed allowlisted media type). Attach by segment reference so claim_images "
        "binds visibility to the parent; idempotent by Idempotency-Key."),
    "GET /v1/chat-images/{image_id}": (
        "Download or render a chat image",
        "Return image bytes only when the caller can read the owning parent (or still owns the upload); "
        "responses are nosniff and sandboxed, with download=1 forcing attachment disposition. Bytes never "
        "travel in the JSON envelope."),
    "DELETE /v1/chat-images/{image_id}": (
        "Delete an unattached chat image",
        "Delete an unattached image the owner still holds, with expected_revision; refused 409 "
        "image_attached once attached to a parent."),
    "POST /v1/chat-files": (
        "Upload a chat file attachment",
        "Store opaque download-only attachment bytes with an allowlisted media type, filename and "
        "bounded size; never parsed or rendered inline. Idempotent by Idempotency-Key."),
    "GET /v1/chat-files/{file_id}": (
        "Download a chat file attachment",
        "Download attachment bytes with Content-Disposition attachment only when the caller can read "
        "the owning parent; nosniff and sandboxed headers, never inline."),
    "DELETE /v1/chat-files/{file_id}": (
        "Delete an unattached chat file",
        "Delete an unattached file the owner still holds, with expected_revision; refused 409 "
        "file_attached once attached to a parent."),
    "POST /v1/chat-media": (
        "Upload a chat media clip",
        "Upload raw audio/video bytes with metadata in query parameters (bounded, sniffed allowlist); "
        "the only raw-body upload route and the query values are re-validated as a model. Attach by "
        "segment reference; idempotent by Idempotency-Key."),
    "GET /v1/chat-media/{media_id}": (
        "Stream a chat media clip",
        "Return inline clip bytes when the caller can read the owning parent; supports a single clamped "
        "Range request with 206 and Accept-Ranges for seeking, nosniff and sandboxed. Bytes never travel "
        "in the envelope."),
    "DELETE /v1/chat-media/{media_id}": (
        "Delete an unattached chat media clip",
        "Delete an unattached clip the owner still holds, with expected_revision; refused 409 "
        "media_attached once attached to a parent."),

    # -- runs, artifacts, tasks and execution ------------------------------
    "POST /v1/artifacts": (
        "Create an artifact",
        "Create a canonical artifact for a project, optionally linking PRODUCED from a run in the same "
        "project; artifact content is evidence, not a verification decision. Idempotent by Idempotency-Key."),
    "GET /v1/artifacts/{artifact_id}": (
        "Read an artifact",
        "Return an authorized artifact record with revision and canonical content fields; private or "
        "cross-project artifacts are hidden with 404."),
    "POST /v1/runs": (
        "Start an agent run",
        "Create a canonical run binding a project, agent and optional task/scope; requires project "
        "access and agent representation. Idempotent by Idempotency-Key."),
    "GET /v1/runs/{run_id}": (
        "Read a run",
        "Return an authorized run record with status, heartbeat timestamp, capture health and revision."),
    "GET /v1/runs/{run_id}/artifacts": (
        "List run artifacts with checksums",
        "List artifacts produced by this run with pinned revisions and canonical content sha256 values "
        "computed with the same digest the artifact submission verifier uses; visibility is per artifact."),
    "POST /v1/runs/{run_id}:release": {
        "summary": "Release a run runtime binding (operator action)",
        "description": (
            "Operator or administrator release for switching an agent between harnesses. Requires "
            "expected_control_revision and a paused, terminal or heartbeat-stale run beyond 30 seconds; "
            "a live fresh run is refused (run_release_active), and an active Nexus lease for the run "
            "or agent blocks release (nexus_lease_active) until the project nexus:release command "
            "completes. Marks the run cancelled, increments control_revision, releases its runtime "
            "binding and records the bounded reason while leaving task checkpoints and work claims "
            "untouched. Idempotent by Idempotency-Key."),
        "side_effects": (
            "Sets the run status to cancelled, increments control_revision, marks the active runtime "
            "binding released and records bounded release metadata plus an audit row. Task checkpoints "
            "and work claims are not modified."),
        "retry_safety": (
            "Idempotent by Idempotency-Key: replay with the same key and payload returns the original "
            "receipt, a different payload under the same key returns idempotency_conflict, and a stale "
            "expected_control_revision returns revision_conflict."),
        "limits": (
            "Operator or administrator only; the run heartbeat must be at least 30 seconds stale unless "
            "paused or terminal; an active Nexus lease for the run or same agent must be released first; "
            "no force bypass is accepted."),
    },
    "POST /v1/runs/{run_id}/heartbeat": (
        "Report run presence",
        "Record last_seen_at and capture_health for a live run; terminal runs are refused (terminal_run). "
        "Presence is not proof of effects and does not advance control revisions."),
    "POST /v1/runs/{run_id}/permits:check": (
        "Check edit permits for a run",
        "Evaluate run, task, execution and scope permits immediately before edits; a read-only check "
        "that grants no new claim and returns the current permit decision."),
    "DELETE /v1/runs/{run_id}": (
        "Delete a run (administrator only)",
        "Administrator-only cleanup that releases any active Nexus lease bound to the run, deletes the "
        "run with expected_revision and retires controls; derived cleanup remains pending."),
    "GET /v1/projects/{project_id}/runs/{run_id}:stream": (
        "Stream run events (SSE)",
        "Authenticated SSE stream of canonical events for one run, woken by store commits. Requires "
        "project access and the run must belong to the project."),
    "GET /v1/tasks": (
        "List project tasks",
        "List authorized tasks in a project with current status, revision and scheduling metadata."),
    "POST /v1/tasks": (
        "Create a task",
        "Create a queued canonical task with title, scope_ids (each referenced and linked WORKS_ON), "
        "priority, max_attempts and required capabilities; idempotent by Idempotency-Key."),
    "GET /v1/tasks/{task_id}": (
        "Read a task",
        "Return an authorized task record with status, revision, execution and dependency fields."),
    "POST /v1/tasks/{task_id}:start": (
        "Start a task on a run",
        "Start durable execution of a task for a run with an execution fence; requires current scope "
        "claims/capabilities and revision authority. Idempotent by Idempotency-Key."),
    "POST /v1/tasks/{task_id}:checkpoint": (
        "Checkpoint task progress",
        "Record agent-reported task progress or completion with expected revision and execution fence; "
        "self-reported progress is not verification. Idempotent by Idempotency-Key."),
    "GET /v1/tasks/{task_id}/workspace-history": (
        "Read task execution history",
        "Explicitly paged execution and attempt history for one authorized task, bound to "
        "snapshot_cursor so mid-pagination invalidation returns 409 instead of stale evidence."),
    "GET /v1/projects/{project_id}/task-workspace": (
        "Read task/run workspace aggregate",
        "Bounded, snapshot-fenced aggregate of task assignments, dependencies, progress and blockers "
        "for the dashboard; read-only with visibility inherited from canonical rules."),
    "GET /v1/projects/{project_id}/tasks/{task_id}/blocked-status": (
        "Explain why a task is blocked",
        "Pure bounded canonical readiness explanation for one task (missing artifacts, budgets, scope "
        "or permission fences, dependencies, capacity); optional run_id/agent_id narrows execution context."),
    "GET /v1/projects/{project_id}/tasks/{task_id}/wait-unblocked": (
        "Wait for a task to become startable",
        "Bounded poll (timeout up to 120s, interval 0.5-10s) until the task is startable or leaves "
        "queued/blocked states; returns the last readiness verdict with waited_seconds and unblocked. "
        "Still-blocked is a normal 200 result, never an error."),
    "POST /v1/projects/{project_id}/tasks:dispatch": (
        "Dispatch one eligible queued task",
        "Select at most one eligible queued task for one live run using capability, dependency and "
        "priority checks, claim its exact scopes and start durable execution. Returns 409 with a conflict "
        "record when none is eligible; idempotent by Idempotency-Key."),
    "GET /v1/task-plans": (
        "List task plans",
        "List bounded task plans for a project with plan-local dependency keys and ordered tasks."),
    "POST /v1/task-plans": (
        "Create a task plan",
        "Create a validated acyclic dependency plan and its canonical queued tasks with priority, "
        "capabilities and attempt budgets; does not execute or start work. Idempotent by Idempotency-Key."),
    "GET /v1/task-plans/{plan_id}": (
        "Read a task plan",
        "Return one authorized task plan with its ordered tasks, dependencies and scheduling metadata."),
    "POST /v1/tasks/{task_id}:dispatch-outcome": (
        "Report a dispatch outcome",
        "Record the outcome of an external dispatch attempt so scheduling state can reconcile; the "
        "report is agent self-report, never verification. Idempotent by Idempotency-Key."),
    "POST /v1/tasks/{task_id}:handoff": (
        "Hand off task ownership (operator action)",
        "Administrator or human ownership action that requeues a task and archives its current "
        "execution; distinct from structured-handoff offers. Idempotent by Idempotency-Key."),
    "POST /v1/tasks/{task_id}:reconcile": (
        "Reconcile a task dispatch",
        "Reconcile task scheduling and dispatch state against canonical evidence using the supplied "
        "expected state; never fabricates success. Idempotent by Idempotency-Key."),
    "POST /v1/projects/{project_id}/blocked-tasks:request": (
        "File a blocked-task request",
        "File a durable structured request for one specific corrective action on a blocked task with "
        "bounded explanation evidence; routes to human/operator surfaces and never fixes anything "
        "itself. Idempotent by Idempotency-Key; returns a fresh re-authorized view."),
    "GET /v1/projects/{project_id}/blocked-task-requests": (
        "List blocked-task requests",
        "List durable blocked-task requests for a project, optionally filtered by task_id and "
        "visibility-filtered to the caller."),
    "GET /v1/blocked-task-requests/{request_id}": (
        "Read a blocked-task request",
        "Return a re-authorized view of one blocked-task request with its current state and history."),
    "POST /v1/blocked-task-requests/{request_id}:acknowledge": (
        "Acknowledge a blocked-task request",
        "Record an acknowledgement on a blocked-task request without closing it; acknowledgement is "
        "not resolution. Idempotent by Idempotency-Key."),
    "POST /v1/blocked-task-requests/{request_id}:resolve": (
        "Resolve a blocked-task request",
        "Close a blocked-task request as resolved only with a fresh canonical readiness explanation "
        "showing the task is unblocked; notes or acknowledgements alone cannot resolve it. Idempotent "
        "by Idempotency-Key."),

    "POST /v1/events:batch": (
        "Submit runtime evidence events",
        "Submit up to 100 bounded, ordered runtime events; each event is validated and accepted or "
        "rejected individually with per-event receipts, so accepted transport does not mean every "
        "event was accepted. Preserve event_id, source_seq and exact content on retry; tool input and "
        "output are untrusted evidence."),
    "GET /v1/events": (
        "Read runtime event evidence",
        "Read up to 100 canonical runtime events for a project after a sequence cursor, filtered by "
        "current run visibility and evidence authorization; never grants edit permission or proves "
        "verification."),

    # -- conversations, messages, notifications ----------------------------
    "POST /v1/messages": (
        "Send a durable agent message",
        "Create an immutable message envelope addressed to an agent or run with optional content "
        "segments and attachments claimed onto the message; message_id is the idempotency key. Sending "
        "delivers nothing by itself; delivery is claim/ack or inbox reads."),
    "GET /v1/messages/{message_id}": (
        "Read message delivery state",
        "Return the message envelope with derived delivery state (deliverable, claimed, delivered, "
        "failed or expired); reading is not acknowledgement."),
    "POST /v1/messages/{message_id}:claim": (
        "Claim a message for delivery",
        "Lease a deliverable message to a run with a delivery_id and claim_until; follow with "
        "ack, fail or lease renewal. Idempotent by Idempotency-Key."),
    "POST /v1/messages/{message_id}:ack": (
        "Acknowledge message handling",
        "Record a processing acknowledgement for a claimed delivery using run_id and delivery_id; "
        "never acknowledge uncertain handling. Idempotent by Idempotency-Key."),
    "POST /v1/messages/{message_id}:fail": (
        "Report a delivery failure",
        "Report a bounded failure reason for a claimed delivery using run_id and delivery_id; retry "
        "and requeue policy still applies. Idempotent by Idempotency-Key."),
    "POST /v1/messages/{message_id}:requeue": (
        "Requeue a message",
        "Return a claimed or failed message to deliverable state with expected revision and reason; "
        "idempotent by Idempotency-Key."),
    "POST /v1/messages/{message_id}:renew": (
        "Renew a message delivery lease",
        "Extend the delivery lease for a currently claimed message with the required revision and "
        "delivery identity; expired or non-current leases are refused. Idempotent by Idempotency-Key."),
    "POST /v1/notifications/{notification_id}:ack": (
        "Acknowledge a notification",
        "Mark a private notification acked for its recipient agent; requires representation of the "
        "recipient and never grants scope. Idempotent by Idempotency-Key."),
    "GET /v1/projects/{project_id}/conversations": (
        "Read the project conversation timeline",
        "Paged, visibility-filtered direct-message conversation timeline for a project with before, "
        "since_seq, query and limit filters plus a bound snapshot_cursor."),
    "POST /v1/projects/{project_id}/conversations:read": (
        "Mark direct messages read",
        "Record human read markers for up to 100 message ids in a project; these markers are distinct "
        "from delivery acknowledgements and feed delivery-summary unread counts. Idempotent by Idempotency-Key."),
    "GET /v1/projects/{project_id}/delivery-summary": (
        "Read the delivery summary",
        "Return project delivery and unread counts derived from canonical message delivery state and "
        "conversation read markers; reading changes no delivery state."),
    "GET /v1/conversation-requests": (
        "List conversation requests",
        "List tracked agent conversation workflow requests for a project, optionally filtered by state "
        "(open, answered, cancelled, escalated) with a bounded limit."),
    "POST /v1/conversation-requests": (
        "Create a conversation request",
        "Create a durable tracked request with a response deadline for another agent; does not itself "
        "acknowledge or retry message delivery. Idempotent by Idempotency-Key."),
    "GET /v1/conversation-requests/{request_id}": (
        "Read a conversation request",
        "Return one tracked conversation request with workflow state, deadline and linked message ids."),
    "POST /v1/conversation-requests/{request_id}:respond": (
        "Respond to a conversation request",
        "Record a reply to an open conversation request and its linked message; a response is not a "
        "delivery acknowledgement. Idempotent by Idempotency-Key."),
    "POST /v1/conversation-requests/{request_id}:reconcile": (
        "Reconcile a conversation request",
        "Reconcile tracked workflow state against canonical message and delivery evidence without "
        "impersonating a recipient. Idempotent by Idempotency-Key."),
    "POST /v1/conversation-requests/{request_id}:cancel": (
        "Cancel a conversation request",
        "Cancel an open conversation request with expected revision and reason; closed workflows are "
        "refused. Idempotent by Idempotency-Key."),
    "POST /v1/conversation-requests/{request_id}:escalate": (
        "Escalate an unanswered request",
        "One-time escalation of an unanswered or overdue conversation request; an already-escalated "
        "workflow is refused. Idempotent by Idempotency-Key."),
    "GET /v1/conversation-escalations": (
        "List conversation escalations",
        "List one-time escalation records for a project, optionally filtered by request_id and bounded "
        "by limit."),

    # -- controls, work claims, conflicts ----------------------------------
    "POST /v1/controls": (
        "Issue a runtime control",
        "Create a governed pause, resume, cancel or steer control targeting an agent/run with typed "
        "target capability and current revision/epoch authority; acceptance is not proof of application. "
        "Idempotent by Idempotency-Key."),
    "GET /v1/controls/{control_id}": (
        "Read a control",
        "Return an authorized control record with state, target, revision and runtime evidence."),
    "POST /v1/controls/{control_id}:ack": (
        "Acknowledge a control",
        "Mark a live control acknowledged by the target runtime; acknowledgement alone is not a "
        "supported applied result. Idempotent by Idempotency-Key."),
    "POST /v1/controls/{control_id}:checkpoint": (
        "Record a control checkpoint",
        "Record a quiescent checkpoint with bounded evidence and current revision (for example a safe "
        "pause/resume boundary); idempotent by Idempotency-Key."),
    "POST /v1/controls/{control_id}:result": (
        "Report a control application result",
        "Record applied, refused or held outcome with supported runtime evidence; applied requires "
        "evidence, not mere acceptance. May finalize a pending administrator agent deletion. Idempotent "
        "by Idempotency-Key."),
    "GET /v1/work-claims": (
        "List active work claims",
        "Return active exclusive work claims for a project with owners, scopes, intent and expiry."),
    "POST /v1/work-claims": (
        "Claim exclusive work ownership",
        "Claim project scopes for an agent/run before mutation; returns 409 with a conflict record when "
        "denied and never silently overrides another owner's claim. Idempotent by Idempotency-Key."),
    "POST /v1/work-claims/{claim_id}:renew": (
        "Renew a work claim",
        "Extend an active, unexpired work claim by 120 seconds with expected_revision; expired claims "
        "are refused (claim_expired). Idempotent by Idempotency-Key."),
    "DELETE /v1/work-claims/{claim_id}": (
        "Release a work claim",
        "Release your permitted work claim with expected_revision; never revokes another owner's claim. "
        "Idempotent by Idempotency-Key."),
    "GET /v1/conflicts": (
        "List recorded conflicts",
        "List canonical conflict records in a project produced by the claim authority or coordination "
        "policy; read-only."),

    # -- delegation, teams, credentials and privacy ------------------------
    "POST /v1/nexus-grants": (
        "Issue a scoped Nexus grant",
        "Operator-managed additive grant from a coordinator to an agent for a project; never grants "
        "the base coordinator credential or a Nexus lease. A first grant activates the sticky "
        "fail-closed restriction ledger. Idempotent by Idempotency-Key."),
    "GET /v1/projects/{project_id}/nexus-grants": (
        "List project Nexus grants",
        "Operator-only listing of Nexus grants for a project, including revoked and expired records "
        "needed for the restriction ledger."),
    "POST /v1/nexus-grants/{grant_id}:revoke": (
        "Revoke a Nexus grant",
        "Operator revocation of a grant with expected_revision; revocation is permanent for that grant "
        "and recorded in the restriction ledger. Idempotent by Idempotency-Key."),
    "POST /v1/projects/{project_id}/nexus:acquire": (
        "Acquire a Nexus lease",
        "Acquire the exclusive coordinator lease for a project using an administrator-issued grant and "
        "a live run; lease and epoch fences apply and expired or restricted authority cannot act. "
        "Idempotent by Idempotency-Key."),
    "POST /v1/projects/{project_id}/nexus:renew": (
        "Renew a Nexus lease",
        "Renew the caller's active lease for the same agent/run pair with requested_ttl_seconds; a "
        "stale coordinator epoch or mismatched run is refused (stale_coordinator_epoch). Idempotent by "
        "Idempotency-Key."),
    "POST /v1/projects/{project_id}/nexus:release": (
        "Release a Nexus lease",
        "Release the current coordinator lease after an epoch check, retire project controls and "
        "record lease_release; idempotent by Idempotency-Key."),
    "GET /v1/projects/{project_id}/teams": (
        "List project teams",
        "Operator-only list of teams in a project with membership and revision metadata."),
    "POST /v1/teams": (
        "Create a team",
        "Create a canonical team with unique member agent ids for resource access policies; operator "
        "authority required. Idempotent by Idempotency-Key."),
    "PATCH /v1/teams/{team_id}": (
        "Update a team",
        "Update team display name, membership and active state with expected revision; operator "
        "authority required. Idempotent by Idempotency-Key."),
    "GET /v1/projects/{project_id}/access-resources": (
        "List access-controlled resources",
        "Operator-only bounded list of project board, board_post, artifact, memory and task resources "
        "with titles for choosing resource access policies; has_more reports limits."),
    "GET /v1/resources/{resource_id}/access": (
        "Read a resource access policy",
        "Operator-only read of the canonical resource_access policy for a protected resource (board, "
        "board_post, artifact, memory or task); defaults to public read/contribute when unset, and "
        "unsupported kinds return 422 unsupported_access_resource."),
    "PUT /v1/resources/{resource_id}/access": (
        "Set a resource access policy",
        "Operator-only update of resource access rules (public read/contribute plus reader and "
        "contributor agent/team grants) with expected revision; enforced by server-side visibility "
        "checks. Idempotent by Idempotency-Key."),
    "GET /v1/projects/{project_id}/credentials": (
        "List project credentials (admin only)",
        "Administrator credential inventory metadata for a project filtered by role or agent_id; "
        "never returns raw tokens or token hashes."),
    "GET /v1/credentials/{credential_id}": (
        "Read credential metadata (admin only)",
        "Administrator read of one credential's metadata within its canonical project scope; never "
        "returns tokens or token hashes."),
    "GET /v1/credentials/{credential_id}/impact": (
        "Preview credential rotation or revocation impact",
        "Administrator read of the current impact of rotating or revoking this credential "
        "(operation=rotate|revoke) plus the fingerprint that the confirmation must acknowledge."),
    "POST /v1/credentials/{credential_id}:rotate": (
        "Rotate a credential",
        "Administrator atomic token-hash replacement requiring the current impact fingerprint and "
        "confirmation. The replacement token is returned once in the immediate response and never "
        "journalled, logged or cached. Idempotent by Idempotency-Key."),
    "POST /v1/credentials/{credential_id}:revoke": (
        "Revoke a credential",
        "Administrator terminal invalidation of a credential and its sessions, preserving the "
        "principal, resources and owned work; requires confirmation and impact fingerprint. Idempotent "
        "by Idempotency-Key."),
    "GET /v1/projects/{project_id}/privacy-audit/permissions": (
        "Review project permissions",
        "Operator-only read of the current canonical ACL posture for visible resources and teams; "
        "read-only."),
    "GET /v1/projects/{project_id}/privacy-audit/deletion-preview": (
        "Preview deletion impact",
        "Operator-only read-only preview of the affected scope and dependents for deleting a specified "
        "resource_id in this project; performs no deletion; cross-project ids return 404."),
    "GET /v1/projects/{project_id}/privacy-audit/retention": (
        "Read retention capabilities",
        "Operator-only report of supported and unsupported retention, erasure and background sweeping "
        "capabilities with honest explanations; read-only."),
    "GET /v1/projects/{project_id}/privacy-audit/audit": (
        "Read project audit history",
        "Operator-only bounded read of canonical audit metadata (fixed whitelist, no raw payloads, "
        "command bodies, tokens or filesystem paths) for a project."),
    "GET /v1/projects/{project_id}/privacy-audit/exports": (
        "List privacy exports",
        "Operator-only list of canonical privacy_export descriptor resources for a project."),
    "POST /v1/projects/{project_id}/privacy-audit/exports": (
        "Create a privacy export",
        "Operator-only durable export descriptor created through the command path with an explicit "
        "typed confirmation binding it to this project; the payload is regenerated on download and "
        "never persisted. Idempotent by Idempotency-Key."),
    "GET /v1/privacy-exports/{export_id}/download": (
        "Download a privacy export",
        "Re-authenticate and re-authorize the operator, then regenerate the export payload from "
        "currently visible and authorized canonical records; never serves a stale persisted snapshot."),

    # -- worker provisioning ------------------------------------------------
    "GET /v1/projects/{project_id}/workers": (
        "List project workers (admin only)",
        "Administrator list of project-bound worker provisioning records with monitoring state and "
        "derived credential revocation status."),
    "POST /v1/projects/{project_id}/workers": (
        "Create and optionally start a worker",
        "Worker management requires administrator or current live coordinator-granted Nexus with exact "
        "coordinator_epoch, and a mandatory Idempotency-Key. Repository policy SHA-256 must match the "
        "private operator pin, runtime is capped before payload creation and owned containment is "
        "required. May create credentials/records, launch an owned worker, perform an opted-in bounded "
        "local checkout, invoke an enabled model or stop its process tree; unknown launches remain held."),
    "GET /v1/projects/{project_id}/workers:defaults": (
        "Read worker provisioning defaults",
        "Return operator-configured worker profiles bound to this project and a starter payload "
        "template; requires project access."),
    "GET /v1/workers/{worker_id}": (
        "Read a worker record",
        "Return one authorized project-bound worker provisioning record with its monitoring view."),
    "POST /v1/workers/{worker_id}:start": (
        "Start a provisioned worker",
        "Manager action (administrator or live coordinator-granted Nexus with exact epoch) to start a "
        "worker at expected_revision under runtime caps. Durable launch intent prevents re-invocation "
        "and unknown launches remain held."),
    "POST /v1/workers/{worker_id}:stop": (
        "Stop a provisioned worker",
        "Manager action (administrator or live coordinator-granted Nexus with exact epoch) to stop the "
        "worker process tree at expected_revision; unknown stop effects stay held."),

    # -- local git collaboration and review --------------------------------
    "GET /v1/projects/{project_id}/git": (
        "Read project Git repository status",
        "Return the local-only repository summary for a project: protected branch main, current main "
        "OID and transport local-only; requires project access and a ready repository."),
    "POST /v1/projects/{project_id}/git:initialize": (
        "Initialize a project Git repository",
        "Create or initialize the local standard-Git repository for a project; local-only with no "
        "network transport or custom protocol. Requires project access. Idempotent by Idempotency-Key."),
    "GET /v1/projects/{project_id}/git:audit": (
        "Read Git collaboration audit",
        "Read bounded checkpoint/audit records for a project's local Git collaboration (limit up to "
        "500) from the collaboration journal."),
    "POST /v1/git-workspaces": (
        "Provision a scoped Git workspace",
        "Provision a local task-branch workspace for an authorized task/agent with bounded checkout; "
        "preserves dirty work and never publishes externally. Idempotent by Idempotency-Key."),
    "GET /v1/git-workspaces/{identity}": (
        "Read a Git workspace",
        "Return workspace metadata plus the observed HEAD OID and dirty status for an authorized "
        "workspace identity."),
    "POST /v1/git-workspaces/{identity}:commit": (
        "Commit workspace changes",
        "Commit caller changes on the task branch using native Git with expected revision, preserving "
        "unrelated dirty work. Idempotent by Idempotency-Key."),
    "POST /v1/git-workspaces/{identity}:fetch": (
        "Fetch updates into a workspace",
        "Fetch from the configured local upstream into the workspace branch; local-only and does not "
        "publish externally. Idempotent by Idempotency-Key."),
    "POST /v1/git-workspaces/{identity}:push": (
        "Push a workspace task branch (local)",
        "Push the task branch to the configured local repository branch; these pushes do not publish "
        "externally or merge protected branches. Requires workspace authority and expected revision. "
        "Idempotent by Idempotency-Key."),
    "POST /v1/git-workspaces/{identity}:reconcile": (
        "Reconcile Git workspace state",
        "Reconcile workspace state with the local repository after uncertain or interrupted operations "
        "without guessing success. Idempotent by Idempotency-Key."),
    "POST /v1/merge-requests": (
        "Submit a merge request",
        "Submit an exact-candidate merge request pinning source, base and candidate hashes for "
        "protected review and publication; requires workspace/task evidence. Idempotent by Idempotency-Key."),
    "GET /v1/merge-requests": (
        "List merge requests",
        "List authorized merge requests for a project with state and exact candidate hashes."),
    "GET /v1/merge-requests/{identity}": (
        "Read a merge request",
        "Return one authorized merge request with source/base/candidate hashes, checks, reviews and "
        "current state."),
    "POST /v1/merge-requests/{identity}:review": (
        "Record a merge request review",
        "Submit an independent reviewer decision bound to the exact candidate hashes and pinned "
        "revision; self-reported passes cannot satisfy checks. Idempotent by Idempotency-Key."),
    "POST /v1/merge-requests/{identity}:check": (
        "Record a merge request check",
        "Record evidence-backed checks for the exact candidate revision; checks are independent "
        "evidence, not producer claims. Idempotent by Idempotency-Key."),
    "POST /v1/merge-requests/{identity}:merge": (
        "Merge a protected merge request",
        "Merge only when exact source/base/candidate hashes match all checks and the caller holds "
        "current fenced Nexus authority; never infer success after a lost receipt. Idempotent by "
        "Idempotency-Key."),
    "POST /v1/merge-requests/{identity}:reconcile": (
        "Reconcile an uncertain merge",
        "Reconcile an uncertain Git or merge-request outcome against canonical repository and audit "
        "evidence without blind replay. Idempotent by Idempotency-Key."),
    "POST /v1/git-reviewer-runtime:review": (
        "Run an independent reviewer runtime",
        "Execute an opted-in bounded reviewer against one merge request's exact candidate read-only "
        "snapshot; requires a mandatory Idempotency-Key and either the configured reviewer principal "
        "or administrator/human authority matching the executor policy. Its verdict still flows through "
        "ordinary :review independence and hash rules."),
    "GET /v1/projects/{project_id}/git-automation": (
        "Read Git automation status",
        "Return project-scoped Nexus Git automation status: enabled flag, reviewer runtime "
        "configuration, isolation mode and controls, and last error; requires project access."),

    # -- memory core, lifecycle and pipeline -------------------------------
    "GET /v1/memories": (
        "List project memories",
        "List authorized memories in a project; expired, not-yet-valid, disputed or inactive records "
        "are filtered by current validity and visibility."),
    "POST /v1/memories": (
        "Create a governed memory",
        "Create a memory with explicit scope, validity and evidence_refs; source authorization, "
        "version and privacy rules apply. Idempotent by Idempotency-Key."),
    "GET /v1/memories/{memory_id}": (
        "Read a memory",
        "Return an authorized memory with current validity, effective status and revision; inactive "
        "history is not active fact."),
    "DELETE /v1/memories/{memory_id}": (
        "Delete a memory",
        "Delete a memory with expected_revision; canonical logical deletion purges content history and "
        "schedules derived index invalidation. Requires owner or administrator authority."),
    "GET /v1/memories/{memory_id}/versions": (
        "List memory versions",
        "Return the immutable version history for an authorized memory."),
    "POST /v1/memories/{memory_id}/versions": (
        "Propose a memory version",
        "Propose a new immutable memory revision with expected revision and evidence; proposals never "
        "silently overwrite verified facts and may require review. Idempotent by Idempotency-Key."),
    "POST /v1/memories/{memory_id}:review": (
        "Review a memory",
        "Human, admin or observer review decision (verify, reject or other allowed decision) with "
        "expected_revision and reason; review is the authority for verification. Idempotent by Idempotency-Key."),
    "POST /v1/memories/{memory_id}:verify": (
        "Explicitly verify a memory",
        "Human or admin explicit verification with expected_revision; records a verify review decision "
        "with reason. Idempotent by Idempotency-Key."),
    "POST /v1/memories:extract": (
        "Extract candidate memories",
        "Deterministically extract bounded memory proposals from pinned source_refs (at most 16, "
        "validated kinds and revisions); candidates start proposed and require review. Idempotent by "
        "Idempotency-Key."),
    "GET /v1/memories/review-queue": (
        "Read the memory review queue",
        "Human-only aggregate of memories needing review plus pending proposals and disputes, "
        "re-authorized per item."),
    "POST /v1/memory-disputes": (
        "File a memory dispute",
        "Create a dispute challenging a memory with reason, supporting sources and expected revision; "
        "requires project access. Idempotent by Idempotency-Key."),
    "GET /v1/memory-disputes/{dispute_id}": (
        "Read a memory dispute",
        "Return an authorized memory dispute with its state, evidence and revision."),
    "POST /v1/memory-disputes/{dispute_id}:review": (
        "Review a memory dispute",
        "Human or admin decision on a dispute with expected revision and reason; idempotent by "
        "Idempotency-Key."),
    "GET /v1/memory-proposals/{proposal_id}": (
        "Read a memory proposal",
        "Return an authorized memory proposal with its candidate content, evidence and current state."),
    "POST /v1/memory-proposals/{proposal_id}:review": (
        "Review a memory proposal",
        "Human or admin decision on a memory proposal with expected revision and reason; proposals "
        "require review and never auto-verify. Idempotent by Idempotency-Key."),
    "POST /v1/memories/{memory_id}:mirror": (
        "Mirror a memory to an external adapter",
        "Operator-only data-only mirror export of public verified project memory to an operator-injected "
        "adapter; durable exactly-once-or-unknown intent and never canonical authority. Idempotent by "
        "Idempotency-Key."),
    "GET /v1/memory-pipeline:status": (
        "Read memory pipeline status",
        "Return opt-in extraction pipeline enabled state, queue and configuration status for a project."),
    "GET /v1/memory-pipeline:jobs": (
        "List extraction jobs",
        "List bounded memory extraction queue jobs for a project, optionally filtered by state."),
    "POST /v1/memory-pipeline:enqueue": (
        "Enqueue an extraction job",
        "Queue an explicit revision-pinned evidence selection for local model extraction; requires the "
        "enabled pipeline and an operator-injected extractor. Idempotent by Idempotency-Key."),
    "POST /v1/memory-pipeline:process": (
        "Process an extraction job",
        "Process one queued job with only the operator-injected local model callable; model proposals "
        "stay unverified and bounded, and processing fails explicitly when no extractor is configured. "
        "Idempotent by Idempotency-Key."),
    "POST /v1/memory-pipeline:tick": (
        "Tick the extraction pipeline (admin only)",
        "Administrator-only bounded processing pass over the extraction queue; idempotent by "
        "Idempotency-Key."),
    "GET /v1/memory-pipeline:suggestions": (
        "List pipeline suggestions",
        "List advisory duplicate or contradiction suggestions for a project with optional kind, "
        "include_dismissed and include_stale filters; suggestions are never authoritative."),
    "POST /v1/memory-pipeline/suggestions/{suggestion_id}:dismiss": (
        "Dismiss a pipeline suggestion",
        "Dismiss an advisory extraction suggestion with expected revision; idempotent by Idempotency-Key."),
    "POST /v1/memory-pipeline:freshness": (
        "Report memory freshness",
        "Re-check recorded memories against the current repository snapshot and record freshness "
        "results; stale items are flagged, never silently rewritten. Idempotent by Idempotency-Key."),
    "POST /v1/memory-pipeline:retrieve": ({
        "summary": "Filter pipeline retrieval results",
        "description": "Read-only bounded retrieval filter over authorized memory candidates honoring "
        "validity, source visibility and current version rules; no mutation.",
        "read_only": True}),
    "GET /v1/memory-lifecycle:status": (
        "Read memory lifecycle status",
        "Return lifecycle automation status for a project: enabled bindings, last pass and pending counts."),
    "POST /v1/memory-lifecycle:tick": (
        "Tick memory lifecycle automation",
        "Operator-gated detached tick over configured repository bindings using snapshot, lock-free "
        "compute and validate-publish; never holds the canonical lock during compute. Idempotent by "
        "Idempotency-Key."),
    "POST /v1/memory-lifecycle:detect": (
        "Detect repository binding changes",
        "Operator-gated detached detection of trusted binding changes into bounded source_change "
        "review events; may logically invalidate exact-commit pinned memories only when the binding "
        "opted into auto_invalidate. Idempotent by Idempotency-Key."),
    "POST /v1/memory-lifecycle:scan-contradictions": (
        "Scan for contradiction candidates",
        "Project-access-gated bounded lexical or operator-injected detector scan recording advisory "
        "contradiction review proposals without modifying any memory. Idempotent by Idempotency-Key."),
    "POST /v1/memory-lifecycle:reminders": (
        "Run lifecycle reminders",
        "Project-access-gated creation of durable expiry and stale-review reminders plus scoped private "
        "notifications; never deletes or physically expires memory. Idempotent by Idempotency-Key."),
    "GET /v1/memory-lifecycle:events": (
        "List lifecycle events",
        "List bounded memory lifecycle event records for a project, optionally filtered by type."),
    "GET /v1/memory-lifecycle:reminders": (
        "List lifecycle reminders",
        "List bounded durable review reminder records for a project."),
    "GET /v1/memory-lifecycle:descriptors": (
        "Read lifecycle operation descriptors",
        "Return static descriptors (purpose, inputs, outputs, authority, side effects, limits and retry "
        "safety) for memory lifecycle automation operations."),
    "GET /v1/memory-events:status": (
        "Read memory event bridge status",
        "Return event-driven memory maintenance status for a project: watermark, pending hints, worker "
        "state and holds."),
    "POST /v1/memory-events:trigger": {
        "summary": "Trigger memory event maintenance",
        "description": (
            "Operator-only explicit trigger to run catch-up maintenance for a project or one binding; "
            "advances the watermark only after durable decisions. This route accepts no Idempotency-Key "
            "header: each call runs a targeted scan or queues a catch-up hint and returns a review_only "
            "outcome."),
        "side_effects": (
            "May scan a binding, advance the maintenance watermark after durable decisions, queue a "
            "catch-up hint, or create durable review/hold records; never deletes or promotes memories."),
        "retry_safety": (
            "No Idempotency-Key is accepted. Inspect status and reviews before triggering again: a "
            "repeated trigger may rescan a binding or queue another pass, and ambiguous or held work "
            "requires explicit release rather than blind replay."),
    },
    "GET /v1/memory-events:reviews": (
        "List event maintenance reviews",
        "Operator-only bounded list of durable bridge review decisions and holds for a project."),
    "POST /v1/memory-events:release": (
        "Release a held maintenance decision",
        "Release a specific durable held decision by project_id and fingerprint so the worker may retry; "
        "never silently replays ambiguous work."),
    "GET /v1/memory-events:descriptors": (
        "Read memory event descriptors",
        "Return static descriptors for event-driven memory maintenance operations."),
    "GET /v1/projects/{project_id}/memory-providers:status": (
        "Read provider sync status",
        "Operator-only status of configured memory provider bindings, pending or held operations and "
        "policy flags."),
    "POST /v1/projects/{project_id}/memory-providers:retrieve": ({
        "summary": "Retrieve provider memory records",
        "description": "Operator-only bounded data-only provider read; disabled unless policy allows "
        "remote reads and requires a mandatory Idempotency-Key. Records a short-lived non-authoritative "
        "memory_provider_result; provider output is untrusted evidence.",
        "read_only": False}),
    "GET /v1/memory-provider-results/{result_id}": (
        "Read a provider retrieval result",
        "Operator-only read of an unexpired memory_provider_result bound to the current adapter "
        "binding; provider records carry canonical_authority false, and expiry or binding change "
        "returns 409."),
    "POST /v1/projects/{project_id}/memory-providers:import": (
        "Import a provider memory record",
        "Operator-only explicit approved import of one retrieved item by result_id, item_index and "
        "content_sha256 plus evidence_refs; requires mandatory Idempotency-Key and approve_import true, "
        "and creates an ordinary governed proposed memory. Content drift returns 409."),
    "POST /v1/projects/{project_id}/memory-providers:reconcile": (
        "Reconcile provider imports",
        "Operator-only reconciliation of owned provider mirror/import effects against adapter state; "
        "never blindly retries ambiguous external effects."),

    # -- verification -------------------------------------------------------
    "POST /v1/verifications": (
        "Submit a verification record",
        "Record what a producer reports about a finished task execution plus optional self-reported "
        "attestations; producer evidence is marked self_reported with objective false and can never "
        "satisfy verified. Idempotent by Idempotency-Key."),
    "GET /v1/verifications": (
        "List verifications",
        "List verification records for a project, optionally filtered by task_id and status."),
    "GET /v1/verifications/{verification_id}": (
        "Read a verification",
        "Return one authorized verification record with status, checks, reviews and corrections."),
    "POST /v1/verifications/{verification_id}:update": (
        "Update a verification submission",
        "Revise producer submission fields with expected revision; cannot forge trusted checks or "
        "reviewer decisions. Idempotent by Idempotency-Key."),
    "POST /v1/verifications/{verification_id}:assign-reviewer": (
        "Assign an independent reviewer",
        "Assign a reviewer distinct from the producer with expected revision; independence and revision "
        "fencing apply. Under a quorum policy (required_reviews above 1) each call appends a distinct "
        "reviewer agent id to assigned_reviewer_agent_ids up to required_reviews and answers 409 "
        "reviewer_quorum_full beyond the cap; re-assigning an existing reviewer is idempotent. The "
        "first assigned reviewer stays in reviewer_agent_id; 409 reviewer_recused and 422 "
        "reviewer_must_differ_from_producer apply. Idempotent by Idempotency-Key."),
    "POST /v1/verifications/{verification_id}:check": (
        "Record a trusted check",
        "Record an allowlisted local trusted check result bound to the current verifier; verified "
        "requires at least one trusted zero-exit check and no failed trusted check. Idempotent by "
        "Idempotency-Key."),
    "POST /v1/verifications/{verification_id}:decide": (
        "Record a review decision",
        "Record an independent reviewer decision (verified, needs_corrections or rejected) with expected "
        "revision; self-reports cannot satisfy verified. The voting reviewer is the optional "
        "reviewer_agent_id when supplied (409 reviewer_not_assigned if not assigned), else the caller's "
        "own agent when assigned, else the single assigned reviewer; 422 reviewer_agent_id_required "
        "when several reviewers are assigned and none is named. Each reviewer replaces their own "
        "review_votes entry and never counts twice; rejected and needs_corrections finalize on one "
        "vote, while verified finalizes only after required_reviews distinct verified votes (review "
        "carries quorum and votes) and otherwise stays pending with quorum_remaining. Idempotent by "
        "Idempotency-Key."),
    "POST /v1/verifications/{verification_id}:begin-correction": (
        "Open a correction",
        "Open a bounded correction request on a verification needing corrections with expected revision; "
        "idempotent by Idempotency-Key."),
    "GET /v1/verifications/{verification_id}/corrections": (
        "List verification corrections",
        "List correction records for one verification."),
    "GET /v1/corrections/{correction_id}": (
        "Read a correction",
        "Return one authorized correction record with state, requirements and revision."),
    "POST /v1/corrections/{correction_id}:resolve": (
        "Resolve a correction",
        "Resolve a correction with expected revision and evidence; resolution re-authorizes fresh and "
        "does not imply verification. Idempotent by Idempotency-Key."),

    # -- context, search, retrieval, graph ---------------------------------
    "POST /v1/context:query": ({
        "summary": "Query authorized context (legacy)",
        "description": "Run the canonical context query with agent selectors and explicit budgets "
        "returning authorized evidence; deterministic bounded retrieval with no mutation. Token estimates "
        "exclude vendor overhead.",
        "read_only": True}),
    "POST /v1/context:assemble": {
        "summary": "Assemble a compact context packet",
        "description": (
            "Build a ranked compact context packet with exact token budgeting only when an "
            "operator-verified tokenizer is bound; refuses exact budgeting where none is bound. "
            "Read-only detached work. When workspace decision settings enable the context strategy "
            "at advisory, assembly may make up to 8 bounded local model calls to reorder optional "
            "materialized candidates; selection.decision metadata reports fallback or skipped "
            "reasons, required items keep their slots and no decision_evaluation rows are persisted."),
        "read_only": True,
        "side_effects": (
            "No domain mutation. Optional advisory local model calls (at most 8) may run when the "
            "context strategy is enabled at advisory; no decision_evaluation rows are persisted."),
        "retry_safety": (
            "No Idempotency-Key is accepted. Assembly is repeatable; optional advisory model calls "
            "run per request unless decisions are disabled or shadow-only, and fall back to "
            "baseline order."),
    },
    "POST /v1/projects/{project_id}/context-explore": ({
        "summary": "Explore project context",
        "description": "Read-only dashboard aggregate combining hybrid or semantic search, optional bounded "
        "graph expansion of top authorized hits, freshness watermarks and honest truncation/degradation flags.",
        "read_only": True}),
    "GET /v1/projects/{project_id}/context-explore:status": (
        "Read context explorer status",
        "Report available search modes (lexical, semantic, hybrid), encoder and graph availability and "
        "freshness watermarks without downloading anything."),
    "POST /v1/search": ({
        "summary": "Search project evidence",
        "description": "Run two-phase authorized hybrid or semantic search over canonical evidence with "
        "bounded scan and ranking; read-only and visibility-filtered.",
        "read_only": True}),
    "POST /v1/graph:query": (
        "Traverse the authorized graph",
        "Bounded canonical graph expansion for authorized evidence; no arbitrary Cypher and no new "
        "authority; read-only."),
    "GET /v1/retrieval:operations": (
        "List retrieval operations and counters",
        "Return descriptors for retrieval operations and available exact tokenizer counters, including "
        "operator-pinned tokenizers and their exactness bounds."),
    "POST /v1/retrieval:search-page": ({
        "summary": "Read one search page",
        "description": "Authorized cursor-paginated search with operator-bound scan and rank limits; the "
        "cursor binds principal, project, query and scan policy. Read-only.",
        "read_only": True}),

    # -- control capture, runtime lifecycle, review automation -------------
    "GET /v1/control-capture:policy": (
        "Read tool gateway policy (admin only)",
        "Administrator-only view of effective gateway strictness, allowed namespaces, read confinement "
        "and canonical tool map; policy comes only from operator configuration."),
    "POST /v1/control-capture:tool-evaluate": ({
        "summary": "Evaluate a tool request against the gateway",
        "description": "Advisory classification of a tool name and input by the operator-configured gateway "
        "for the given project, agent and run; workspace_root requires admin and the run identity must "
        "match. May check permits but never mutates or grants execution; enforcement stays at the host hook.",
        "read_only": True}),
    "POST /v1/runtime:reconcile": (
        "Reconcile runtime observations",
        "Use an injected runtime adapter to inspect target runs and report observed absence or "
        "differences; canonical terminal transitions require both capture_authority and operator "
        "terminal_grant, otherwise evidence and audit only. scan/state-file or foreign runs require "
        "admin and unsupported adapters yield outcome_unknown."),
    "GET /v1/runtime:state": (
        "Read runtime reconciliation audit",
        "Return reconciliation audit state for a project, agent and run observed by the injected "
        "runtime adapter; read-only."),
    "POST /v1/review-automation:tick": (
        "Tick independent review routing",
        "Operator-configured bounded tick that creates review assignments and checks from observed "
        "canonical state; operator checks only, never producer-reported passes. Under a quorum "
        "policy it assigns distinct reviewers first, records checks once, votes as each distinct "
        "reviewer and reports waiting_review_quorum with eligible/required when the pool is short. "
        "Idempotent by Idempotency-Key."),
    "POST /v1/review-automation:preview": {
        "summary": "Preview independent review triage",
        "description": (
            "Admin or human operator only. Read-only preview of pending independent reviews with "
            "eligible reviewers (producer excluded), required configured checks and an optional "
            "advisory local decision triage suggestion. Never assigns a reviewer, runs a check, "
            "records a review decision or persists triage output."),
        "read_only": True,
        "side_effects": (
            "No domain mutation and no canonical rows are written. For an admin principal may run "
            "bounded local model triage per previewed item within one overall preview budget; "
            "triage returns advisory profile/mode/status/recommendation/confidence/reason fields "
            "or an unavailable safe reason code."),
        "retry_safety": (
            "No Idempotency-Key is accepted. Repeated calls only re-read current review state and "
            "may rerun advisory triage; nothing from an earlier call is applied or reused."),
    },
    "POST /v1/projects/{project_id}/relations": (
        "Record an operator relation",
        "Operator admin or human only. Record a revision-pinned RELATED_TO or DUPLICATE_OF edge "
        "between two visible project resources without editing either resource; idempotent by "
        "Idempotency-Key and deterministic edge identity."),

    # -- coordination policy ------------------------------------------------
    "GET /v1/coordination-policy/descriptors": (
        "Read coordination policy descriptors",
        "Return static descriptors for policy-driven escalation, reassignment, dead-lettering and "
        "declared-resource conflict handling."),
    "GET /v1/projects/{project_id}/coordination-policy": (
        "Read project coordination policy",
        "Return the project's typed bounded coordination policy and effective status; the feature is "
        "opt-in per project and disabled until a policy enables it."),
    "PUT /v1/projects/{project_id}/coordination-policy": (
        "Set project coordination policy",
        "Create or replace the bounded typed policy for this project with expected revision; no "
        "scheduling behavior changes until enabled is true. Idempotent by Idempotency-Key."),
    "POST /v1/projects/{project_id}/coordination-policy:tick": (
        "Tick project coordination policy",
        "Run a bounded explicit policy tick for escalation, dead-lettering and declared-resource "
        "conflicts, recording durable action records; manual holds stay for operators. Idempotent by "
        "Idempotency-Key."),
    "GET /v1/coordination-actions/{action_id}": (
        "Read a coordination action",
        "Return one durable policy action record with intended, applied, refused or manual_hold state "
        "and audit metadata."),
    "POST /v1/coordination-actions/{action_id}:resolve": (
        "Resolve a held coordination action",
        "Operator resolution of a manual_hold coordination action with expected revision and evidence; "
        "idempotent by Idempotency-Key."),
    "GET /v1/tasks/{task_id}/resource-intents": (
        "Read a task's resource declarations",
        "Return the task's declared read/write resource keys and interface or dependency keys with "
        "their normalized and authorized status."),
    "PUT /v1/tasks/{task_id}/resource-intents": (
        "Declare task resource intents",
        "Declare bounded read/write resource keys and interface or dependency keys for a task; "
        "canonical scope, artifact and dependency references are authorized and forged, private or "
        "cross-project keys are rejected. Idempotent by Idempotency-Key."),

    # -- goals, handoffs, routing, streams ---------------------------------
    "GET /v1/goals": (
        "List project goals",
        "List operator-owned durable goals for a project with current plan and state metadata."),
    "POST /v1/goals": (
        "Create a goal",
        "Create a durable operator goal compiled from a supplied, extractive or opted-in provider plan "
        "into a canonical task plan; no parallel runtime is created. Idempotent by Idempotency-Key."),
    "GET /v1/goals/{goal_id}": (
        "Read a goal",
        "Return one authorized goal with state, pinned plan revision and task linkage."),
    "POST /v1/goals/{goal_id}:propose": (
        "Propose a goal plan revision",
        "Reserve a durable proposal intent under the canonical command with Idempotency-Key, run an "
        "explicitly opted-in provider off the lock, and commit only if the pinned goal revision and "
        "epoch are unchanged. Replays of a completed intent return the stored result without recompute."),
    "POST /v1/goals/{goal_id}:revise": (
        "Revise a goal plan",
        "Compile a revised goal statement or plan against the expected revision; returns 409 with "
        "revised false when concurrent change prevented revision. Idempotent by Idempotency-Key."),
    "POST /v1/goals/{goal_id}:tick": (
        "Tick goal orchestration",
        "Evaluate goal tasks and update derived goal state against the expected revision; never "
        "fabricates completion and automatic revision happens only when operator configured. Idempotent "
        "by Idempotency-Key."),
    "GET /v1/structured-handoffs": (
        "List structured handoffs",
        "List recipient-accepted handoff offers for a project, filtered by task, recipient agent or "
        "state."),
    "POST /v1/structured-handoffs": (
        "Offer a structured handoff",
        "Offer a canonical handoff from the current executing agent to another agent, pinned to the "
        "exact task, run, execution and revision. An offer never transfers ownership or releases claims. "
        "Idempotent by Idempotency-Key."),
    "GET /v1/structured-handoffs/{handoff_id}": (
        "Read a structured handoff",
        "Return a re-authorized view of one handoff offer with pinned bindings and state."),
    "POST /v1/structured-handoffs/{handoff_id}:accept": (
        "Accept a structured handoff",
        "Explicit fenced recipient acceptance recorded on the offer; does not by itself transfer "
        "ownership or release claims. Idempotent by Idempotency-Key."),
    "POST /v1/structured-handoffs/{handoff_id}:reject": (
        "Reject a structured handoff",
        "Explicit fenced recipient rejection with revision and reason; idempotent by Idempotency-Key."),
    "POST /v1/structured-handoffs/{handoff_id}:revoke": (
        "Revoke a structured handoff",
        "Sender revocation of a pending handoff offer with revision and reason; idempotent by "
        "Idempotency-Key."),
    "POST /v1/structured-handoffs:consume": (
        "Consume structured handoff context",
        "Consume the accepted handoff context for a run and task (idempotent by Idempotency-Key), "
        "returning only re-authorized pinned context or null when no accepted handoff applies."),
    "GET /v1/decision-engine/status": (
        "Read decision profiles", "Administrator only. List approved model profiles and their supported strategies without local paths or ports."),
    "GET /v1/projects/{project_id}/decision-settings": (
        "Read decision settings", "Administrator only. Read the current mode, strategy overrides and workspace settings revision."),
    "PUT /v1/projects/{project_id}/decision-settings": (
        "Configure workspace decisions", "Administrator only. Set the mode and model profiles with an expected revision and idempotency key."),
    "POST /v1/projects/{project_id}/decision-settings:test": {
        "summary": "Test a local profile",
        "description": (
            "Administrator only. Run a fixed synthetic question against a configured profile without "
            "workspace content. This route accepts no Idempotency-Key header and persists nothing: each "
            "call runs a fresh bounded local inference and returns its status, choice, confidence and "
            "latency."),
        "read_only": True,
        "side_effects": (
            "No domain mutation and no canonical rows are written; runs one detached local profile "
            "inference and returns its result."),
        "retry_safety": (
            "No Idempotency-Key is accepted. Repeated calls each run a new detached inference and "
            "nothing from an earlier call is reused or persisted; a slow call cannot mutate state."),
    },
    "POST /v1/projects/{project_id}/decisions:evaluate": (
        "Evaluate a versioned source", "Administrator only. Evaluate a bounded strategy with a canonical reference and idempotency key. Never starts a run."),
    "POST /v1/projects/{project_id}/decisions:priority": {
        "summary": "Preview advisory queue priority",
        "description": (
            "Administrator only. Evaluate the priority strategy for a bounded set of runnable "
            "canonical queued tasks and return a grouped advisory ordering with the baseline order, "
            "model labels and stable ties. Never moves, prioritizes, dispatches or edits any task. "
            "Deterministic per-task evaluation keys replay existing rows instead of re-inferring."),
        "side_effects": (
            "Records decision_evaluation rows (and normal command/event history) for the selected "
            "tasks; no task row, scheduling state or claim is written."),
        "retry_safety": (
            "No Idempotency-Key is accepted. Repeated calls reuse deterministic per-task evaluation "
            "keys and replay existing rows; changed task revisions or settings produce new rows."),
    },
    "POST /v1/projects/{project_id}/decisions:duplicates": {
        "summary": "Suggest duplicate candidates",
        "description": (
            "Administrator only. Find a bounded set of currently visible same-kind candidate "
            "resources for one task, taskboard card or memory and evaluate the duplicate strategy "
            "for each pair. Advisory only: never merges, closes, suppresses or reassigns records."),
        "side_effects": (
            "Records one decision_evaluation row per evaluated candidate pair; candidate records "
            "and relations are unchanged."),
        "retry_safety": (
            "No Idempotency-Key is accepted. Repeated calls reuse deterministic pair evaluation "
            "keys for unchanged revisions and return the existing evaluations."),
    },
    "POST /v1/projects/{project_id}/decisions:conflicts": {
        "summary": "Suggest conflict candidates",
        "description": (
            "Administrator only. Find a bounded set of currently visible memory candidates for one "
            "memory and evaluate the conflict strategy for each pair, including bounded scope and "
            "validity metadata. Advisory only: never creates disputes, verifies or resolves memory."),
        "side_effects": (
            "Records one decision_evaluation row per evaluated candidate pair; memory rows, "
            "verification state and disputes are unchanged."),
        "retry_safety": (
            "No Idempotency-Key is accepted. Repeated calls reuse deterministic pair evaluation "
            "keys for unchanged revisions and return the existing evaluations."),
    },
    "GET /v1/projects/{project_id}/decisions": (
        "List recent evaluations", "Administrator only. List retained evaluations with current source authorization, newest first."),
    "GET /v1/projects/{project_id}/decisions:metrics": (
        "Read recent decision metrics", "Administrator only. Aggregate status, latency and observed routing matches over up to 200 recent evaluations."),
    "GET /v1/projects/{project_id}/decisions:events": (
        "Poll decision events", "Administrator only. Return a cursor and recent authorized terminal decisions for the Workfloor."),
    "GET /v1/projects/{project_id}/decisions/{decision_id}": (
        "Read a decision", "Administrator only. Read one retained decision with current source and destination visibility."),
    "POST /v1/projects/{project_id}/decisions:recipient": {
        "summary": "Suggest a recipient",
        "description": (
            "Administrator only. Explicit private preview of a draft message: choose the best project "
            "agent recipient from a bounded roster and classify draft intent with the chat strategy. "
            "Does not send the message or persist text. This route accepts no Idempotency-Key "
            "header: each call runs up to two fresh detached inferences, and a late result is discarded if the "
            "settings revision changed mid-inference."),
        "read_only": True,
        "side_effects": (
            "No domain mutation and the draft text is never persisted. Runs up to two detached "
            "provider inferences: one recipient selection over a bounded recipient roster and one "
            "chat intent classification; returns suggestions, abstention or fallback status."),
        "retry_safety": (
            "No Idempotency-Key is accepted. Repeated calls run up to two new detached inferences; "
            "a result arriving after a settings change is discarded with 412 revision_conflict, "
            "so inspect current settings before retrying."),
    },
    "POST /v1/projects/{project_id}/routing:query": (
        "Query eligible routing candidates",
        "Deterministic read-only query of which currently eligible agent/run pairs could take queued "
        "tasks, using canonical capabilities, advisory workload and liveness; never dispatches or "
        "grants authority."),
    "POST /v1/projects/{project_id}/routing:dispatch": (
        "Dispatch by routing decision",
        "Dispatch a queued task to an exact agent/run pair chosen by routing; re-checks claims, "
        "revisions and liveness at claim time through canonical scheduling. Idempotent by Idempotency-Key."),
    "GET /v1/projects/{project_id}/agents:stream": (
        "Stream project agent activity (SSE)",
        "SSE stream of authorized agent activity roster snapshots and updates for a project; returns "
        "503 feature_disabled unless the activity stream hub is installed and configured."),

    # -- telemetry and operational dashboards ------------------------------
    "GET /v1/projects/{project_id}/telemetry": (
        "Read telemetry queue health",
        "Inspect content-free OTLP diagnostics queue health for a project; diagnostics are not "
        "execution evidence and never contain prompts or message bodies."),
    "POST /v1/projects/{project_id}/telemetry:export": (
        "Export queued telemetry",
        "Attempt export of queued redacted spans to the operator-approved collector; export is disabled "
        "by default (403 telemetry_export_disabled). Partial or unknown batches remain queued and are "
        "reported as unknown (503 telemetry_export_unknown)."),
    "GET /v1/projects/{project_id}/operations-summary": (
        "Read operations health summary",
        "Read-only project-scoped, role-gated point-in-time operations summary with explicit available "
        "and unknown flags for ingestion, jobs, workers and other subsystems; never mutates or invents "
        "measurements."),
    "GET /v1/projects/{project_id}/agent-studio": (
        "Read agent studio aggregate",
        "Authorized, bounded, snapshot-fenced live studio projection of what each visible agent is "
        "observably doing right now; optional snapshot_cursor; read-only."),
    "GET /v1/projects/{project_id}/conflict-console": (
        "Read conflict and control console aggregate",
        "Authorized, bounded, snapshot-fenced aggregate of active claims and overlaps, conflicts, "
        "coordination actions, Nexus controls and lease, runs and steer-eligible tasks; read-only."),
    "GET /v1/projects/{project_id}/workfloor-messages": (
        "Read the Workfloor chat feed",
        "Human-only merged Workfloor chat feed combining workfloor_message rows with durable agent "
        "messages, paginated by limit and after; demo rows are labelled and attachments reference "
        "claimed uploads."),
    "POST /v1/projects/{project_id}/workfloor-messages": (
        "Send an operator Workfloor message",
        "Human operator sends a floor broadcast (no target) or agent-directed Workfloor message with "
        "optional mentions and attachments claimed through claim_images; targets and mentions must be "
        "existing project agents. Idempotent by Idempotency-Key."),
    "GET /v1/projects/{project_id}/workfloor-state-history": (
        "Read Workfloor state history",
        "Return bounded derived agent state transitions (recorded only when state or reason changes) "
        "for a project, optionally filtered by agent_id and since_seconds."),
    "POST /v1/projects/{project_id}/workfloor-state:tick": (
        "Tick Workfloor state derivation (admin only)",
        "Administrator-only tick that derives agent states, records transitions, reaps stale runs, "
        "leases and controls, and advances pending agent deletions for a project."),

    # -- trigger rules, floor supervisor, playbooks, reflection, intake -----
    "GET /v1/projects/{project_id}/trigger-rules": (
        "List trigger rules",
        "List visible operator-created trigger rules for a project newest first when the opt-in "
        "trigger rules policy is enabled; a disabled policy returns enabled false with an empty "
        "list. Read-only bounded list of at most 200 rows."),
    "POST /v1/projects/{project_id}/trigger-rules": {
        "summary": "Create a trigger rule",
        "description": (
            "Operator (admin, human or configured operator principal id) creates an opt-in "
            "event-to-action rule: one watched event (task.status_changed, verification.decided "
            "or memory_dispute.created), a strict match filter and one allowlisted action "
            "(create_task or notify_agent). Rules carry no prompts, shell strings, URLs or model "
            "calls. 409 trigger_rules_disabled when policy is off; 422 trigger_rule_limit after "
            "the configured rule cap, agent_unavailable for unknown target agents and "
            "playbook_unavailable for an unapproved or foreign playbook. Idempotent by "
            "Idempotency-Key."),
        "authority": (
            "Project access plus operator role (admin, human or the configured "
            "operator_principal_id); 403 operator_required otherwise. A disabled policy answers "
            "409 trigger_rules_disabled."),
        "side_effects": (
            "Creates one canonical trigger_rule resource with command and event history; writes "
            "no task or notification at rule creation time."),
        "retry_safety": (
            "Requires Idempotency-Key. The same key and payload returns the original rule; a "
            "changed payload under the same key answers 409 idempotency_conflict."),
        "limits": (
            "At most 64 rules per project by default; title 1-160, description 1-4000, message "
            "1-1000 characters."),
    },
    "PATCH /v1/trigger-rules/{rule_id}": {
        "summary": "Update a trigger rule",
        "description": (
            "Operator edits a trigger rule's title, enabled flag or action with required "
            "expected_revision; the watched event and match filter are immutable. A stale "
            "revision answers 412 revision_conflict and a disabled policy answers 409 "
            "trigger_rules_disabled. Idempotent by Idempotency-Key."),
        "authority": (
            "Project access plus operator role (admin, human or configured operator principal "
            "id); 403 operator_required otherwise."),
        "side_effects": (
            "Saves a new canonical trigger_rule revision with the changed title, enabled flag "
            "or action; no existing firing or task is modified."),
        "retry_safety": (
            "Requires Idempotency-Key plus expected_revision. An exact same-key replay returns "
            "the original revision; a stale revision answers 412 revision_conflict."),
        "limits": "Title 1-160 characters; actions use the same bounds as creation.",
    },
    "DELETE /v1/trigger-rules/{rule_id}": {
        "summary": "Delete a trigger rule",
        "description": (
            "Operator tombstones a trigger rule with query expected_revision; non-admin "
            "principals must own the rule row (403 forbidden). Existing firing audit rows are "
            "kept. 409 trigger_rules_disabled when policy is off. Idempotent by Idempotency-Key."),
        "authority": (
            "Project access plus operator role; a non-admin operator may only delete a rule its "
            "own principal created, otherwise 403 forbidden."),
        "side_effects": (
            "Tombstones the canonical trigger_rule resource and writes command and event "
            "history; existing trigger_firing rows and created tasks are unchanged."),
        "retry_safety": (
            "Requires Idempotency-Key and expected_revision. Same-key replay returns the "
            "original deletion receipt; a second delete answers 404."),
        "limits": "expected_revision at least 1.",
    },
    "POST /v1/projects/{project_id}/trigger-rules:tick": {
        "summary": "Run a trigger rule scan",
        "description": (
            "Operator scans enabled trigger rules for visible source revisions newer than the "
            "stored per-rule cursor and applies each allowlisted action at most once per rule, "
            "source resource and revision through deterministic firing ids. Returns fired "
            "results, duplicate counts and a truncated flag; 409 trigger_rules_disabled when "
            "off. Idempotent by Idempotency-Key."),
        "authority": (
            "Project access plus operator role (admin, human or configured operator principal "
            "id); 403 operator_required otherwise."),
        "side_effects": (
            "May create queued canonical tasks or private trigger_notice notifications, writes "
            "trigger_firing audit rows and advances the per-project trigger_cursor resource. "
            "Reads only the latest revision of each changed visible source row."),
        "retry_safety": (
            "Requires Idempotency-Key. Same-key replay returns the original tick report; a new "
            "key continues from the advanced cursors, and firing ids prevent duplicate effects "
            "for the same rule, source and revision."),
        "limits": (
            "Body limit 1-64 (default 8) further capped by policy max_firings_per_tick; 100 "
            "source rows scanned per rule per tick; at most 200 stored rules."),
    },
    "POST /v1/projects/{project_id}/trigger-rules:dry-run": {
        "summary": "Preview trigger rule matches",
        "description": (
            "Operator preview of matches for enabled trigger rules without applying actions, "
            "without writing trigger_firing rows and without advancing cursors. Planned entries "
            "report would_fire and target availability; 409 trigger_rules_disabled when policy "
            "is off. Accepts no body and no Idempotency-Key."),
        "read_only": True,
        "authority": (
            "Project access plus operator role (admin, human or configured operator principal "
            "id); 403 operator_required otherwise."),
        "side_effects": "No domain mutation intended.",
        "retry_safety": (
            "No Idempotency-Key is accepted. Repeated calls re-read current source rows and "
            "rules and may return different plans as revisions change."),
        "limits": "Same bounded scan as a tick; no actions are applied.",
    },
    "GET /v1/projects/{project_id}/trigger-firings": (
        "List trigger firings",
        "Return recent trigger_firing audit rows for a project whose source resource is still "
        "visible to the caller; limit defaults to 50 and is clamped to 1-200. Read-only audit "
        "view: a firing records what a rule attempted, not proof of an external effect."),
    "GET /v1/trigger-firings/{firing_id}": (
        "Read a trigger firing",
        "Return one trigger_firing audit row by id when the caller has project access and the "
        "source resource is still visible with the recorded kind; otherwise 404 not_found."),
    "GET /v1/projects/{project_id}/supervisor": (
        "Read floor supervisor status",
        "Read the opt-in floor supervisor policy state for the project: enabled, dispatch_limit, "
        "escalate_conversations and standup_reminders. last_report is included only for an "
        "operator principal when the project is in the configured project_ids. Read-only."),
    "POST /v1/projects/{project_id}/supervisor:tick": {
        "summary": "Run a floor supervisor tick",
        "description": (
            "Operator runs one bounded tick: dispatches tasks that are already queued with an "
            "explicit scheduling.assigned_agent_id to existing live runs through canonical "
            "dispatch_exact, optionally escalates overdue open conversation requests and "
            "optionally queues standup reminder tasks. Never starts runs. 409 "
            "supervisor_disabled when policy is off; 403 operator_required otherwise. "
            "Idempotent by Idempotency-Key."),
        "authority": (
            "Project access plus operator role (admin, human or configured operator principal "
            "id); 403 operator_required otherwise. Conversation escalation requires an admin "
            "because it represents the request sender; other operators record the refusal in "
            "conversation_skipped."),
        "side_effects": (
            "May dispatch existing queued tasks to existing live runs, create conversation "
            "escalations, and create queued standup reminder tasks. A refused dispatch is "
            "recorded in skipped and never retried inside the same tick."),
        "retry_safety": (
            "Requires Idempotency-Key. Same-key replay returns the original tick report without "
            "repeating dispatches, escalations or reminders."),
        "limits": (
            "dispatch_limit default 8 and max 64; conversations_limit 1-32 default 8; "
            "standup_limit 1-100 default 50; only assigned queued tasks are candidates."),
    },
    "GET /v1/projects/{project_id}/playbooks": (
        "List playbooks",
        "List visible project playbooks newest first with an optional status filter (draft, "
        "approved or archived); a disabled policy returns enabled false with an empty list. "
        "Read-only, bounded to 200 stored rows."),
    "GET /v1/projects/{project_id}/playbooks:suggest": {
        "summary": "Suggest playbooks for a query",
        "description": (
            "Read-only deterministic token-overlap ranking of approved project playbooks for "
            "the required q query text (at most 500 characters, no minimum length): lowercase "
            "[a-z0-9]{3,} tokens, a fixed stopword list removed, at most five results. An "
            "empty or stopword-only q is accepted and returns no suggestions. No semantic "
            "retrieval or model calls; a disabled policy returns enabled false with no "
            "suggestions. Accepts no Idempotency-Key."),
        "read_only": True,
        "authority": "Any authenticated principal with project access; visibility rules apply to the scanned playbooks.",
        "side_effects": "No domain mutation intended.",
        "retry_safety": (
            "No Idempotency-Key is accepted. Repeated calls rank current approved playbooks and "
            "return the same deterministic order for unchanged state."),
        "limits": "q at most 500 characters (no minimum; empty or stopword-only q returns no suggestions); query tokens capped at 64; at most 5 suggestions from 200 playbooks.",
    },
    "POST /v1/projects/{project_id}/playbooks": {
        "summary": "Create a draft playbook",
        "description": (
            "Admin or human operator creates a playbook draft with title 1-160, instructions "
            "1-8000, optional summary, up to 16 acceptance checks, required capabilities and "
            "suggested runtime. Drafts are never auto-approved. 409 playbooks_disabled when "
            "policy is off. Idempotent by Idempotency-Key."),
        "authority": (
            "Project access plus admin or human role; other roles answer 403 forbidden. A "
            "disabled policy answers 409 playbooks_disabled."),
        "side_effects": (
            "Creates one canonical playbook resource in draft status with command and event "
            "history; no task is created."),
        "retry_safety": (
            "Requires Idempotency-Key. Same-key replay returns the original draft; changed "
            "payload under the same key answers 409 idempotency_conflict."),
        "limits": (
            "At most 16 acceptance checks of 512 characters each, 32 unique required "
            "capabilities, summary 2000 characters, suggested_runtime 64 characters."),
    },
    "GET /v1/playbooks/{playbook_id}": (
        "Read a playbook",
        "Return one visible playbook with its content, status, revision and optional proposal "
        "metadata; 409 playbooks_disabled when the policy is off and 404 not_found when the "
        "caller cannot read it. Read-only."),
    "PATCH /v1/playbooks/{playbook_id}": {
        "summary": "Edit a playbook",
        "description": (
            "Admin or human operator edits playbook content with required expected_revision; "
            "any edit validates the combined result and resets status to draft, and archived "
            "playbooks answer 409 playbook_archived. 409 playbooks_disabled when policy is off. "
            "Idempotent by Idempotency-Key."),
        "authority": (
            "Project access plus admin or human operator role; other roles answer 403 "
            "forbidden."),
        "side_effects": (
            "Saves a new canonical playbook revision with the changed fields and resets status "
            "to draft; no task or trigger rule is modified."),
        "retry_safety": (
            "Requires Idempotency-Key and expected_revision. Same-key replay returns the "
            "original revision; a stale revision answers 412 revision_conflict."),
        "limits": "Same field bounds as playbook creation.",
    },
    "POST /v1/playbooks/{playbook_id}:approve": {
        "summary": "Approve a playbook",
        "description": (
            "Admin or human operator sets an open playbook status to approved with "
            "expected_revision so it can be applied, suggested or referenced by a trigger "
            "rule; archived playbooks cannot be re-approved (409 playbook_archived). "
            "Idempotent by Idempotency-Key."),
        "authority": (
            "Project access plus admin or human operator role; other roles answer 403 "
            "forbidden."),
        "side_effects": (
            "Saves a new canonical playbook revision with status approved; no task is created."),
        "retry_safety": (
            "Requires Idempotency-Key and expected_revision. Same-key replay returns the "
            "original view; a stale revision answers 412 revision_conflict."),
        "limits": "expected_revision at least 1.",
    },
    "POST /v1/playbooks/{playbook_id}:archive": {
        "summary": "Archive a playbook",
        "description": (
            "Admin or human operator sets a playbook status to archived with expected_revision; "
            "archived playbooks reject edits and apply requests with 409 playbook_archived. "
            "Idempotent by Idempotency-Key."),
        "authority": (
            "Project access plus admin or human operator role; other roles answer 403 "
            "forbidden."),
        "side_effects": (
            "Saves a new canonical playbook revision with status archived; existing tasks keep "
            "their pinned playbook reference."),
        "retry_safety": (
            "Requires Idempotency-Key and expected_revision. Same-key replay returns the "
            "original view; a stale revision answers 412 revision_conflict."),
        "limits": "expected_revision at least 1.",
    },
    "POST /v1/playbooks/{playbook_id}:apply": {
        "summary": "Apply an approved playbook to a task",
        "description": (
            "Admin or human operator creates an ordinary queued canonical task from an approved "
            "playbook at the exact expected_revision. Optional title overrides the task title "
            "(1-512 characters); optional assigned_agent_id must be a visible live project "
            "agent. The description is the instructions plus a markdown acceptance-check list "
            "and the task is pinned to the playbook id and revision. 409 playbook_not_approved, "
            "412 revision_conflict, 422 agent_unavailable. Idempotent by Idempotency-Key."),
        "authority": (
            "Project access plus admin or human operator role; other roles answer 403 "
            "forbidden."),
        "side_effects": (
            "Creates one queued canonical task with the playbook pin and required capabilities; "
            "does not edit the playbook and does not start a run."),
        "retry_safety": (
            "Requires Idempotency-Key plus expected_revision. Same-key replay returns the "
            "original task without creating another."),
        "limits": (
            "Task description capped at 65536 characters and title at 512; assigned agent must "
            "be live and not demo_ephemeral."),
    },
    "DELETE /v1/playbooks/{playbook_id}": {
        "summary": "Delete a playbook",
        "description": (
            "Admin or human operator tombstones a playbook with query expected_revision; tasks "
            "created from it keep their pinned playbook reference. 409 playbooks_disabled when "
            "policy is off. Idempotent by Idempotency-Key."),
        "authority": (
            "Project access plus admin or human operator role; other roles answer 403 "
            "forbidden."),
        "side_effects": (
            "Tombstones the canonical playbook resource with command and event history; "
            "existing tasks and drafts are not modified."),
        "retry_safety": (
            "Requires Idempotency-Key and expected_revision. Same-key replay returns the "
            "original receipt; a second delete answers 404."),
        "limits": "expected_revision at least 1.",
    },
    "GET /v1/projects/{project_id}/reflections": (
        "List reflection records",
        "List bounded reflection_record audit rows for decided verifications already processed "
        "by the opt-in reflection loop; a disabled policy returns enabled false with an empty "
        "list. Enabled responses include playbook_proposals, true only when the reflection policy "
        "playbooks toggle is true and a callable playbook_propose hook is wired. Read-only, "
        "limit 1-200 default 50."),
    "POST /v1/projects/{project_id}/reflections:tick": {
        "summary": "Run a reflection tick",
        "description": (
            "Administrator-only bounded tick that reads decided verification rows and writes at "
            "most one proposed agent-private memory per verification revision (pinned to the "
            "task) plus, when the reflection policy playbooks toggle is true and a callable "
            "playbook_propose hook is wired, one draft playbook "
            "for verified work. No model calls; never verifies a task or memory and never "
            "approves a playbook. 409 reflection_disabled when off; 403 operator_must_be_admin "
            "for non-admin operators. Idempotent by Idempotency-Key."),
        "authority": (
            "Project access then administrator role required; human or configured operators "
            "answer 403 operator_must_be_admin and other roles answer 403 operator_required."),
        "side_effects": (
            "Creates proposed agent-private memory proposals, optional draft playbooks through "
            "the injected hook, and reflection_record audit rows; scans at most 200 "
            "verifications and caps created records per tick."),
        "retry_safety": (
            "Requires Idempotency-Key. Same-key replay returns the original report; already "
            "recorded verification revisions are skipped by deterministic record ids."),
        "limits": (
            "max_proposals_per_tick default 8 and body limit 1-64; reflection text bounded to "
            "4000 UTF-8 bytes; at most 16 checks, corrections, risks and blockers rendered."),
    },
    "POST /v1/projects/{project_id}/intake:draft": {
        "summary": "Draft a task from project text",
        "description": (
            "Admin or human operator requests a deterministic extractive task draft from one "
            "visible board post, standup update or taskboard task at an exact revision. Writes "
            "nothing and runs no model; the draft note states that no task was created. 409 "
            "intake_disabled when off, 409 stale_source on revision drift, 404 not_found for "
            "invisible or mismatched sources. Accepts no Idempotency-Key."),
        "read_only": True,
        "authority": (
            "Project access plus admin or human operator role; other roles answer 403 "
            "forbidden."),
        "side_effects": "No domain mutation intended.",
        "retry_safety": (
            "No Idempotency-Key is accepted. Repeated calls re-read the source revision and "
            "answer 409 stale_source after the source changes."),
        "limits": "Draft title capped at 120 characters and description at 4000 characters.",
    },
    "POST /v1/projects/{project_id}/intake:create-task": {
        "summary": "Create a task from an intake source",
        "description": (
            "Admin or human operator creates an explicit queued task from a visible board post, "
            "standup update or taskboard task. The request carries expected_source_revision "
            "matching the source revision and the task pins intake source kind, id and "
            "revision. Validates title, scope references and an optional live assigned agent; "
            "409 intake_disabled, 409 stale_source, 422 invalid_request or agent_unavailable. "
            "Idempotent by Idempotency-Key."),
        "authority": (
            "Project access plus admin or human operator role; other roles answer 403 "
            "forbidden."),
        "side_effects": (
            "Creates one queued canonical task with an intake pin and command and event "
            "history; nothing is created automatically by drafting or by source updates."),
        "retry_safety": (
            "Requires Idempotency-Key. Same-key replay returns the original task without "
            "creating another; a changed payload answers 409 idempotency_conflict."),
        "limits": (
            "Title 1-512 characters, description up to 65536 characters, up to 32 scope ids "
            "and 32 required capabilities."),
    },
    "GET /v1/projects/{project_id}/timers/{timer_id}/digest": {
        "summary": "Read a timer fire digest",
        "description": (
            "Read-only digest of recent timer_fire rows for one timer in the path project, "
            "newest first, with per-fire task statuses. execution_status is included only when "
            "the task's canonical execution checkpoint carries a non-empty status, otherwise "
            "the field is omitted. Reports truncated when the 200-fire scan, the limit or the "
            "50-task per-fire cap clips results. limit defaults to 20 and accepts 1-50. Accepts "
            "no Idempotency-Key."),
        "read_only": True,
        "authority": (
            "Project access; the timer must exist in the path project or the route answers 404 "
            "not_found. Visibility rules apply to each reported task."),
        "side_effects": "No domain mutation intended.",
        "retry_safety": (
            "No Idempotency-Key is accepted. Repeated calls re-read current fires and task "
            "statuses."),
        "limits": "limit 1-50 default 20; newest 200 project fire rows scanned; at most 50 tasks per fire.",
    },
    "GET /v1/projects/{project_id}/memory-steward:suggestions": {
        "summary": "List advisory duplicate memory clusters",
        "description": (
            "Admin or human operator reads advisory duplicate-wording clusters for visible "
            "verified memories using lowercase [a-z0-9]{4,} token Jaccard overlap at or above "
            "threshold (0.1-1.0, default 0.5) with limit 1-50 (default 20). Authority is "
            "checked before the disabled shape: non-members 404, non-operators 403, "
            "out-of-range bounds 422. A disabled policy returns enabled false with no clusters. "
            "Read-only; never merges, disputes, verifies or invalidates memory. Accepts no "
            "Idempotency-Key."),
        "read_only": True,
        "authority": (
            "Project membership then admin or human operator role; other roles answer 403 "
            "forbidden before the disabled policy is disclosed."),
        "side_effects": "No domain mutation intended.",
        "retry_safety": (
            "No Idempotency-Key is accepted. Repeated calls re-read current verified memories; "
            "nothing is stored."),
        "limits": (
            "At most 500 visible verified memories per call; clusters capped at limit and "
            "shared token names capped at 32."),
    },
    "POST /v1/verifications/{verification_id}:recuse": {
        "summary": "Recuse an assigned reviewer",
        "description": (
            "Administrator or an assigned reviewer agent records a recusal with expected_revision: "
            "the verification_decided check runs first; "
            "the reviewer is the optional reviewer_agent_id when supplied (must be assigned, else "
            "409 reviewer_not_assigned), else the caller's own agent when assigned, else the single "
            "assigned reviewer; with several assigned reviewers and no explicit id an administrator "
            "answers 422 reviewer_agent_id_required. The recusal appends the reviewer agent id to "
            "recused_reviewer_agent_ids (at most 16 unique ids), removes that reviewer from "
            "assigned_reviewer_agent_ids, moves reviewer_agent_id to the next assigned reviewer and "
            "clears assignment when the primary changes or none remain, withdraws only that "
            "reviewer's own review_votes entries, and prevents later reassignment (409 "
            "reviewer_recused). 409 reviewer_not_assigned, 409 verification_decided, 412 "
            "revision_conflict, 422 recusal_limit_reached, 403 forbidden. Idempotent by "
            "Idempotency-Key."),
        "authority": (
            "Administrator or an assigned reviewer agent for that verification; other principals "
            "answer 403 forbidden. Project visibility applies."),
        "side_effects": (
            "Updates the canonical verification record: records the recusal, removes the reviewer "
            "from the assignment list, withdraws that reviewer's votes and appends command and event "
            "history; task, checks, other reviewers' votes and decision state are unchanged unless "
            "the primary reviewer moves."),
        "retry_safety": (
            "Requires Idempotency-Key and expected_revision. Same-key replay returns the original "
            "verification view; a stale revision answers 412 revision_conflict."),
        "limits": "At most 16 unique recused reviewer agent ids per verification.",
    },
    "GET /v1/projects/{project_id}/reviewer-stats": {
        "summary": "Read reviewer workload statistics",
        "description": (
            "Admin or human operator reads per-reviewer verification workload counts: assigned "
            "total plus pending, verified, rejected and needs_corrections buckets over up to "
            "1000 recent visible project verifications, newest first. truncated is true when "
            "the scan clipped. Read-only counts only, no score, ranking or model output; other "
            "roles answer 403 review_operator_required. Accepts no Idempotency-Key."),
        "read_only": True,
        "authority": (
            "Project access plus admin or human operator role; other roles answer 403 "
            "review_operator_required."),
        "side_effects": "No domain mutation intended.",
        "retry_safety": (
            "No Idempotency-Key is accepted. Repeated calls re-scan current visible "
            "verifications."),
        "limits": "At most 1000 visible verifications counted (up to 4000 raw rows scanned).",
    },
}
