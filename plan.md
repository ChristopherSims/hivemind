# JEV decision engine and Workfloor fairies

Full implementation plan | Proposed | Local-first, opt-in

This is the expanded successor to [jev_plan.md](jev_plan.md). Sections 1-9 describe the product and rollout. Sections 10-15 specify the integration work, data contracts, operator workflows and end-to-end release tests. All new names, settings and interfaces below are proposals.

## 1. Product contract

Let operators choose a local decision model for each workspace. Preselect **Laya** (`convaiinnovations/laya`) on first setup. Leave inference off until an operator enables it. Existing installations keep their current behavior, dependency footprint and network exposure. Every completed decision visible on the live Workfloor creates an original 8-bit fairy that carries the result to its destination.

Start with one measurable question. Given the agents Hivemind already considers eligible, which one best fits the task? Compare the recommendation with the existing ranking and eventual outcome before enabling automatic use. Extend the same engine to other bounded choices.

### Operator journey

1. Open workspace Settings > Decisions. See the effective mode, model, availability, device, permitted strategies and fallback. Show Laya as selected even if its weights are missing. Explain how to provision it locally.
2. Choose an approved model from a searchable selector. Show provider, model ID, pinned revision, supported strategies, readiness and resource requirements where known. Initially ship the Laya adapter. Populate additional choices from installed, approved model profiles. Do not advertise unsupported models. Offer Off separately.
3. Test the profile with a fixed synthetic example after explicit authorization for local calls. Display actual latency, outcome and any setup error. Never send workspace content during this test.
4. Enable Shadow, select agent routing, preview the effective settings and save. Watch the first fairy fly and open its decision in the inspector. Compare the recommendation, baseline and actual assignment.
5. Switch to Advisory to show suggestions before assignment. Enable Automatic separately per permitted strategy. Switching a model starts its unvalidated strategies in Shadow. Switching Off immediately stops new evaluations and invalidates outstanding recommendations.

## 2. Modes and authority

| Mode | Behavior |
| --- | --- |
| Off | No model loading, evaluation, decision events or fairies. Keep existing ranking and commands. |
| Shadow | Observe the baseline without delaying dispatch. Record comparisons. Show results only in decision monitoring and a labeled observer animation. |
| Advisory | Show the recommendation and alternatives. A person or authorized coordinator can choose through existing commands. |
| Automatic | Apply an allowed, current recommendation inside the existing workflow after server checks. Abstain or fall back when uncertain. |

Treat model outputs and agent descriptions as untrusted evidence. Never let scores grant access, assert identity, verify a sandbox or claim, renew a lease, override an epoch, authorize spending, promote memory, approve destructive operations or retry unknown external effects. Routing approval never starts work. A recommendation, a recorded approval, a claim and a successful outcome are distinct facts.

## 3. Implementation map

| Location | Work |
| --- | --- |
| `hivemind/decisions/models.py` | Strict typed requests, candidate aliases, results, abstentions, settings and event projections. |
| `hivemind/decisions/engine.py` | Coordinate snapshots, deadlines, output validation, fallback and result recording. |
| `hivemind/decisions/policy.py` | Apply server limits, mode ceilings, strategy permissions, confidence and freshness rules. |
| `hivemind/decisions/registry.py` | Resolve approved model profiles and strategy versions. Reject unknown keys, arbitrary code, paths and URLs from clients. |
| `hivemind/decisions/providers/laya.py` | Adapt the pinned local Laya SDK or loopback service to the common decision interface. |
| `hivemind/decisions/providers/deterministic.py` | Reuse existing rule-based results as baseline and fallback. Never fabricate confidence. |
| `hivemind/decisions/strategies/` | Separate routing, complexity, prioritization, escalation, review, memory, context and chat policies. |
| `hivemind/model_wiring.py` | Validate the optional integration section, construct providers lazily and inject the engine. |
| `hivemind/decision_api.py`, `hivemind/capabilities.py` | Install the capability with `replace_routes`, principal checks, envelopes and durable commands. |
| `hivemind/capability_routing.py`, `hivemind/goal_orchestration.py`, `hivemind/scheduling.py` | Preserve eligibility and claims. Integrate recommendations at the caller's selection step. |
| `dashboard/src/DecisionSettings.tsx`, `DecisionInspector.tsx` | Model selection, evaluation controls, recent decisions, evidence and outcome comparison. |
| `dashboard/src/DecisionFairies.tsx`, `decision-fairies.css`, `decision-events.ts` | Shared event reader, pixel sprites, flight paths and cleanup for both Workfloor hosts. |

## 4. Model selection and deployment

Use a provider-neutral contract such as `decide(request, deadline) -> DecisionResult`. A provider implements inference. A profile identifies a particular model, revision, runtime, device and approved capabilities. A strategy defines a fixed question, input fields and allowed outputs. Users select profiles by ID without editing code.

Proposed trusted configuration fragment, with illustrative limits to tune during the pilot. The built-in `laya-local` profile resolves to a pinned, operator-provisioned installation of `convaiinnovations/laya`.

```json
{
  "decision_engine": {
    "enabled": false,
    "allow_model_calls": false,
    "default_profile": "laya-local",
    "allowed_profiles": ["laya-local"],
    "local_only": true,
    "timeout_ms": 500,
    "fallback": "deterministic",
    "strategies": {
      "agent_routing": {
        "enabled": true,
        "max_mode": "shadow",
        "min_confidence": 0.85
      }
    }
  }
}
```

- Resolve server policy first, then workspace defaults, then optional per-strategy model overrides. Settings may narrow server permissions. Require both server switches for inference. Show why a control is unavailable. Keep capability routing independently gated.
- Persist workspace choices as versioned resources through admin-only commands with expected revision, idempotency key and audit event. Readers see only permitted status. Never expose paths, credentials or private endpoint details.
- On change, validate compatibility and readiness, atomically activate the new revision, invalidate caches and discard late results from older revisions. Retain historical model identity. If a selected profile disappears, show unavailable and use baseline. Never silently switch to another model.
- Start with a managed loopback-only service shared by workers. Restrict access to the intended local process, disable redirects and external egress, bound payloads, queue depth, concurrency and timeouts. Add embedded inference as an optional dependency for single-process deployments. Avoid loading weights per request.
- During the integration spike, verify the [Laya model card](https://huggingface.co/convaiinnovations/laya), SDK version, supported typed choices, score semantics, context limits, licensing, device support and memory usage. Pin revisions and checksums. Provision weights explicitly. Exercise offline startup, warmup, shutdown, service failure and recovery. No automatic downloads or remote fallback.
- Adding another model requires a registered adapter or compatible existing adapter, an approved profile, capability tests and local evaluation. Test selection with two fixture profiles before a second production model ships.

## 5. Routing pilot

Read [the routing contract](docs/capability-routing.md) first. Keep `CapabilityRouting.choose()` deterministic and free of inference. Its current ordering uses workload, active claims and agent ID. Reuse that output as the baseline for every mode.

1. After `choose()`, capture the canonical task revision, authorized task summary, eligible agent/run pairs, visible skills and descriptions, workload, claims, truncation flag and policy revision. Preserve all existing visibility, declaration, tool, runtime, presence, hold and sandbox checks. Skip inference for blocked tasks or fewer than two choices.
2. Map candidates to opaque option IDs. Supply only bounded, permitted context. Treat task text as data. Ask for a best fit or abstention. Never accept newly invented agent IDs. Keep the baseline order for remaining choices. If scores are comparable, use stable baseline order for ties.
3. Run inference outside write transactions. Shadow uses a bounded asynchronous queue. Advisory uses an explicit evaluation command. Automatic uses a bounded preselection step before the authoritative claim. Keep `routing:query` read-only and deterministic. Avoid repeated evaluations from dashboard polling or replayed commands.
4. Validate schema, option membership, finite scores, score meaning, configured minimum confidence and any required winning margin. Calibrate separately per strategy, model revision and language where needed. Missing or incomparable confidence prevents confidence-based automation. Avoid treating a score as proof of correctness.
5. Before applying a result, reload the task and current candidates. Discard stale decisions after changes to permissions, task, agent/run binding, workload, settings or eligibility. Recompute the baseline on timeout, invalid output, overload, low confidence or service failure. Preserve existing blocked behavior when no eligible option remains.
6. In `goal_orchestration.py`, use the validated ordering before iterating candidate runs. Keep required capabilities, used-run exclusion, existing routing hook deny/defer semantics and `Scheduling.dispatch_exact`. Preserve `fenced_dispatch`, coordinator leases, `dispatch_gate`, `start_gate`, revision and claim checks. Never add inference inside those gates.
7. Link the decision to actual approval, assignment and outcome only when canonical evidence exists. Example pilot task: Android certificate rotation. Compare the baseline idle agent with the suggested Android specialist. Record the actual choice separately.

## 6. Strategy roadmap

| Strategy | Options and integration | Initial use |
| --- | --- | --- |
| Agent routing | Select one eligible agent/run pair in capability routing | Shadow, then advisory and opt-in reranking |
| Complexity and reasoning model | Routine, standard, complex, ambiguous or sensitive. Map to approved small local, standard, advanced, Nexus or human routes | Suggest a runtime within availability, permission and budget limits |
| Priority | Routine, normal, high or urgent in scheduling | Suggest order while preserving deadlines, fairness and dependencies |
| Decomposition | Single agent, multiple agents or clarification in goal orchestration | Propose a plan for review |
| Blockers | Dependency, permission, technical or clarification in `blocked_tasks.py` | Suggest next owner or escalation |
| Handoff | Continue, defer, delegate, Nexus or human review | Extend orchestration contracts explicitly before enabling new actions |
| Memory classification | Fact, preference, decision, procedure or observation | Suggest labels at ingestion |
| Retention | Temporary, candidate or review | Queue for existing memory review without automatic deletion or promotion |
| Conflict | Compatible, conflicting or uncertain | Surface potentially contradictory visible evidence |
| Review triage | Routine, specialist or human in `review_automation.py` | Recommend reviewer without skipping mandatory review |
| Chat | Question, instruction, update or escalation in `workfloor_chat.py` | Suggest visible recipients while preserving explicit mentions and audience |
| Duplicates | Duplicate, related or unrelated | Suggest links without merging or closing work |
| Context selection | Relevant, irrelevant or uncertain | Rerank already authorized context within token limits. Preserve mandatory instructions and evidence |

Keep the decision model selector distinct from the reasoning runtime being recommended. Enable strategies independently. Start new strategies in Shadow and document their own safe fallback.

## 7. Persistence, API and MCP

Use the existing store, service, resources, relations and events. Keep evaluation records separate from existing `routing_decision` approvals. Use explicit transactions and `command(...)` for durable mutations. If new tables or indexes are necessary, add a migration, bump `SCHEMA_VERSION` and test upgrades.

- Record a unique evaluation ID, project, strategy/version, mode, source reference/revision, settings revision, provider/profile/model revision, baseline and selected option references, status, bounded reason code, optional scores, latency and timestamps. Link observed outcomes separately. Preserve unknowns.
- Keep raw prompts, private task text, attachment bytes, secrets and generated explanations out of event history. Recheck current source and destination visibility on every read, including metrics and fairy events. Redact or omit inaccessible records. Apply retention limits and workspace deletion cleanup.
- Deduplicate by command identity and input revision. Reserve work before inference and finalize once afterward. Emit one terminal event per completed evaluation, including abstention or fallback. Skip events for disabled paths and ordinary reads. Never infer success from an external receipt.

Proposed routes under `/v1/projects/{project_id}` unless marked global:

| Method and path | Contract |
| --- | --- |
| `GET /v1/decision-engine/status` (global) | Authorized readiness and sanitized profile catalog |
| `GET /decision-settings`, `PUT /decision-settings` | Effective workspace preferences and revision-checked admin update |
| `POST /decision-settings:test` | Admin-only synthetic readiness check, separate from live decisions |
| `POST /decisions:evaluate` | Authorized, rate-limited strategy and canonical source reference. No arbitrary prompts or model URLs |
| `GET /decisions`, `GET /decisions/{id}` | Cursor-paginated history and visible detail |
| `GET /decisions:metrics` | Filtered aggregate comparisons with counts and date range |
| `GET /decisions:events` | Bounded, cursor-based terminal event feed for Workfloor. Reuse an existing authorized event feed if sufficient |

Expose `hivemind_decide`, `hivemind_recommend_agent`, `hivemind_classify_task` and `hivemind_decision_history` through MCP with the same permissions, strategy limits and idempotency. Update operation catalog, CLI configuration help, Python and TypeScript SDKs, endpoint docs and generated schemas together.

## 8. Dashboard and original 8-bit fairies

### Decision surfaces

- Settings shows the model selector, mode, per-strategy controls, local readiness, test action, last error, effective limits and rollback to Off.
- Decision inspector shows time, strategy, mode, model revision, baseline, recommendation, alternatives, confidence if available, reason code, latency and observed outcome. Provide filters for task, model, mode, fallback and disagreement. Never invent a rationale.
- `TaskBoardView.tsx` shows advisory suggestions. `TaskRunWorkspace.tsx` links decision history to runs. `WorkfloorChat.tsx` offers recipient suggestions without sending or modifying mentions automatically.

### Fairy art and motion

Create an original luminous 8-bit fairy with a two-pixel face, bright core, asymmetric swept wings, tiny boots and a trailing star. Draw transparent 16x16 pixel frames on an integer grid. Render at 2x on mobile and 3x on desktop using pixelated scaling and stepped frame changes. Use a four-frame wing cycle, mirrored facing, two launch frames and a three-frame sparkle burst. Keep silhouettes readable over the Neon floor.

| Time | Motion |
| --- | --- |
| 0-120 ms | A cluster of pixels gathers at the decision source and forms one fairy |
| 120-760 ms | Wings flutter as the fairy follows a gently curved path with a short fading pixel trail |
| 760-960 ms | The fairy hovers, releases a destination glyph and dissolves into stars |

- Spawn one fairy for each new visible terminal decision while the floor is live. Start at the initiating station when visible, otherwise at a small Decisions beacon beside the comms dock. Use independent event IDs for simultaneous choices.
- Advisory flights end at the suggested station with a cyan question glyph. Automatic selections use a green arrow. Shadow flights use a violet hollow star and land at the comparison beacon. Abstentions and fallbacks use an amber pause glyph and return to the beacon. Label each status in the accessible activity log. Arrival never represents execution success.
- For decisions without a station, fly to the appropriate visible task, memory, review or chat anchor, otherwise to the Decisions beacon. If both endpoints coincide, use a short orbit. If a target disappears, redirect to the beacon without exposing hidden identities.
- Mount a pointer-transparent, aria-hidden overlay in shared `Workfloor.tsx` for shell and standalone pages. Measure anchors relative to the floor, update on scroll, resize and zoom, and keep flights inside the visible bounds. Scope CSS under the Neon Workfloor and prefix keyframes. Keep station lifecycle effects in `workfloor-anims/` separate.
- Preserve operator packet timing at 600 ms, rapid-send flushing, floor broadcast behavior, station spawn/despawn and chat interactions. A chat message alone never triggers a fairy. Model evaluation never waits for animation.
- Seed the cursor at the current head on first mount. Deduplicate by project and decision ID across polls and reconnects. Queue bursts with a proposed cap of six concurrent flights, stagger launches and expire stale backlog into a visible count. Avoid replaying history after tab suspension. Clear timers, frames and pending requests on unmount or workspace change.
- Offer a local Fairy effects toggle. Respect reduced motion with a static pixel glyph and activity entry. Keep the inspector keyboard accessible. Show status by shape and text as well as color. Demo events must be clearly labeled, restricted to the Example workspace and require no model download.

## 9. Delivery and release gates

| Phase | Deliverable | Exit criterion |
| --- | --- | --- |
| 1 | Provider interface, registry, approved profiles, offline Laya spike, policy and settings | Off preserves baseline. Two fixture profiles switch correctly. Local Laya returns a validated choice or safe abstention |
| 2 | Routing snapshots, Shadow evaluation, history and metrics | Baseline ordering and claims remain unchanged. Retries produce one terminal event |
| 3 | Model picker, inspector, task suggestions, complexity pilot and fairy overlay | Operator can trace a live fairy to a decision in both Workfloor hosts |
| 4 | Opt-in automatic reranking and orchestration | Stale or invalid recommendations cannot bypass canonical checks. Rollback is verified |
| 5 | Blockers, memory, review, context, chat, handoff, duplicate and planning strategies | Each strategy has bounded inputs, authorization tests, fallback and separate opt-in |
| 6 | Model comparison, calibration and rollout review | Publish measured tradeoffs per strategy and model revision before expanding automation |

### Evaluation and rollback

Build a local, permission-safe set of representative tasks with operator-reviewed choices, ambiguity, missing skills and adversarial descriptions. Compare baseline and model on the same candidates. Track top-choice agreement, operator overrides, abstention, fallback reasons, calibration, completion, reassignment, wait time, latency percentiles and memory use. Separate disagreement from error and correlation from causal improvement. Report sample sizes and unknown outcomes. Set promotion thresholds from pilot data and require explicit operator approval. Disable a strategy, revert to Shadow or turn the engine Off without changing existing assignments.

### Verification checklist

- Add offline tests in `tests/test_decisions.py`, `tests/test_capability_routing.py` and orchestration coverage. Use fake providers and the World fixture. Exercise denial, cross-project visibility, stale epochs, changed revisions, deleted agents, unknown profiles, malformed scores, timeouts, duplicate commands, overload, provider failure and disabled operation. Keep real model smoke tests opt-in.
- Add Playwright harness fixtures for model selection, settings conflicts, unavailable providers, event replay, simultaneous fairies, moving and missing stations, reduced motion, workspace switches, operator packets and cleanup. Stub all API calls. Inspect desktop 1280x900 and mobile 390x844 in shell and standalone, with no horizontal overflow or console errors.
- Run targeted pytest, full `pytest -q`, `ruff check hivemind tests scripts examples` and conformance tests. Regenerate specs through `scripts.export_schemas.export()`. Run dashboard `npx tsc --noEmit`, `npm run build` and relevant Playwright specs with one worker. Verify local provisioning and container isolation if packaging changes.
- Update README, CHANGELOG, endpoint, routing, dashboard, MCP and container guides. Document profile registration, model pinning, resource measurements, privacy, fallback, fairy legend and rollback. Commit each implementation phase locally with test evidence.

## 10. Integration work packages

Each package ships with a typed strategy, a project setting, a baseline, a visible result, an offline fixture and a failure test. Each consumes canonical references and returns a bounded recommendation. Only agent reranking is eligible for Automatic in the initial release. Keep other strategies capped at Advisory until their individual application rules and tests are approved.

### 10.1 Agent and run selection

- In `capability_routing.py`, expose the baseline to a separate selection coordinator. Preserve rejected reasons internally and exclude rejected candidates from inference. Mark truncated sets as partial and keep them advisory. Do not expand visibility to improve a match.
- For manual assignment, evaluate after the operator requests a suggestion in `TaskBoardView.tsx`. Show the baseline, suggested agent, current load and any missing capability information. Choosing a different agent requires no model call.
- For managed goal execution, intersect eligible run IDs with the orchestrator's available runs before scoring. If the preferred run is consumed or fails a gate, continue the current canonical selection flow. Never substitute another run for an approved exact pair.
- Test two runs belonging to one agent, stale heartbeat during inference, withdrawn declaration, changed coordinator epoch, equal scores and a suggested agent outside the supplied list. Confirm no duplicate claim or dispatch.

### 10.2 Complexity and reasoning model selection

- Classify a queued task using its bounded objective, constraints, declared tools and visible acceptance criteria. Separate complexity from sensitivity. A routine task can still require human review.
- Build an operator-managed mapping from routine to small local runtime, standard to normal coding runtime, complex to advanced reasoning runtime, ambiguous to Nexus clarification and sensitive to human review. Use configured runtime IDs only. Leave unmapped categories unresolved.
- In `worker_provisioning.py`, `task_budgets.py` and `worker_budget_governance.py`, reuse existing runtime approvals and budget checks before presenting choices. Never provision a worker, change credentials, expand tool access or increase a budget from classifier output.
- Show the recommended reasoning runtime separately from the decision profile in `TaskRunWorkspace.tsx` and the existing budget panel. Display costs only from available records. If the preferred runtime is unavailable, retain the existing permitted configuration or request review.
- Test missing runtime mappings, incompatible tools, exhausted budgets, unavailable cost data and sensitive tasks classified as easy. Measure quality and actual resource consumption by runtime.

### 10.3 Scheduling and priority

- In `scheduling.py` and `feature_scheduling.py`, start with a bounded set of runnable items from one project. Derive urgency from explicit deadlines, visible blocker impact and operator priorities. Never manufacture a deadline.
- Present a proposed queue order grouped by priority with stable baseline order for ties. Preserve fixed operator priorities, dependency order, existing reservations and fairness constraints. A future automatic policy may reorder only within an authorized scheduling band.
- Reevaluate on material task or dependency changes. Do not run inference on every scheduler tick. Test starvation, equal priority, expired recommendations, future dependencies and a prompt requesting priority escalation.

### 10.4 Goal decomposition

- In `goal_orchestration.py`, classify whether work should remain single-agent, be split or require clarification. Use visible scope, dependencies, available specialties and artifact contracts.
- For a split recommendation, let Nexus or an approved planning agent draft subtasks. Present the proposed dependency graph, acceptance criteria and ownership in `GoalBoardView.tsx`. Validate references, cycles, task limits, budgets and plan revision before the existing approval path creates anything.
- Test a cyclic proposal, obsolete goal plan, duplicate child task and rejected approval. A classification alone must create zero tasks.

### 10.5 Blockers and escalation

- Use `blocked_tasks.py` to compute factual blockers first. Classify the remaining need as dependency, permission, technical or clarification. Preserve the original blocker code, source and evidence in the operator view.
- Suggest the dependency owner, authorized administrator, specialist or Nexus. Provide a reviewable request draft linked to the blocked task. Respect existing request controls, deduplication and visibility. Never send a request on a model verdict alone.
- Test hidden dependencies, multiple simultaneous blockers, disabled requests and a blocker cleared before review. Measure time to resolution and repeat escalations.

### 10.6 Handoff and delegation

- In `goal_orchestration.py` and `nexus_delegation.py`, evaluate at a safe checkpoint, such as an explicit handoff request or recorded blocker. Supply a bounded progress summary and visible eligible recipients. Missing progress remains unknown.
- Return continue, defer, delegate, Nexus or human review. Present the current owner, suggested owner, unfinished work and evidence links. Keep the existing deny/defer hook contract intact. Introduce new action types through a versioned proposal accepted by the existing authorized workflow.
- Require the current lease, epoch and task revision before transfer. Preserve unresolved external effects and receipts. Test stale leases, deleted targets, self-delegation loops, repeated requests and pending effects. No model decision may cancel an active run.

### 10.7 Memory classification

- Integrate after candidate extraction in `memory_pipeline.py`. Use visible source excerpts and provenance to suggest fact, preference, decision, procedure or observation. A suggested fact remains unverified.
- Display a proposed tag beside the original in `MemoryReview.tsx`. Allow accept, edit and dismiss through existing revision-checked review commands. Keep source attribution and distinguish model labels from operator decisions.
- Test conflicting labels, missing evidence, self-asserted verification and source access revoked between classification and review.

### 10.8 Memory retention

- In `memory_lifecycle_automation.py`, consider only candidates already eligible for review. Use recorded age, scope, evidence and existing retention rules to recommend temporary use, durable candidacy or manual review.
- Group suggestions in the review queue. Show the current retention state and actual expiration when known. Preserve pinned, protected and policy-managed records. Classification must never delete, extend retention, synchronize externally or promote content.
- Test pinned records, expired evidence, disabled automation and a changed retention policy. Compare operator acceptance and erroneous retention suggestions.

### 10.9 Memory conflicts

- Use existing retrieval to find a bounded set of visible statements about the same subject. In `memory_validation.py`, distinguish incompatible statements from updates across time or different scopes. Return compatible, conflicting or uncertain.
- Present the pair with timestamps, provenance and scope in memory review. Let the reviewer resolve, supersede or leave open through existing controls. Leave verification unchanged. Suppress the pair if either record becomes inaccessible.
- Test historical changes, negation, different projects, contradictory evidence and absent timestamps. Measure false conflict alerts on reviewed pairs.

### 10.10 Review triage

- In `review_automation.py`, start with the authorized reviewers from `_reviewers()` and the applicable artifact contract. Classify routine, specialist or human review from the visible change summary, affected areas and recorded test evidence.
- Show proposed reviewers and the required review policy together. Never bypass independent review, choose an excluded producer, approve a change, merge code or execute repository operations. If no compliant specialist exists, preserve the required queue.
- Test self-review, mandatory human approval, missing test evidence and a reviewer removed mid-evaluation. Measure reviewer overrides and missed specialist needs.

### 10.11 Chat intent and recipient suggestions

- Add an explicit Suggest recipient action in `WorkfloorChat.tsx` using the shared composer. For an unsent draft, use a separate opt-in, bounded local preview contract with no draft persistence, history text or cross-user broadcast. If unavailable, support only authorized sent-message references. Never evaluate every keystroke.
- Classify question, instruction, update or escalation and rank visible recipients. Keep explicit mentions, chosen audience and floor broadcasts intact. Applying a suggestion updates the draft only. Sending remains a separate operator action.
- Do not fetch attachment bytes or modify upload claims. Keep `workfloor_chat.py` and `Service.claim_images` responsible for audience and attachment validation. Private previews use a local-only fairy. Suppress a late result after the draft changes.
- Test explicit mentions, empty drafts with files, removed recipients, floor broadcasts, rapid sends and private previews in two sessions. Verify no packet flies before actual send.

### 10.12 Duplicate detection

- At task or memory intake, retrieve a small set of already visible candidates using existing search. Compare normalized objectives, scope, deliverables and time window. Return duplicate, related or unrelated with candidate references.
- Show side-by-side links and let the operator associate records through authorized relation commands. Preserve independent tasks, immutable evidence and existing command idempotency. A similarity score cannot suppress creation or close a task.
- Test similar titles in different projects, recurring tasks, intentional forks, restricted records and duplicate retries. Measure false positives separately from missed duplicates.

### 10.13 Context selection

- In `context_assembly.py`, preserve visibility filtering and scope checks before model access. Separate required instructions, evidence and pinned items from optional retrieved candidates. Rerank only the optional set before final packing.
- Reuse the existing token counter, truncation rules and envelope budget after ranking. Keep original order on abstention or timeout. Explain inclusion and omission in `ContextExplorer.tsx` using safe reason codes. Avoid a recursive dependency on model-assisted context assembly for the decision request itself.
- Extend `retrieval_benchmark.py` fixtures with relevance judgments. Compare retrieval quality, required-item preservation, measured token usage and latency against the deterministic baseline. Test hostile retrieved instructions and missing tokenizers.

## 11. Shared contracts and execution sequence

### Profile and strategy records

| Record | Required information |
| --- | --- |
| Model profile | Stable ID, display name, adapter, immutable revision, local runtime binding, allowed strategies, option and input limits, supported score type, readiness |
| Strategy definition | Version, allowed source kinds, permission checks, fixed instruction, permitted labels, candidate builder, minimum evidence, fallback, maximum mode |
| Workspace settings | Revision, selected profile, mode, strategy overrides, confidence and margin settings, actor and update time |
| Evaluation | ID, source references and revisions, principal scope, policy version, candidate snapshot identity, deadline, model identity, baseline and terminal status |
| Result | Validated option or abstention, optional comparable scores, confidence semantics, latency, reason code and fallback indicator |
| Outcome | Separate canonical event references for operator choice, approval, claim, completion, reassignment or cancellation |

Keep the provider interface small. The engine owns identity mapping, authorization, deadlines and persistence. The model receives only a fixed strategy instruction, sanitized context and request-local options. A provider that lacks a required score or choice type must advertise that limitation.

### Example evaluation

An authorized dashboard user requests an advisory routing decision using an idempotency key. The body contains no model instructions or agent-supplied task content.

```json
{
  "strategy": "agent_routing",
  "source": {"kind": "task", "id": "task_example", "revision": 7}
}
```

Illustrative result inside the normal response envelope:

```json
{
  "id": "decision_example",
  "strategy": "agent_routing",
  "mode": "advisory",
  "profile": "laya-local",
  "status": "recommended",
  "baseline": {"agent_id": "agent_a", "run_id": "run_a"},
  "recommendation": {"agent_id": "agent_b", "run_id": "run_b"},
  "confidence": null,
  "reason_code": "preferred_option",
  "application": "pending"
}
```

1. Authenticate and check project, source and strategy access. Reject stale revisions before reserving work. Resolve the effective profile and mode server-side. Deny unsupported strategies and arbitrary options.
2. Snapshot allowed inputs and reserve one evaluation transactionally. A replay returns its existing state. A reused key with a different body must follow existing conflict behavior.
3. Release the transaction before invoking the bounded local adapter. Use per-workspace quotas, backpressure and a temporary circuit breaker after repeated failures. Never block unrelated work during model warmup.
4. Validate output and reload current authority. Finish as recommended, abstained, fallback, stale or cancelled. Record a safe reason such as unavailable, timeout, malformed response, insufficient confidence or changed revision. Keep inaccessible details out of responses.
5. Commit the terminal result and event atomically. Recover abandoned evaluations after restart as expired fallback without replaying application commands. Do not persist private draft previews.
6. Apply through a separate existing command only when permitted. Track pending, applied, overridden, rejected or unknown from canonical evidence. A later outcome updates the inspector without spawning a second decision fairy.

## 12. Client and operational integrations

| Client | Implementation and verification |
| --- | --- |
| Dashboard | Register Settings and Decisions in `dashboard/src/main.tsx`. Use shared `api.ts` helpers, typed errors and revision conflicts. Keep standalone Workfloor independent of shell navigation. |
| Python SDK | Add status, list, get, evaluate and metrics methods in `hivemind/sdk.py`. Preserve caller-supplied idempotency keys and pagination. Test envelope and denial handling. |
| TypeScript SDK | Mirror the contracts in `sdk/typescript/src/index.ts`. Add nullable score, unknown outcome and replay tests in `sdk/typescript/test/index.test.ts`. |
| MCP | Register tools through `hivemind/mcp.py` and `operation_catalog.py`. Check HTTP and worker exposure separately. Advertise only authorized tools. Do not grant worker access to model administration. |
| CLI | In `hivemind/cli.py`, add proposed `hivemind decisions status`, `profiles`, `test`, `evaluate` and `history` commands. Support machine-readable results, project scope and explicit evaluation keys. Never print private configuration. |
| Android | Verify settings and inspector through the existing dashboard WebView. Test touch targets, reduced motion and reconnect. Keep native Chat and Agents functional when the capability is absent. Native controls can follow once the API stabilizes. |
| Containers | Document a local weights mount, offline readiness, optional inference process and resource limits in [containers](docs/containers.md). Keep inference private to the deployment. Do not publish an extra host port. Verify the base image starts without model dependencies. |
| Backup and recovery | Include settings and governed history in the normal store backup. Keep weights outside the database. On restore, mark missing profiles unavailable and require local provisioning before resuming calls. |

MCP mapping: `hivemind_decide` accepts an approved strategy and source reference. `hivemind_recommend_agent` and `hivemind_classify_task` restrict the strategy to routing and complexity respectively. `hivemind_decision_history` provides scoped cursor reads. None of these tools approves a recommendation.

## 13. Fairy event and rendering contract

Use a minimal projection such as the following illustrative event. Resolve anchors from the current visible layout. Never send pixel coordinates or private task text from the server.

```json
{
  "cursor": "cursor_example",
  "decision_id": "decision_example",
  "strategy": "agent_routing",
  "mode": "advisory",
  "status": "recommended",
  "origin": {"kind": "beacon"},
  "target": {"kind": "station", "agent_id": "agent_b"}
}
```

| Decision family | Source | Destination |
| --- | --- | --- |
| Routing, runtime, delegation | Requesting station or beacon | Suggested visible station or runtime glyph at beacon |
| Scheduling, planning, blockers | Task owner or beacon | Task marker, suggested responder or goal glyph |
| Memory, conflicts, duplicates | Originating station or beacon | Memory or linked-record glyph |
| Review and escalation | Producer station or beacon | Reviewer station or human-review glyph |
| Chat | Comms dock | Suggested visible station, local to the requesting user for drafts |
| Context | Context glyph at beacon | Requesting station |

Shadow, abstention and privacy rules take precedence over this table. A stale or cancelled evaluation uses a muted hollow circle at the beacon. Reserve bright arrival markers for valid recommendations. Only actual dispatch updates station work state.

Implement the sprite sheet as original indexed pixel frames in a dedicated module or transparent local asset. Animate frame changes with stepped timing and translate the wrapper along a quadratic curve. Mirror only the sprite when traveling left. Use a shared animation clock, stable decision keys and a bounded trail pool. Avoid per-frame React state updates. Pause on hidden tabs and release observers on teardown.

Add a compact, keyboard-accessible recent-decisions control near the dock. Selecting an entry opens its inspector without selecting a station or stealing composer focus. The animation layer never captures clicks. Provide a replay button for a single permitted event using local UI state only. Replays never generate new evaluations, metrics or audit events.

## 14. Implementation order and ownership boundaries

1. **Baseline fixtures and adapter spike.** Capture current routing order and denial paths. Prove Laya can return valid choices on the target machine. Record cold start, warm latency, peak memory and supported option counts. Decide supported profile limits from these measurements.
2. **Registry and configuration.** Implement fixture profiles, strict configuration, local provisioning, lifecycle, model switching and global disable. Test clean installs and missing weights before enabling the real adapter.
3. **Store and service.** Add settings, evaluations, outcomes, redacted projections, retention and restart cleanup. Test transaction boundaries and event deduplication before introducing background work.
4. **Routing and API.** Implement Shadow and explicit Advisory evaluation, then dashboard API, SDKs, MCP and CLI. Regenerate contracts. Keep existing routing clients compatible.
5. **Dashboard and Workfloor.** Ship settings, inspector, task suggestions, fairy event feed, original sprite assets and Example fixtures. Verify a replay cannot issue a command.
6. **Controlled automation.** Compare reviewed outcomes, set operator-approved thresholds and enable exact-pair reranking in one opted-in workspace. Verify rollback while an evaluation is in flight.
7. **Additional strategies.** Deliver complexity and runtime selection first, then priority, planning, blockers and handoffs. Follow with memory classification, retention, conflict, review, chat, duplicate and context integrations. Each package must pass its own release checks before it can influence work.
8. **Operational release.** Verify offline installation, backup and restore, profile removal, container isolation, monitoring and documentation. Publish measured limitations and keep automatic modes opt-in.

## 15. End-to-end acceptance scenarios

| Scenario | Required result |
| --- | --- |
| Fresh installation without weights | Laya is preselected, Off is effective, existing routing works and no download occurs |
| Second approved profile installed | Operator can select it globally within the workspace or for one strategy. Other projects remain unchanged |
| Model changed during inference | Old selection cannot apply. Inspector preserves the original revision. New model starts in Shadow |
| Android certificate task | Shadow records both ranks, Advisory shows a specialist, Automatic still requires a valid current pair |
| Model crash or invalid option | Existing deterministic behavior continues. One safe fallback record appears without a false success |
| Visibility revoked | History, metrics, event payload and inspector cease exposing the restricted evidence or destination |
| Concurrent goal workers | A single canonical claim wins. No model output bypasses leases or duplicates execution |
| Memory contradiction | Reviewer sees authorized evidence. Neither memory becomes verified or deleted automatically |
| Private chat draft | No other session receives draft content or fairy event. Explicit recipient and attachments survive |
| Burst, reconnect and replay | Live decisions are deduplicated, excess activity is counted, replay is local and the dock remains usable |
| Reduced motion and mobile | Static glyphs and readable history replace travel. Both hosts fit the viewport without console errors |
| Global disable and restore | In-flight output is invalidated, no further calls occur and missing profiles remain unavailable after restore |

Completion requires recorded test results, reviewed screenshots and animation captures, measured pilot results, updated contracts and an exercised rollback procedure. A strategy that lacks sufficient evaluation evidence remains available only within its validated mode ceiling.
