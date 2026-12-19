# Local decision models

Hivemind can ask a local model to choose from server-defined options. Only administrators can configure, invoke and inspect decisions. Models have no tools, receive no credentials and cannot grant authority. Existing workspaces start **Off**. Laya is the default selection. Optional adapters run in the Hivemind process on CPU: TAMEV from the `decisions` extra and Laya from the `laya` extra, or Laya over a loopback `laya-serve`.

## Try TAMEV on Windows

From the repository root in PowerShell, skip the clone if the checkout already exists.

```powershell
git clone https://huggingface.co/Tamkimd/tamev-micro-minilm .hivemind-test-model/tamev-micro-minilm
git -C .hivemind-test-model/tamev-micro-minilm checkout c1b95679390911748aad57f634bed70e5f87a084
uv sync --locked --extra decisions --inexact
.venv/Scripts/python.exe scripts/benchmark_decisions.py .hivemind-test-model/tamev-micro-minilm
```

Install Git LFS before cloning. The complete repository contains several formats. Inference reads only the pinned tokenizer and INT8 ONNX artifact, verifies both SHA-256 hashes and runs without importing the model repository's Python code. The paths are relative to the server working directory. Prefer absolute paths for production.

Copy [the integration example](../examples/decisions.json) to a private configuration file. For TAMEV alone, remove the Laya profile and set `default_profile` to `tamev-cpu`. The example opts into the existing capability routing policy, including worker-only and declaration requirements. Merge with your existing operator configuration carefully. Skip capability routing if you only want non-routing strategies.

```powershell
.venv/Scripts/python.exe scripts/serve_ui.py --agent-integrations .hivemind-data/decisions.json --no-open
```

Open Administration > Decisions or click the pixel fairy in Workfloor. Select the profile, run **Test model**, enable a strategy and save in Shadow. Select a task in Task Runs, open Decisions and evaluate it. Agent routing requires at least two visible, eligible declared task workers. Ordinary demo stations do not meet that requirement. Use complexity to test a task without workers.

## Try embedded Laya on Windows

The optional `laya` extra loads a pinned Laya checkout inside the Hivemind process, with no separate server. Only the root English checkpoint is used; this build does not pin the multilingual subfolder.

```powershell
git clone https://huggingface.co/convaiinnovations/laya .hivemind-test-model/laya
git -C .hivemind-test-model/laya checkout ed6524f5ce8961e6b8dbd25004fa9b8ac8e80ec5
uv sync --locked --extra laya --inexact
.venv/Scripts/python.exe scripts/benchmark_decisions.py --laya-dir .hivemind-test-model/laya
```

Add a directory profile with the full 40 character checkout commit as its pinned revision:

```json
"laya-embedded": {
  "model": "convaiinnovations/laya",
  "revision": "ed6524f5ce8961e6b8dbd25004fa9b8ac8e80ec5",
  "directory": ".hivemind-test-model/laya"
}
```

The server starts a background warm-up thread for embedded Laya profiles and still loads lazily on first use if warm-up has not finished. Cold load took about 12 s on CPU here and each prediction about 0.4-0.5 s; predictions on one model are serialized by a lock. If the first call arrives before warm-up completes and `timeout_ms` is short, it can fall back on timeout; raise `timeout_ms` (up to 10000) or wait after startup. A directory profile cannot also set `port`, and its revision must be a 40 character lowercase hex commit. The `laya` extra is separate from `decisions`; the container build arg is `WITH_LAYA=1`.

## Laya or another local Jev-compatible service

Provision [Laya](https://huggingface.co/convaiinnovations/laya) separately. Use a trusted, loopback-only inference service with local weights and a pinned revision. Do not expose a default all-interface listener. Configure its port and real revision in the trusted JSON. Only the administrator provisioning the service can attest to its actual checkpoint. The HTTP adapter cannot verify that checkpoint remotely. The service must accept local requests without an authorization header.

From a pinned Laya checkout (for example commit `ed6524f5ce8961e6b8dbd25004fa9b8ac8e80ec5`), install `laya[serve]` into a separate environment and start a loopback-only server pointed at the local weights:

```powershell
$env:LAYA_HOST="127.0.0.1"; $env:LAYA_PORT="8137"; $env:LAYA_VEGA_DEFAULT="0"; $env:LAYA_PRELOAD="1"; $env:LAYA_MODELS="english"
$env:HF_HUB_OFFLINE="1"
$env:LAYA_EXTRA_MODELS='{"english":"C:/path/to/laya","multilingual":"C:/path/to/laya/multilingual","typed-decisions":"C:/path/to/laya/typed-decisions"}'
laya-serve
```

`LAYA_EXTRA_MODELS` re-points the bundled checkpoint names at the pinned local checkout, so startup and inference need no Hub download; keep `HF_HUB_OFFLINE=1` to prove it. `LAYA_MODELS=english` preloads only the English encoder. The server's default `LAYA_HOST` is `0.0.0.0`, so set the loopback address explicitly. Leave `LAYA_API_KEY` unset on the listener this adapter uses, because the adapter sends no `Authorization` header.

Hivemind posts a bounded choice question to `127.0.0.1:<port>/v1/systemone` without proxy discovery or redirects. The expected answer is `answers.selection.choice` plus optional numeric `confidence`. Do not configure an untrusted listener. A local process listening on that port can read submitted text. The synthetic test sends only an apple color question. Embedded TAMEV requires no listener.

A real Laya answer carries `probabilities`, `confidence`, `answer_confidence` and, from `laya-serve`, `x_jev_confidence` plus a `routing` block. The adapter maps `probabilities` (renormalized to sum to one, including the injected `abstain` option) into `scores`, reports the winning margin from those scores, discards routing metadata, and resolves the confidence field in this order: served `x_jev_confidence`, then `laya.confidence.jev_confidence` computed from the probabilities, then `answer_confidence`, then Laya's own `confidence`. A provider confidence is no longer required to equal the top probability; the engine still requires the chosen option to be the distribution argmax, finite scores in [0, 1] and scores summing to one.

On the eight-task routing smoke set (16 calls including reversed option order), all three confidence fields chose the same 8 of 8 correct options. Forward-order ranges and counts:

| Field | Range | Count >= 0.70 | Count >= 0.85 |
| --- | --- | --- | --- |
| Laya `confidence` | 0.19-0.69 | 0 | 0 |
| `answer_confidence` | 0.46-0.89 | 6 | 1 |
| `x_jev_confidence` | 0.33-0.86 | 4 | 1 |

The adapter uses `x_jev_confidence` because it keeps the Jev-compatible threshold meaning while tracking `answer_confidence` monotonically. Those numbers came from the `laya-serve` runtime stack (torch 2.16, transformers 5.27). The embedded path on the project pins (torch 2.14, transformers 5.19) produced slightly different probabilities: still 8 of 8 correct, warm median about 407 ms, maximum confidence 0.83 so 0 eligible at 0.85. Validate thresholds against the exact deployed stack and checkpoint.

## Modes and safeguards

- Off disables evaluations for a workspace. Disabling either trusted switch prevents all model calls, including probes. Save Off before removing a provider.
- Shadow records comparisons without changing ranking. Changing active profiles or the strategy selection resets usage to Shadow. Save again after reviewing results to request a higher mode.
- Advisory allows suggestions and explicit draft recipient previews. Check **Evaluate recent items** only if local processing of existing visible records is intended. Background work requires a running worker, rechecks the configuring administrator, skips demo records, checks the 12 most recent records of each eligible kind and scans the 64 most recently updated background-enabled workspace settings rows per pass. Pair comparisons remain manual.
- Automatic is available only for agent routing if the operator raises its `max_mode` to `automatic`. The default minimum confidence is 0.85. Validate thresholds for the actual profile before changing this setting. Other strategies stay at most advisory. An administrative goal tick can preselect the first ready task. `GoalRunner` scheduled ticks pass dispatch and a deterministic tick key built from the goal, plan and settings revisions, the goal epoch, trusted policy state, the ready task identity and revision, and a 30 second time bucket. An unchanged pass reuses its ledger entry without another provider call, and each pass performs a bounded wait of the policy timeout plus a short margin before the canonical tick, so a slow provider delays the pass only by that bound. Only a matching, fresh task, policy and candidate snapshot within 30 seconds may influence ordering.
- Effective settings: `GET` and `PUT /decision-settings` include an `effective` object with the workspace `mode` and, for each selected strategy, `{mode, max_mode, min_confidence, min_margin, available}`. `effective.mode` is `off` when the stored mode is `off` or no selected strategy is available; otherwise it is the highest clamped mode among the available selected strategies. Per-strategy ceilings: `agent_routing` may reach `automatic` only when trusted policy raises its `max_mode`; every other strategy is capped at `advisory`. The reported `max_mode` is the effective ceiling after those caps and after the stale trusted-policy digest clamp to shadow, so it can be lower than the raw policy value. A selected strategy whose trusted policy entry is missing or disabled is reported as unavailable, and in Off mode every selected strategy is reported unavailable with `mode` set to `null`.
- Configure validation: unknown strategy keys are rejected with 422 `invalid_strategy` in every mode, including Off. When the mode is not Off, the selected profile and any per-strategy override profile must exist in trusted policy; an override profile missing from trusted policy returns 409.
- Missing or malformed results, timeouts, saturation, abstention, stale inputs or low automatic confidence leave deterministic routing intact. At most two concurrent provider calls run per process. A timed-out call returns fallback while its late provider thread continues until it returns and keeps its concurrency slot until then, so its late answer cannot apply. The synthetic test probe and the recipient preview share that bound and are not rate limited beyond it.
- Routing order: dispatch ordering passes the ranked candidates through `order()`, which uses only the newest fresh (under 30 seconds) `automatic` `agent_routing` evaluation for that exact task source whose recomputed snapshot still matches. A newer manual, shadow or advisory row, a stale row or a row whose snapshot no longer matches never reorders candidates. Existing worker capability, lease, claim, budget, hold and dispatch gates still decide whether work starts.
- The local history window defaults to 500 evaluations per workspace. Metrics summarize the visible subset of the newest 200 stored evaluations, report the sample size and report unknown outcomes as unknown. Observed routing outcomes come from task attempt history. Matching assignments are correlations, not measured improvement. Unknown confidence, latency and missing evidence remain unknown. The events feed returns at most 200 events per poll page, ascending after a cursor, and projects no application or outcome state beyond the observed routing outcome from task attempt history. Model input text is excluded from decision records. Normal command receipts and backups follow their own retention rules.

## Strategy inputs

| Strategy | Source | Result |
| --- | --- | --- |
| agent_routing | queued task | eligible agent and run |
| complexity | task or board card | reasoning tier or review category |
| priority | task or board card | urgency suggestion |
| decomposition | task, board card or goal | single, split or clarify |
| blocker | task with enabled blocker explanations | blocker classification |
| handoff | task | continue, defer, delegate, Nexus or human |
| memory_classification | active memory | proposed label |
| retention | active memory | temporary, candidate or review |
| conflict | two visible memories | compatible, conflicting or uncertain |
| review | artifact or task | routine, specialist or human |
| chat | message or Workfloor message | intent classification |
| duplicate | two tasks, cards or memories of the same kind | duplicate, related or unrelated |
| context | task and memory, artifact or task | relevance assessment |

Use `reasoning_profiles` in the decision policy to map routine, standard and complex to existing worker profile names. Hints require matching project and runtime, permitted model calls, compatible tools and a passing budget check. No worker is provisioned. Sensitive and ambiguous classifications recommend human or Nexus review. Suggestions never verify memory, change retention, resolve conflicts, reorder queues or alter a context packet.

Memory strategies (`conflict`, `duplicate`, `retention` and `memory_classification`) include bounded memory scope and validity facts when the referenced item is a memory: `scope_kind`, `scope_owner_id`, `created_at`, `updated_at`, `valid_from` and `valid_until`. Each is a string of at most 64 characters and is omitted when absent. The `priority` input includes the task priority and its dependency count and, when blocker explanations are enabled, the recorded blocker codes and count. The `handoff` input includes reported progress and whether a checkpoint is available; `blocker` requires blocker explanations and at least one recorded blocker.

Paired strategies take `other` with the same reference shape. `duplicate` pairs default the second source to the same kind as the first, `conflict` pairs compare two memories and `context` pairs accept a second memory, artifact or task. The inspector selects the matching default kind when the strategy changes.

## Operator tools

`hivemind decisions status`, `profiles`, `history`, `metrics` and `test --profile tamev-cpu` use the configured local owner connection. `history` accepts `--before <sequence>` and `--limit <count>` to page older evaluations. For evaluation, pass `hivemind decisions evaluate --request request.json --key <unique-key>`. Reuse a key only for the same command. An in-progress or expired reservation cannot trigger another inference on replay. A refused decision command prints `Operation refused: <error-code>` to stderr and exits 1, and an unreachable server prints a clean unavailable message and exits 1, never a traceback.

```json
{"strategy":"complexity","source":{"kind":"task","id":"task_example","revision":1}}
```

For pair comparisons add `other` with the same reference shape. See [HTTP endpoints](endpoints.md) and [MCP](MCP.md). The Python and TypeScript clients expose evaluation, history, detail, status and metrics.

## Workfloor

A pixel fairy travels on a new decision. Cyan means advisory, violet means shadow, green means automatic selection and amber means fallback or abstention. A targeted flight lands on a station only when that station is visible: it must be connected, not hidden, not a filtered dim and not a despawn ghost. Otherwise, and for shadow, fallback, abstention and station-less flights, the flight uses the beacon anchor instead. Flights carry the decision id in the accessible reader, which keeps the last three entries. Decisions that queue, expire or are skipped while flight slots are busy raise an overflow count with a small clear control. With reduced motion, Workfloor shows a static status badge and the reader entries instead of animated flights. Motion can also be disabled per device. Clicking the fairy opens the inspector focused on the last stored decision event id (preview and demo flights are excluded). The inspector filters by mode, status, source id, free text and disagreements, shows the effective mode and per-strategy limits, reports when policy clamps the requested mode, handles a 412 conflict by refreshing the settings, shows policy-disabled strategies as unavailable rows that can be removed, and shows the Test model status and reason. Demo flights come only from the Example workspace. The Android dashboard uses the same WebView surface.

For a private preview, expand the comms dock with a typed floor draft, no mentions and advisory chat enabled. Click Suggest recipient, review the proposed agent and explicitly apply it. Errors distinguish disabled local models, the advisory chat requirement, a floor with no visible recipients and transient failures, and a failed suggestion never changes the draft. Preview does not persist or send the draft, and its private flight is launched only after the suggested agent is confirmed visible on the floor. The operator packet still flies only after a successful send.

## Known limitations

Only `agent_routing` has a workflow integration. Automatic preselection runs during scheduled goal ticks, and manual evaluation surfaces in task, board and run views. Only `chat` has a private recipient-preview surface. The other eleven strategies are advisory classification evaluations available through the admin inspector, HTTP API, CLI, SDK and MCP. They do not mutate workflows and have no dedicated workflow UI: there is no scheduling priority reordering, no decomposition proposal creation or approval path, no blocker escalation request draft, no handoff action types, no memory classification tag, retention grouping or conflict pair display in MemoryReview beyond the advisory inspector trigger, no review automation triage hook, no duplicate relation commands, and no context assembly reranking. The safety boundary is unchanged: suggestions never verify memory, change retention, resolve conflicts, reorder queues, alter context packets or start work.

Phase 6 evidence is pending. There are no pilot measurements, no calibration, no reviewer-approved promotion thresholds and no recorded model comparison. `scripts/benchmark_decisions.py` is a smoke benchmark only and cannot calibrate production routing. Automatic mode therefore remains unvalidated and requires explicit trusted policy approval with `max_mode` set to `automatic`.

The inspector shows what a projection contains and no more. `agent_routing` projections do not expose other candidates' ids or raw score maps, and worker aliases are dropped, so the inspector shows the recommendation and, for non-pair strategies, the available score details without inventing a rationale.

The events feed returns at most 200 events per poll page and keeps no application or outcome linkage beyond the observed routing outcome from task attempt history. There is no excess or overflow count for hidden or dropped rows beyond cursor paging.

Scheduled goal preselection is best-effort and bounded by the policy timeout. A late provider thread may still finish in the background after the bounded wait returns.

The TAMEV calibration exponents are fixed per option-count constants in `hivemind/decision_engine.py` tuned on synthetic smoke examples. They are not a calibrated production model.

Administrators are global in this single-owner design, so an administrator can read every project's decision history. Non-administrator principals are denied, and decision rows are admin-only in store visibility.

## Reproducibility

Run `scripts/benchmark_decisions.py` with the TAMEV checkout path, with `--laya-dir <checkout>` for embedded Laya (requires the `laya` extra), or with `--laya-port <port> --laya-revision <commit>` against a loopback `laya-serve` built from a pinned Laya checkout, to measure cold and warm inference, eight synthetic labels and order reversal. Measured CPU smoke runs of the cloned English checkpoint at commit `ed6524f5ce8961e6b8dbd25004fa9b8ac8e80ec5`: embedded Laya answered 8 of 8 tasks against 2 of 8 for the fixed-order baseline, 0 of 8 reached the default 0.85 confidence, warm median 407 ms, model load 11.7 s; through `laya-serve` it answered 8 of 8 with 1 of 8 reaching 0.85, one abstention after option-order reversal and warm median 424 ms. TAMEV answered 3 of 8 with warm median 26 ms. These are single synthetic smoke samples, not pilot evidence. These smoke examples cannot calibrate production routing. Set `HIVEMIND_TEST_TAMEV` to that directory or `HIVEMIND_TEST_LAYA` to the Laya checkout when running `tests/test_decisions.py` for the real-model integration checks. Normal tests use offline fixtures. Keep model files out of backups of the canonical store and reprovision them independently after restore.
