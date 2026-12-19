# Local decision models

Hivemind can ask a local model to choose from server-defined options. Only administrators can configure, invoke and inspect decisions. Models have no tools, receive no credentials and cannot grant authority. Existing workspaces start **Off**. Laya is the default selection. The optional TAMEV adapter runs in the Hivemind process on CPU.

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

## Laya or another local Jev-compatible service

Provision [Laya](https://huggingface.co/convaiinnovations/laya) separately. Use a trusted, loopback-only inference service with local weights and a pinned revision. Do not expose a default all-interface listener. Configure its port and real revision in the trusted JSON. Only the administrator provisioning the service can attest to its actual checkpoint. The HTTP adapter cannot verify that checkpoint remotely. The service must accept local requests without an authorization header.

Hivemind posts a bounded choice question to `127.0.0.1:<port>/v1/systemone` without proxy discovery or redirects. The expected answer is `answers.selection.choice` plus optional numeric `confidence`. Do not configure an untrusted listener. A local process listening on that port can read submitted text. The synthetic test sends only an apple color question. Embedded TAMEV requires no listener.

## Modes and safeguards

- Off disables evaluations for a workspace. Disabling either trusted switch prevents all model calls, including probes. Save Off before removing a provider.
- Shadow records comparisons without changing ranking. Changing active profiles or the strategy selection resets usage to Shadow. Save again after reviewing results to request a higher mode.
- Advisory allows suggestions and explicit draft recipient previews. Check **Evaluate recent items** only if local processing of existing visible records is intended. Background work requires a running worker, rechecks the configuring administrator, skips demo records and checks the 12 most recent records of each eligible kind. Pair comparisons remain manual.
- Automatic is available only for agent routing if the operator raises its `max_mode` to `automatic`. The default minimum confidence is 0.85. Validate thresholds for the actual profile before changing this setting. Other strategies stay at most advisory. An administrative goal tick can preselect the first ready task. Only a matching, fresh task, policy and candidate snapshot within 30 seconds may influence ordering. Existing worker capability, lease, claim, budget, hold and dispatch gates still decide whether work starts.
- Missing or malformed results, timeouts, saturation, abstention, stale inputs or low automatic confidence leave deterministic routing intact. Two concurrent provider calls are allowed. A timed-out inference may finish in the background, but its late answer cannot apply.
- The local history window defaults to 500 evaluations per workspace. Metrics summarize the newest 200 visible records. Observed routing outcomes come from task attempt history. Matching assignments are correlations. Unknown confidence and missing evidence remain unknown. Model input text is excluded from decision records. Normal command receipts and backups follow their own retention rules.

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

## Operator tools

`hivemind decisions status`, `profiles`, `history`, `metrics` and `test --profile tamev-cpu` use the configured local owner connection. For evaluation, pass `hivemind decisions evaluate --request request.json --key <unique-key>`. Reuse a key only for the same command. An in-progress or expired reservation cannot trigger another inference on replay.

```json
{"strategy":"complexity","source":{"kind":"task","id":"task_example","revision":1}}
```

For pair comparisons add `other` with the same reference shape. See [HTTP endpoints](endpoints.md) and [MCP](MCP.md). The Python and TypeScript clients expose evaluation, history, detail, status and metrics.

## Workfloor

A pixel fairy travels on a new decision. Cyan means advisory, violet means shadow, green means automatic selection and amber means fallback or abstention. Only visible target stations receive a targeted flight. Other flights orbit the beacon. The inspector replays locally. Motion can be disabled per device and follows reduced-motion preferences. The Android dashboard uses the same WebView surface.

For a private preview, expand the comms dock with a typed floor draft, no mentions and advisory chat enabled. Click Suggest recipient, review the proposed agent and explicitly apply it. Preview does not persist or send the draft. The operator packet still flies only after a successful send.

## Reproducibility

Run `scripts/benchmark_decisions.py` with the checkout path to measure cold and warm inference, eight synthetic labels and order reversal. These smoke examples cannot calibrate production routing. Set `HIVEMIND_TEST_TAMEV` to that directory when running `tests/test_decisions.py` for the real-model integration check. Normal tests use offline fixtures. Keep model files out of backups of the canonical store and reprovision them independently after restore.
