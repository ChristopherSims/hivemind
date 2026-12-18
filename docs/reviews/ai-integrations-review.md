# AI integrations improvement review

Reviewed at commit `13d6861` on 2026-12-18. Method: static inspection plus targeted offline pytest runs. No model provider calls, no paid services, no network calls, no git operations, no spec export.

## Scope and method

This review covers Hivemind's AI and agent integration surfaces: the hook/extension adapters and harness registry, the stdio and streamable HTTP MCP facades, worker and vendor runtimes, protocol runtimes (A2A/ACP), worker provisioning and budgets, the Python and TypeScript SDKs, embeddings and retrieval, the memory pipeline and provider adapters, context assembly, the persistent worker and task execution, goals, coordination policy, capability routing, structured handoffs, timers, standup, Workfloor chat, and telemetry.

Method:

- Read `AGENTS.md`, `README.md`, and the docs listed by the author brief, then traced documented claims to code (`hivemind/*.py`, `hivemind/harness/*.py`, `adapters/`, `sdk/`, `examples/`), route registrations, and tests.
- Counted adapter directories and MCP tools programmatically rather than trusting badges or tables.
- Ran three targeted offline pytest files, a read-only test collection, and two read-only Python probes (listed in the Evidence index). The full offline pytest suite (roughly 14 minutes) was not run. `tests/test_conformance.py` and `scripts/export_schemas.py` were not run because they rewrite `spec/` files. Dashboard Playwright, Android, Docker, and live vendor/model sessions were not run.
- Anything not confirmed by a file read or a real command is labelled "not verified".

Observed counts and discrepancies that frame the review:

- `adapters/` contains 13 directories: 12 registered harness adapters plus `adapters/vscode`, an ACP v1 client/editor extension with no harness id (`hivemind/harness/registry.py:618-643`, `docs/adapters.md:1013-1023`). The README badge of 12 harness adapters matches the registry (`README.md:9`), while the README FAQ harness list omits VS Code (`README.md:236-241`).
- The main MCP server registers 48 tools (verified with `server.list_tools()`), while `docs/MCP.md:41` states 47. The worker MCP server registers 9 tools (`hivemind/worker_mcp.py:6-10`), while two docs describe eight.
- No Blocker finding was identified. Findings are contract drift, safety hardening, capability gaps, and observability/eval gaps, not broken authorization.

### Integration inventory

| Surface | Primary code paths | Public entry points | Documented location | Verified status |
| --- | --- | --- | --- | --- |
| Hook guard and capture | `hivemind/hooks.py`, `hivemind/harness/{registry,dialects,tools}.py` | `python -m hivemind.hooks --config <json> [--harness <id>]` | `docs/adapters.md:211-239` | Verified in code and tests (`tests/test_harness_hooks.py`, `test_harness_dialects.py`, `test_adapters.py`) |
| Harness adapters (12 ids) | `adapters/<id>/` | hook/extension/plugin templates | `docs/adapters.md:241-948` | Verified by template/dialect/asset tests; live validation only `droid` 0.233.0 and `oh_my_pi` 18.3.2; other 10 "contract only" or "docs checked" (live host not verified) |
| VS Code ACP extension | `adapters/vscode/` | extension commands, `acp-client.js` | `docs/adapters.md:1013-1030`, `adapters/vscode/README.md` | Node test file exists (12 cases); not run here. GUI host not verified |
| Capture daemon | `hivemind/capture_daemon.py` | `python -m hivemind.capture_daemon --config` | `docs/adapters.md:98-115` | Verified by test (spool drain via `tests/test_adapters.py`) |
| MCP stdio main | `hivemind/mcp.py` | `python -m hivemind.mcp`, `HIVEMIND_CONFIG` | `docs/MCP.md` | Verified in code and resources/described-tool tests; 48 tools observed |
| MCP stdio worker | `hivemind/worker_mcp.py` | `python -m hivemind.worker_mcp` | `docs/MCP.md:111-127` | Verified in code and registration tests; 9 tools observed |
| MCP streamable HTTP | `hivemind/mcp_http.py` | `python -m hivemind.mcp_http`, `HIVEMIND_MCP_*` env | `docs/containers.md:227-229,381`; absent from `docs/MCP.md` | Verified in code and `tests/test_mcp_http.py`; no transport auth; gap (AI-05) |
| Worker provisioning | `worker_provisioning.py`, `worker_supervisor.py`, `worker_permissions.py` | `/v1/projects/{id}/workers`, `workers:defaults`, `workers/{id}:start/:stop` | `docs/worker-provisioning.md` | Verified by tests; native containment Windows-only, non-Windows fails closed (documented) |
| Worker MCP registration | `worker_mcp_registration.py`, `messaging_concurrency.py` | auto-registration at session open | `docs/MCP.md:131-150` | Verified by tests (Factory contract doubles, OMP host receipts) |
| Protocol runtimes | `protocol_runtimes.py`, `runtime_registry.py` | `a2a_runtime`, `acp_runtime` | `docs/protocol-runtimes.md` | Verified in code and `tests/test_protocol_runtimes.py`; live remote/ACP not verified |
| Vendor runtimes / recovery | `vendor_runtimes.py`, `vendor_recovery.py`, `vendor_gateway.py`, `os_isolation.py` | `factory`, `oh_my_pi`, gateway socket | `docs/agent-integrations.md`, `docs/os-isolation.md` | Verified by tests; live limited by `docs/validation.md:60-115`; sandboxed live turns not verified |
| Task budgets | `task_budgets.py`, `worker_budget_governance.py`, `vendor_budget_adapters.py` | `/v1/projects/{id}/budgets...` | `docs/task-budgets.md`, `docs/vendor-budget-adapters.md` | Verified by tests; stock runtimes lack the governance contract (gap AI-04) |
| Memory pipeline | `memory_pipeline.py`, `model_wiring.py` | `/v1/memory-pipeline:*`, MCP `hivemind_memory_pipeline` | `docs/memory-pipeline.md` | Verified by `tests/test_memory_pipeline.py`; model extractor injected only |
| Memory lifecycle automation | `memory_lifecycle_automation.py` | detached compute routes | `docs/memory-lifecycle-automation.md` | Verified by tests; doc claim about spec regeneration is stale (AI-07) |
| Memory providers | `memory_provider_sync.py`, `memory_adapters.py` | `/v1/projects/{id}/memory-providers:*` | `docs/memory-provider-integration.md` | Verified by tests with recording/in-memory ports; live provider SDK not verified |
| Embeddings | `embedding_client.py`, `embedding_service.py`, `indexes.py` | `embed` mode `/documents`, `/query` | `docs/containers.md` | Verified by `tests/test_embedding_client.py`, `test_embedding_service.py` |
| Retrieval runtime / benchmark | `retrieval_runtime.py`, `retrieval_benchmark.py` | `/v1/retrieval:search-page`, tokenizer registry | `docs/scalable-retrieval.md` | Verified by tests; quality eval covers retrieval only (AI-12) |
| Context assembly | `context_assembly.py` | `POST /v1/context:assemble` | `docs/agent-context.md` | Verified by `tests/test_context_assembly.py`; hook usage gap (AI-01) |
| Agent worker | `agent_worker.py`, `agent_session.py` | `hivemind worker` CLI | `docs/agent-worker.md` | Verified by `tests/test_agent_worker.py`; loop retry gap (AI-13) |
| Scheduling / task execution | `scheduling.py`, `agent_worker.py`, `task_budgets.py` | `/v1/task-plans`, `tasks:dispatch`, `tasks/{id}:start/:checkpoint` | `docs/task-scheduling.md`, `docs/agent-task-execution.md` | Verified by tests |
| Goals | `goal_orchestration.py`, `goal_board.py` | `/v1/goals`, `:revise`, `:tick`, `:propose`, `goal-board` | `docs/goal-orchestration.md` | Verified by tests; background runner wired via `model_wiring.py:232-240` |
| Coordination / routing | `coordination_policy.py`, `capability_routing.py` | policy records, `routing:query`, `routing:dispatch` | `docs/coordination-policy.md`, `docs/capability-routing.md` | Verified by tests |
| Nexus delegation | `nexus_delegation.py` | `/v1/nexus-grants` | `docs/scoped-nexus-and-integrations.md` | Verified by `tests/test_nexus_delegation.py` |
| Structured handoffs | `structured_handoffs.py` | `/v1/structured-handoffs` | `docs/structured-handoffs.md` | Verified by `tests/test_structured_handoffs.py` |
| Timers / standup / chat | `timers.py`, `standup.py`, `workfloor_chat.py`, `mention_feedback.py` | `/v1/.../timers`, `standups`, `workfloor-messages` | `docs/timers.md`, `docs/taskboard-whiteboard-standup.md`, `docs/dashboard-live-studio.md` | Verified by tests; absent from MCP and partly from SDKs (AI-03, AI-10) |
| Telemetry / metrics | `telemetry.py`, `metrics.py` | `GET /metrics`, `/v1/projects/{id}/telemetry[:export]` | `docs/telemetry.md` | Verified by `tests/test_telemetry.py`; span coverage gap (AI-11) |
| SDKs and discovery | `hivemind/sdk.py`, `sdk/typescript/src/index.ts`, `tool_context.py`, `usage_guide.py` | `Client`, `Hivemind`, `/v1/tool-context`, `/v1/usage` | `docs/agent-tool-context.md`, `docs/usage-guide.md` | Python verified by tests; TypeScript has typecheck script only, no tests (not verified runtime) |

### Architecture map

```text
External harnesses/editors (Claude Code, Codex, Cursor, Copilot, Cline, Pi, OpenCode,
DeepSeek Harness, Hermes, Antigravity, Factory Droid, Oh My Pi, VS Code)
  | native hook/extension/plugin payloads
  v
adapters/<harness>/ + adapters/vscode/         thin transports, no policy logic
  | stdin JSON -> exit 0 context / exit 2 deny
  v
hivemind/hooks.py <-> hivemind/harness/{registry,dialects,tools}.py
  |-- scope/permit/control checks, session note (context_assembly.py)
  |-- redacted event spool -> hivemind/capture_daemon.py -> POST /v1/events
  v
hivemind/sdk.py Client ---> HTTP /v1 (hivemind/api.py + capability modules)
  ^                            |
  | MCP facades                v
  | hivemind/mcp.py (48)     hivemind/service.py + hivemind/storage.py (SQLite,
  | hivemind/worker_mcp.py   revisions, commands, events, idempotency)
  | hivemind/mcp_http.py        |-- retrieval: indexes.py, retrieval_runtime.py
  |                            |-- context: context_assembly.py
  |                            |-- memory: memory_pipeline.py,
  |                            |   memory_lifecycle_automation.py,
  |                            |   memory_provider_sync.py, memory_adapters.py
  |                            |-- tasks: scheduling.py, agent_worker.py,
  |                            |   task_budgets.py, worker_provisioning.py
  |                            |-- coordination: goal_orchestration.py,
  |                            |   coordination_policy.py, capability_routing.py,
  |                            |   structured_handoffs.py, nexus_delegation.py
  |                            |-- timers.py, standup.py, workfloor_chat.py
  |                            |-- telemetry.py (OTLP), metrics.py (Prometheus)
  v
Workfloor dashboard (dashboard/src/Workfloor.tsx) and Android client

Managed worker path (opt-in):
hivemind worker (cli.py) -> agent_worker.py -> runtime_registry.py
  -> vendor_runtimes.py (factory | oh_my_pi) -> vendor SDK/RPC -> model provider
  -> protocol_runtimes.py (a2a | acp)         -> remote agent / stdio ACP agent
  -> vendor_recovery.py (canonical revalidation, private state, holds)
  -> vendor_budget_adapters.py (helpers only; not bound to stock runtimes)
Linux strict isolation only: os_isolation.py + vendor_gateway.py (origin allowlist)
```

## Scorecard

Scores are 1 (weak) to 5 (strong), judged against the documented trust model and the observed code and tests. Average: 3.6 of 5.

| Criterion | Score | Evidence |
| --- | --- | --- |
| Adapter coverage and setup clarity | 4 | 12 registered harness ids plus an ACP client extension; strong template/dialect/asset tests; per-harness install docs and honest "contract only" labels (`docs/adapters.md:241-265`). Deductions: only 2 of 12 live validated; context delivery mis-declared (AI-02); onboarding script covers 2 harnesses (AI-09). |
| MCP and tool surface quality | 3 | 48 annotated tools, 7 authorized resource templates, digest-fenced generic operation tools, read-only worker catalog (`docs/MCP.md:39-127`). Deductions: no timers/standups/goals/budgets/chat tools (AI-03); catalog counts drift with no pinning test (AI-06); HTTP transport unguarded and undocumented in MCP guide (AI-05); action-string multiplexing/annotations (AI-16). |
| Protocol/runtime breadth and safety | 4 | Factory, OMP, A2A v1, ACP v1 all explicit opt-in and fail closed; redirect/proxy and sandbox refusals tested (`docs/protocol-runtimes.md:106-148`, `tests/test_protocol_runtimes.py`). Deductions: pause/resume unsupported on A2A/ACP; Windows containment only; no live sandboxed sessions. |
| SDK and developer experience | 3 | Python client (127 methods) and TypeScript client (about 100 methods) cover most surfaces; `/v1/tool-context` and `/v1/usage` give operation-level contracts (`tests/test_tool_context.py`). Deductions: timers/standups/chat/telemetry facades missing (AI-10); TS has no tests and version/engine skew. |
| Memory and retrieval pipeline | 4 | Governed versions/evidence, human-only verification, opt-in extraction pipeline, provider mirrors with owned-withdrawal and holds, scalable read-only-connection retrieval (`tests/test_memory_pipeline.py`, `test_memory_provider_sync.py`). Deductions: no extraction/assembly quality eval (AI-12); pipeline rows unpruned (documented). |
| Context assembly and token budgeting | 4 | Deterministic ranking, SQL candidate scan beyond recent 1000, envelope-inclusive exact counter with labeled fallback, 422/503 failure modes (`docs/agent-context.md:27-92`). Deduction: the hook note ignores the token budget and discards the assembled packet (AI-01). |
| Worker/task execution reliability and observability | 3 | Durable execution fences, journals, recovery, supervisor, cooperative controls, unknown-effect holds (`docs/agent-worker.md`, `tests/test_agent_worker.py`). Deductions: stock runtimes cannot satisfy budget governance (AI-04); fixed-cadence retry with no backoff/metric (AI-13); thin worker telemetry (AI-11). |
| Multi-agent orchestration | 4 | Goals compile to canonical task DAGs; Nexus grants are sticky fail-closed; coordination policy, capability routing, structured handoffs, timers all on canonical state (`docs/goal-orchestration.md`, `docs/structured-handoffs.md`). Deductions: planning provider opt-in only; MCP exposure gaps (AI-03); provider/dead-letter behavior not live-exercised. |

## Strengths

- Strong server-side authority boundary: MCP tools, descriptions, hook payloads, and adapter config are never authority; every call goes through the authenticated API (`docs/MCP.md:168-177`, `hivemind/mcp.py:59-110`).
- Fail-closed hook bridge with a generic deny line, no allow/approve decisions, and per-harness dialects tested against golden payloads (`hivemind/hooks.py:16-22`, `tests/test_harness_dialects.py:27-120`).
- Honest capability labelling: "contract only" versus "docs checked" versus live validation, VERIFY items per harness, and explicit limits sections (`docs/adapters.md:241-265`, `docs/adapters.md:971-1011`).
- Context assembly is well bounded: exact token counter with labeled fallback, envelope-inclusive measurement, SQL scan visibility pushdown, deterministic ordering, omission reasons (`docs/agent-context.md:27-116`).
- Memory governance is conservative: proposals never verify, human-only decisions, evidence revision pinning, recursive validity checks, stale source redaction (`docs/memory-lifecycle.md:8-66`, `hivemind/context_assembly.py:627-680`).
- Worker execution is fenced and recoverable rather than blindly retried; unknown effects hold and block restart (`docs/agent-worker.md:47-88`, `docs/agent-integrations.md:90-108`).
- Protocol runtimes (A2A/ACP) are unusually careful: pinned versions, exact endpoint matching, no proxy/redirects, bounded SSE/frames, permission denial fail-closed (`docs/protocol-runtimes.md:15-66,106-148`).
- Discovery surfaces are concrete: `/v1/tool-context` per operation with purpose/authority/side effects/retry safety, `/v1/usage`, and OpenAPI parity tests (`docs/agent-tool-context.md`, `tests/test_tool_context.py`).
- Adapter asset hygiene is enforced by tests: placeholders, no secrets or local paths, no em/en dashes in owned assets (`tests/test_harness_templates.py:65-170`).
- Telemetry content policy is strict: allowlisted identifiers only, no prompts or paths, bounded durable queue, loopback-by-default export off (`docs/telemetry.md`, `hivemind/telemetry.py:43-45,106-146`).

## Findings

Each finding lists severity (Blocker/Major/Minor/Polish), evidence paths and lines, problem, concrete improvement, effort (S/M/L), risk/tradeoff, and a verification idea.

**AI-01 (Major)** Hook session context discards the assembled packet and is char-bounded.
- Evidence: `hivemind/context_assembly.py:944-952` (full `ContextQuery` with `token_budget` default 3200), `:958-1007` (only `work_claim` and `task` items are read from `packet`), `:1010-1028` (extra `tasks/{id}` and `blocked-status` GETs), `:1029-1031` (`max_text_chars=3500` truncation); `hivemind/hooks.py:352-366` (called on each pre-tool event for a bound task).
- Problem: Every pre-tool-boundary hook runs `POST /v1/context:assemble`, which scans up to the configured 20k rows per kind, then drops ranked memory/board/artifact evidence; the returned note is bounded by characters, not by the token budget sent to the server, and grows after assembly with teammate, gate, and instruction lines. This adds per-tool latency inside a 20 s host hook timeout for content that is not injected.
- Improvement: either render the packet's top ranked items inside the note (with trust labels and the same evidence notice) and clamp the final note with the token counter, or replace the call with a dedicated cheap brief endpoint returning only assignment/claim/task/blocker facts. Consider a short-lived cache keyed on run/task/revision. Keep the untrusted-evidence label.
- Effort: M. Risk: injected context changes; must not imply authority or exceed the host payload contract. Verify: `tests/test_context_assembly.py`, `tests/test_recommendations.py` (`pytest ... -q`).

**AI-02 (Major)** Registry advertises context delivery that shipped adapters discard.
- Evidence: `hivemind/harness/registry.py:514-516` (Pi: `context_events={"pre"}`, `raw_context`), `:554-556` (DeepSeek Harness: `claude_hook_specific`), `:574-576` (Hermes: `hermes_context`); `hivemind/hooks.py:427-440` (wraps and emits); `adapters/pi/hivemind.ts:100-109` (returns `undefined` on success, ignores `additionalContext`); `adapters/hermes/plugin/__init__.py:92-96` (returns `None` unless blocked, ignores `context`); `adapters/deepseek_harness/cordis-plugin.ts:102-112` (only checks deny/block); `docs/adapters.md:459` and `docs/adapters.md:966-969` (states Pi and the Hermes shell route do not deliver context).
- Problem: For these harnesses the bridge still computes the context note (and the assemble/ledger/task/blocked calls) and emits a host-shaped payload that the shipped adapter throws away; the registry flags assert context delivery that the documented behavior denies. `oh_my_pi` returns the raw bridge reply to the host; whether that host consumes `additionalContext` is not verified in this repository.
- Improvement: set `context_events=set()` and `output_format="none"` for Pi, Hermes, and DeepSeek Harness until an adapter forwards context (or add forwarding in those adapters and document it). Update harness tests and `docs/adapters.md`.
- Effort: S. Risk: low; users of these harnesses were not receiving the note per the docs. Verify: `tests/test_harness_hooks.py`, `tests/test_harness_registry.py`, `tests/test_harness_dialects.py`.

**AI-03 (Major)** MCP surface misses newer agent-facing operations.
- Evidence: `hivemind/mcp.py:39-525` (48 tools; none for timers, standups, goals, budgets, mention feedback, Workfloor chat); `hivemind/worker_mcp.py:6-10` (nine read-only tools, no timers/standups/goals); routes exist at `hivemind/timers.py:676-779`, `hivemind/standup.py:360-453`, `hivemind/goal_orchestration.py:999-1030`; budget HTTP surface per `docs/task-budgets.md:109-120`.
- Problem: An MCP-only harness (the documented coordination path, `docs/MCP.md:129-159`) cannot list or create timers, read/post standups, list or tick goals, read task budgets, or read Workfloor chatter unless the operator allowlists each operation for `hivemind_execute_operation` (`docs/MCP.md:74-77`).
- Improvement: add typed MCP tools with exact read/write annotations for timers (list/create/fire), standups (list/post), goals (list/get/tick), budgets (get), and workfloor messages (read); extend the read-only worker catalog and its pinned contract test; add `hivemind://` read-only resources for goals/timers/standups.
- Effort: M. Risk: tool catalog growth and allowlist churn; keep worker catalog explicit and versioned. Verify: `tests/test_mcp_resources.py`, `tests/test_worker_mcp_registration.py`, `tests/test_timers.py`, `tests/test_standup.py`, `tests/test_goal_orchestration.py`.

**AI-04 (Major)** Task budgets cannot execute on any stock runtime.
- Evidence: `hivemind/worker_budget_governance.py:55-58` (`budget_runtime_unsupported` when `prepare_budgeted_turn` is missing), `:60-68` (`budget_capability_missing`); `hivemind/agent_worker.py:708-711` (governance is auto-installed when `execution.budget_required`); `hivemind/vendor_runtimes.py:537` and `:855` plus `hivemind/protocol_runtimes.py:389,742` (no runtime class defines `prepare_budgeted_turn`; verified `hasattr` False for all four); `hivemind/vendor_budget_adapters.py:409-427` (helpers exist, unbound); `docs/vendor-budget-adapters.md:1-4` (deferred); `docs/task-budgets.md:66-80`.
- Problem: A budgeted managed task on Factory, OMP, ACP, or A2A stops the worker before any turn with `budget_runtime_unsupported`. The budget feature is effectively test-only, and the failure mode stops the worker loop instead of failing just the task.
- Improvement: (a) add an explicit advisory budget mode (governed elapsed time plus operator-priced or reported tokens; settles as untrusted; halts on overrun; never claims a hard output cap) selectable per budget and labelled in API/dashboard; (b) keep hard mode fail-closed; (c) scope capability refusal to the task (failed checkpoint with a clear summary) instead of stopping the worker; (d) attach the existing helpers only for an attested vendor surface.
- Effort: L. Risk: honesty around enforcement; the budget schema needs an explicit enforcement field and docs must state advisory limits. Verify: `tests/test_worker_budget_governance.py`, `tests/test_task_budgets.py`, `tests/test_agent_worker.py`.

**AI-05 (Major)** Streamable HTTP MCP transport has no guard beyond its default and is missing from the MCP guide.
- Evidence: `hivemind/mcp_http.py:1-7` (no transport authentication), `:20` (`HIVEMIND_MCP_HOST` accepted with no validation); `hivemind/cli.py:94-110` (loopback/warning helper exists for `serve`, unused here); `docs/containers.md:227-229,381` (documents `-e HIVEMIND_MCP_HOST=0.0.0.0` in the container example); `docs/MCP.md` (grep finds no mention of `mcp_http`, streamable HTTP, port 8766, or the env vars); `tests/test_mcp_http.py:9-30` (only env parsing).
- Problem: A peer that can reach a non-loopback `mcp-http` port can invoke all 48 tools using the credential file's bearer token; nothing refuses or warns, unlike `serve`. The MCP guide never mentions this transport or its trust posture.
- Improvement: refuse non-loopback binds unless an explicit boolean opt-in (for example `HIVEMIND_MCP_ALLOW_REMOTE=1`) is set, warn when binding non-loopback, add an "HTTP transport" section to `docs/MCP.md` (env vars, no auth, loopback), and extend `tests/test_mcp_http.py` to cover refusal/opt-in and warning.
- Effort: S. Risk: container docs must pass the opt-in; no authority widening. Verify: `tests/test_mcp_http.py`.

**AI-06 (Minor)** MCP catalog and worker tool counts drift between code and docs.
- Evidence: `docs/MCP.md:41` ("47 tools"), `docs/MCP.md:59` (task tools table omits `hivemind_wait_unblocked`), `docs/MCP.md:113-120` ("nine read-only tools" followed by 8 names), `docs/worker-provisioning.md:326-334` ("nine-tool catalog" then "The eight tools"); `hivemind/mcp.py:437-445` (`hivemind_wait_unblocked` exists; 48 tools observed via `list_tools`), `hivemind/worker_mcp.py:6-10` (9 names); `tests/test_mcp_resources.py:103-107` (asserts only `>= 10` tools).
- Problem: No test pins either catalog, so drift is invisible; consumers sizing contexts or building allowlists rely on these lists.
- Improvement: correct both docs and add pinned sorted-name tests for the main server and worker `TOOLS` (explicit intentional-update diff).
- Effort: S. Risk: none. Verify: `tests/test_mcp_resources.py`, `tests/test_worker_mcp_registration.py`.

**AI-07 (Minor)** Stale wiring claims in runtime-lifecycle and memory-pipeline docs.
- Evidence: `docs/runtime-lifecycle.md:5-8` ("The parent wires `install(...)` explicitly; nothing is registered implicitly") versus `hivemind/capabilities.py:8` (`runtime_lifecycle` in `FEATURE_MODULES`) and `hivemind/runtime_lifecycle.py:996-1031` (routes at `/v1/runtime:reconcile`, `/v1/runtime:state`); `docs/memory-pipeline.md:296-300,315-324` ("only include these routes and models after the integrator wires `install(...)`... Regenerate") versus `hivemind/capabilities.py:7` and `spec/openapi.json` (contains `memory-pipeline` operations).
- Problem: Implementers may skip registration or think the spec is stale when the routes are already default-installed by `create_app`.
- Improvement: update both docs to describe default installation and `capability_options` overrides; keep regeneration notes only for future contract changes.
- Effort: S. Risk: none. Verify: doc grep; `tests/test_tool_context.py` still passes.

**AI-08 (Minor)** `docs/limitations.md` interoperability bullet is stale.
- Evidence: `docs/limitations.md:134-137` (says A2A, Agent Client Protocol, OpenTelemetry export, vendor-hosted session control, and other memory product adapters "have not been implemented") versus `hivemind/protocol_runtimes.py:1-20`, `hivemind/telemetry.py:1-6`, `hivemind/runtime_lifecycle.py:1-25`, `hivemind/memory_adapters.py:1-6`, `hivemind/memory_provider_sync.py:1-20`, `hivemind/capabilities.py:4-52`, `docs/protocol-runtimes.md`, `docs/telemetry.md`, `docs/memory-provider-integration.md`.
- Problem: The milestone-boundaries document contradicts the current feature set and undersells implemented surfaces with real tests.
- Improvement: rewrite the bullet to list implemented local/contract-tested surfaces with their actual limits (no live host/provider validation, no cross-machine transport, sandbox scope).
- Effort: S. Risk: none. Verify: manual doc review.

**AI-09 (Minor)** Onboarding script and README do not cover the newer harness ids.
- Evidence: `examples/connect.py:13` (`choices=["droid", "oh-my-pi"]`), `:22-27` (`POST /v1/agents` with the legacy `runtime` field); `README.md:125-131` ("Connect agents" step 2 sends every user to `examples/connect.py`); `README.md:236-241` (FAQ harness list omits VS Code); `docs/adapters.md:33-38` (canonical snake_case harness ids), `:75-77` (legacy aliases), `:82-96` (bindings are created by the hook session, not by this script).
- Problem: Users of the ten newer harnesses cannot follow the documented onboarding path; `oh-my-pi` is a legacy alias while canonical ids are rejected by the script.
- Improvement: accept canonical harness ids (send them unchanged), optionally add `--harness`, print next steps for credentials and hooks, mention `adapters/vscode` in the README FAQ, and add a small invocation test or `--help` fixture.
- Effort: S. Risk: none (`AgentCreate.runtime` is a free bounded string, `hivemind/models.py:114-122`). Verify: run against a temp store; ruff on `examples`.

**AI-10 (Minor)** SDK parity gaps and TypeScript SDK quality.
- Evidence: `hivemind/sdk.py` (no timer, standup, Workfloor chat, mention feedback, telemetry, or memory-pipeline suggestions/status helpers) versus `hivemind/timers.py:676-779`, `hivemind/standup.py:360-453`, `hivemind/workfloor_chat.py:1-43`, `hivemind/telemetry.py:225-252`; `sdk/typescript/src/index.ts:467-519,525-610` (goals/budgets/verification present; no timers/standups/chat/telemetry); `sdk/typescript/package.json:2-3` (version 0.1.0 versus `VERSION` 0.1.5), `:15-17` (Node `>=20` versus `README.md:55` Node.js 22+), `:26-28` (only `typecheck`; `find sdk -type f` shows no test files).
- Problem: Developers get uneven coverage; the TypeScript client has no runtime tests and visible version/engine skew.
- Improvement: add the missing facades in both SDKs, add a `node --test` suite mirroring `tests/test_sdk.py` URL/key assertions, align version and engines.
- Effort: M. Risk: low. Verify: `tests/test_sdk.py`, `tests/test_sdk_feature_facades.py`, plus `npx tsc --noEmit --strict src/index.ts` (not run here).

**AI-11 (Minor)** Telemetry lacks model/usage attributes and spans for worker, dispatch, retrieval, assembly, and pipeline paths.
- Evidence: `hivemind/telemetry.py:43-44` (allowlisted `gen_ai.*` attributes), `:106-124` (attribute filter), `:199-221` (`TracedRuntime` wraps `execute` and pause/resume/cancel only); actual emitters are `hivemind/api.py:442` (`canonical.command`), `hivemind/sdk.py:254-258` (`agent.query`/`agent.command`), and `hivemind/telemetry.py:211-217`; `gen_ai.*` used only in `tests/test_function_improvements.py:113-126`; `hivemind/metrics.py:110-145` (process-global HTTP/cache/index counters only); `docs/telemetry.md:43-48`.
- Problem: Operators cannot derive per-turn model or token usage or stage latency from traces; worker ticks, dispatch, retrieval/context, and pipeline jobs are dark. Docs honestly promise static-name spans, so this is coverage, not a false claim.
- Improvement: emit `gen_ai.request.model` and reported usage from the trusted runtime result seam when present (labelled reported), and add static spans for `tasks.dispatch`, `context.assemble`, `retrieval.search_page`, `memory_pipeline.process`, and `worker.tick`, using only allowlisted identifiers.
- Effort: M. Risk: keep the attribute allowlist strict and content-free. Verify: `tests/test_telemetry.py`, `tests/test_function_improvements.py`.

**AI-12 (Minor)** No quality evaluation for memory extraction, contradiction suggestions, or context assembly ranking.
- Evidence: `hivemind/retrieval_benchmark.py:1-50` (quality metrics for retrieval only), `docs/memory-pipeline.md:296-303` (thresholds explicitly "not quality benchmarks"), `tests/test_context_assembly.py:204-230` (ranking order and determinism only), `tests/test_retrieval_dataset.py` (retrieval corpus only).
- Problem: Changes to extraction heuristics, suggestion thresholds, or assembly weights cannot be regression-tested for quality, only invariants.
- Improvement: add an offline eval module with deterministic synthetic corpora and fixed expected relevant sets for extraction/suggestions and context ranking under budgets; expose a CLI similar to `retrieval_benchmark`; label results as proxy metrics, not quality guarantees.
- Effort: M. Risk: synthetic overfitting; keep the eval advisory. Verify: new tests following `tests/test_retrieval_benchmark.py`.

**AI-13 (Minor)** Worker loop retries transient HTTP errors at fixed cadence with no backoff or durable observability.
- Evidence: `hivemind/agent_worker.py:990-1015` (catches `httpx.HTTPError`, appends a `retryable: True` report, sleeps `poll_interval`, keeps at most 1000 reports), `docs/agent-worker.md:181-194`; no worker span in `hivemind/telemetry.py:199-221` and no worker counters in `hivemind/metrics.py:110-145`.
- Problem: During a service outage the worker polls every interval indefinitely with no backoff/jitter, log line, or metric; the report list is in-memory only.
- Improvement: exponential backoff with cap and jitter on consecutive transient failures (reset on success), a consecutive-failure counter/metric and optional telemetry span, keeping the bounded report history; add tests with injected error sequences.
- Effort: S. Risk: delays recovery after an outage; cap and reset mitigate. Verify: `tests/test_agent_worker.py`.

**AI-14 (Minor)** `docs/runtime-messaging.md` still reads as internal checkpoint handoff notes.
- Evidence: `docs/runtime-messaging.md:153-178` ("Worker wiring (owned by the `agent_worker` checkpoint)", "Two small patches wire the gateway in (applied by the checkpoint owner, not this module)"), `:179-208`, `:323-340` versus `hivemind/agent_worker.py:101-103,170-179,263` (constructor already accepts `messaging_policy`, `messaging_adapter`, `messaging_delegate`).
- Problem: Operator-facing docs contain obsolete ownership/assignment notes and snippets written as pending patches; readers cannot tell what is implemented.
- Improvement: rewrite the sections as current usage (constructor kwargs, CLI flags, delegate behaviour, journal sharing) and remove checkpoint ownership language.
- Effort: S. Risk: none. Verify: doc grep; no code gate.

**AI-15 (Polish)** Model-injected session note contains non-ASCII punctuation and a duplicate assignment line.
- Evidence: `hivemind/context_assembly.py:955` (em dash in fallback note), `:1001` and `:1014` (two "Assignment: ..." lines can both appear; line `:1009` inserts one and `:1014` appends another), `:1031` (U+2026 ellipsis in the truncation marker); `AGENTS.md:166-168` (no em/en dashes; use `--`; ASCII in UI labels).
- Problem: Injected model text violates the repository ASCII rule and can repeat the assignment line, wasting tokens.
- Improvement: replace with ASCII punctuation (" - ", "..."), deduplicate assignment lines, and assert the note is ASCII-only in `tests/test_recommendations.py`.
- Effort: S. Risk: none. Verify: `tests/test_recommendations.py`.

**AI-16 (Minor)** MCP write annotations and action-string multiplexing blur impact for approval-gating hosts.
- Evidence: `hivemind/mcp.py:15-19` (`LOCAL_WRITE` sets `destructiveHint=False`), `:143-154` (`hivemind_merge_request_action` covers review/check/merge/reconcile as one tool), `:157-160` (`hivemind_handoff_task`), `:326` (only `create_worker` sets `destructiveHint=True, openWorldHint=True`), `:93` (allowlisted generic mutation needs `confirm_side_effects`, but annotation is idempotent write).
- Problem: Hosts that gate on `destructiveHint` cannot distinguish protected merge publication or operator handoff from an ordinary checkpoint, and free-string action parameters are weaker schemas for model callers.
- Improvement: split high-impact actions into distinct tools or per-tool annotations and replace free-string action arguments with `Literal` enums; keep existing names as aliases or document the rename.
- Effort: S/M. Risk: tool renames break existing allowlists. Verify: `tests/test_described_tools.py`, `tests/test_mcp_resources.py`.

## Quick wins

IDs only, one-line rationale; each is an S-size change with no trust-model widening.

- AI-02: stop computing/emitting context for adapters that discard it; fixes a false registry claim and wasted per-tool calls.
- AI-05: add a non-loopback opt-in/refusal for `mcp-http` and document the transport.
- AI-06: correct MCP/worker tool docs and pin both catalogs with tests.
- AI-07: fix stale "not registered implicitly" and "after wiring" claims.
- AI-08: rewrite the stale interoperability bullet in `docs/limitations.md`.
- AI-09: let `examples/connect.py` accept all canonical harness ids; mention VS Code.
- AI-13: add capped exponential backoff and a failure counter to the worker loop.
- AI-14: rewrite `runtime-messaging.md` wiring sections as current usage.
- AI-15: ASCII-only injected note and dedupe the assignment line.
- AI-16: sharper MCP annotations and enumerated action schemas.

## Bigger changes

IDs only, one-line rationale; these need design or cross-module review.

- AI-01: rework hook session context to either render ranked packet evidence under the token budget or call a cheap brief endpoint; removes wasted scans and fixes budget drift.
- AI-03: add typed MCP tools/resources for timers, standups, goals, budgets, and chat, plus worker read-only entries.
- AI-04: make budgets usable on stock runtimes through an honestly labelled advisory mode and task-scoped refusal, keeping hard mode fail-closed.
- AI-10: close SDK facade gaps and add a TypeScript test suite plus version alignment.
- AI-11: extend telemetry with model/usage attributes and static spans for dispatch, retrieval, assembly, pipeline, and worker ticks.
- AI-12: add offline quality evals for extraction, suggestions, and context ranking.

### Suggested sequencing (Now / Next / Later)

| Order | Phase | IDs | Dependencies and notes |
| --- | --- | --- | --- |
| 1 | Now | AI-06, AI-07, AI-08, AI-15 | Doc/hygiene fixes with no code risk; accurate catalog first so later tool work starts from truth. |
| 2 | Now | AI-05 | Safety guard and MCP guide section; update `docs/containers.md` with the opt-in. |
| 3 | Now | AI-02 | Registry truth fix; do before AI-01 so wasted assemble calls drop first; update harness tests. |
| 4 | Next | AI-09 | Onboarding script; independent; eases manual verification of all adapters. |
| 5 | Next | AI-16 | MCP annotations/enums; coordinate naming with AI-03 to avoid double churn. |
| 6 | Next | AI-13 | Worker backoff; independent; add tests alongside `test_agent_worker.py`. |
| 7 | Next | AI-14 | Documentation rewrite; independent. |
| 8 | Next | AI-11 | Telemetry spans; token attributes partially depend on the AI-04 usage seam. |
| 9 | Next | AI-03 | New MCP tools after AI-16 naming; pin both catalogs with tests. |
| 10 | Next | AI-12 | Offline evals; establishes baselines before AI-01 changes assembly usage. |
| 11 | Later | AI-01 | Hook context redesign; depends on AI-02 cleanup and AI-12 baseline. |
| 12 | Later | AI-10 | SDK parity and TS tests; best after AI-03 stabilizes the API surface. |
| 13 | Later | AI-04 | Advisory budget mode and task-scoped refusal; largest design change; needs operator decisions on price/usage authority. |

## Do not change

- The untrusted-evidence rule: model, peer, retrieved, and adapter-config text never grants authority or bypasses revision/epoch/lease checks (`AGENTS.md:14-19`, `docs/MCP.md:168-177`).
- Fail-closed hook behavior: exit 2 with a generic stderr line, deny-only structured outputs, no allow/approve decisions, no payload or credential echo (`hivemind/hooks.py:16-22`, `docs/adapters.md:971-1003`).
- Digest-fenced generic MCP operation tools and the private allowlist (`docs/MCP.md:74-77`, `hivemind/mcp.py:59-110`).
- Idempotent command receipts and the rule that unknown external effects are held, never blindly retried (`docs/agent-integrations.md:90-108`).
- Loopback defaults and explicit operator opt-ins for exposure, model calls, remote export, and sandbox claims (`docs/telemetry.md:60-63`, `docs/agent-integrations.md`).
- MCP resources remain authorized read aliases over the same authenticated GET, never an authority grant or cache (`docs/MCP.md:84-109`).
- Memory proposals never verify; verification stays with human/admin/observer roles (`docs/memory-lifecycle.md:3-6`, `docs/agent-memory-automation.md`).
- Tokenizer honesty: no embedding tokenizer substitution, labeled byte fallback, and exactness relative to the named operator tokenizer (`docs/agent-context.md:37-50`, `docs/scalable-retrieval.md:1-6`).
- Adapter placeholder/secret hygiene and template contracts enforced by tests (`tests/test_harness_extension_assets.py:194-211`, `tests/test_harness_templates.py:149-170`).
- The Workfloor operator packet and animation contracts (out of scope here; do not change as part of AI surface work) (`AGENTS.md:188-198`).

## Open questions

- Is context delivery to Pi, Hermes, or DeepSeek Harness planned in the adapters (pending host support), or should the registry drop `context_events` now (AI-02)?
- Is the 47-versus-48 MCP tool gap a stale doc count or an intended removal of `hivemind_wait_unblocked` from the public catalog (AI-06)?
- Should `mcp-http` stay deliberately unauthenticated for loopback only, or gain a token/session check of its own (AI-05)?
- Under the honesty rules, is an explicitly labelled advisory budget mode acceptable for stock runtimes, or should budgets remain hard-only and unsupported (AI-04)?
- When budget capability is missing, should the worker fail only that task rather than the whole worker loop (AI-04)?
- Should `session_context.token_budget` bound the entire injected note, or is the 3500-character note cap the intended contract (AI-01)?
- Which timers/standups/goals reads belong in the managed worker's read-only MCP catalog versus operator-only MCP tools (AI-03)?
- Should the TypeScript SDK package version track `VERSION` and its tests run in the standard offline validation (AI-10)?
- Are live host validations planned for the ten contract-only/docs-checked adapters, and what evidence flips `live_validation` (`hivemind/harness/registry.py:593-617`)?

## Evidence index

| Path or area | Lines consulted | Use |
| --- | --- | --- |
| `AGENTS.md` | 1-244 | Repository rules, trust model, conventions |
| `README.md` | 1-255 | Adapter badge, connect flow, FAQ claims |
| `docs/adapters.md` | 1-265, 296-380, 445-485, 945-1030 | Adapter matrix, hook contract, context/deny shapes, VS Code |
| `docs/MCP.md` | 1-177 | Tool catalog, worker surface, resources, harness integration |
| `docs/agent-integrations.md` | 1-158 | Operator integration tracks, isolation, extraction wiring |
| `docs/agent-context.md`, `docs/agent-tool-context.md` | all | Assembly contract, token accounting, operation context |
| `docs/agent-worker.md`, `docs/agent-task-execution.md` | all | Worker loop, task/report/recovery contracts |
| `docs/worker-provisioning.md` | 1-368 | Permissions, provisioning, MCP registration claims |
| `docs/protocol-runtimes.md`, `docs/runtime-lifecycle.md` | 1-166, 1-60 | A2A/ACP subsets, reconciler wiring claim |
| `docs/runtime-messaging.md`, `docs/runtime-context-consumption.md` | 1-60, 145-208, 318-345, 1-54 | Messaging contract, stale notes, resume context |
| `docs/memory-lifecycle.md`, `docs/memory-pipeline.md` | 1-81, 1-60, 260-324 | Memory governance, pipeline interfaces and limits |
| `docs/memory-provider-integration.md`, `docs/memory-lifecycle-automation.md`, `docs/agent-memory-automation.md` | 1-172, 1-50, 1-60 | Provider ports, detached compute, extraction proposals |
| `docs/scalable-retrieval.md` | 1-140 | Scan bounds, ranking, cursors |
| `docs/autonomous-agents.md`, `docs/goal-orchestration.md`, `docs/task-scheduling.md` | 1-60, 1-60, 140-217, 1-70 | Git/reviewer wiring, goals, plans/dispatch |
| `docs/task-budgets.md`, `docs/vendor-budget-adapters.md`, `docs/dashboard-live-studio.md` | 1-160, 1-80, headings | Budget accounting/gates, deferred vendor status |
| `docs/capability-routing.md`, `docs/structured-handoffs.md`, `docs/scoped-nexus-and-integrations.md` | 1-60, 1-70, 1-70 | Routing policy, handoff visibility, Nexus grants |
| `docs/task-verification.md`, `docs/telemetry.md`, `docs/limitations.md`, `docs/validation.md` | 1-70, 1-63, 1-151, 1-120, 520-585 | Verification posture, traces, boundaries, live/offline record |
| `docs/containers.md`, `docs/usage-guide.md` | 160, 227-229, 381, 1-60 | `mcp-http` binding, env vars, usage guide |
| `hivemind/mcp.py`, `hivemind/mcp_http.py`, `hivemind/worker_mcp.py` | 1-525, 1-27, 1-26 | Tool catalog/annotations/resources, HTTP transport, worker tools |
| `hivemind/hooks.py`, `hivemind/context_assembly.py` | 1-80, 330-470, 627-720, 919-1038 | Invoke/context injection/output shapes, hook session note |
| `hivemind/harness/{registry,dialects,templates,tools}.py` | 1-80, 300-330, 505-618 plus headings | Harness ids, context events, output formats, template lookup |
| `hivemind/capabilities.py`, `hivemind/runtime_lifecycle.py`, `hivemind/timers.py`, `hivemind/standup.py`, `hivemind/goal_orchestration.py` | 4-52, 996-1031, 676-779, 360-453, 955-1030 | Default registration, route surfaces |
| `hivemind/agent_worker.py`, `hivemind/worker_budget_governance.py`, `hivemind/vendor_budget_adapters.py` | 79-180, 700-720, 960-1026, 1-106, 380-448 | Worker loop, budget refusal, unattached helpers |
| `hivemind/vendor_runtimes.py`, `hivemind/protocol_runtimes.py` | 1-40, 196, 537, 855, 1-40, 389, 742 | Runtime classes and safety docstrings |
| `hivemind/telemetry.py`, `hivemind/metrics.py` | 1-252, 39-48, 108-145 | Policy, span allowlist, queue/export, process counters |
| `hivemind/sdk.py`, `sdk/typescript/src/index.ts`, `sdk/typescript/package.json` | 1-330, 440-660, 1-120, 467-610, 1-32 | Client surfaces, versions, scripts |
| `examples/connect.py`, `examples/agent-credential.template.json` | all | Onboarding script and credential template |
| `adapters/*/README.md` and TS/JS/Python adapters | heads, context/deny handling | Adapter consumption of bridge output |
| `tests/test_harness_*.py`, `test_adapters.py`, `test_mcp_*.py`, `test_tool_context.py`, `test_worker_*.py`, `test_agent_worker.py`, `test_context_assembly.py`, `test_recommendations.py`, `test_telemetry.py`, `test_function_improvements.py` | test names and key assertions | Verified coverage and pinning gaps |

Commands run (real key output):

| Command | Result |
| --- | --- |
| `unset VIRTUAL_ENV && unset PYTHONPATH && ./.venv/Scripts/python.exe -m pytest tests/test_tool_context.py -q` | `7 passed in 6.77s` |
| `unset VIRTUAL_ENV && unset PYTHONPATH && ./.venv/Scripts/python.exe -m pytest tests/test_mcp_http.py tests/test_adapters.py -q` | `8 passed in 11.70s` |
| `unset VIRTUAL_ENV && unset PYTHONPATH && ./.venv/Scripts/python.exe -m pytest tests/test_worker_budget_governance.py -q` | `5 passed in 13.25s` |
| `unset VIRTUAL_ENV && unset PYTHONPATH && ./.venv/Scripts/python.exe -m pytest --collect-only -q` | `2690 tests collected in 7.41s` |
| `./.venv/Scripts/python.exe -c "import asyncio; from hivemind import mcp; ..."` | `48` tools; includes `hivemind_wait_unblocked`; `nexus_acquire_role` and `nexus_control_agent` lack the `hivemind_` prefix |
| `./.venv/Scripts/python.exe -c "from hivemind.vendor_runtimes import ...; hasattr(..., 'prepare_budgeted_turn')"` | `factory False`, `omp False`, `a2a False`, `acp False` |
| `ls -1 adapters/` and per-directory file listing | 13 directories: 12 harness adapters plus `vscode` |
| `grep -nP "[\x{2013}\x{2014}]" docs/reviews/ai-integrations-review.md` | no matches (grep exit 1) |
