# Objective task verification

A second, separate resource records what a producing agent *reports* about a task
execution and what an *independent* reviewer concludes after local trusted checks.
The module is `hivemind/verification.py`; it is installed by the host application and
does not modify task state, memory, claims, controls, or any other domain.

This is a local, single-administrative-domain milestone. There is no sandbox, no
privilege escalation, no downloaded code, no remote write, and no paid agent session.
Every limit below is a real limit of this implementation.

## Reported completion is not verification

`POST /v1/tasks/{id}:checkpoint` with `status: "completed"` is a self-report. The task
record keeps that meaning. Verification adds a distinct resource whose own status is
`pending`, `needs_corrections`, `verified`, or `rejected`, and never rewrites the task,
never releases claims, and never creates or promotes a memory.

Producer-supplied text is stored as an attestation with `trust: "self_reported"` and
`objective: false`:

- `reported.completion_claimed`, `reported.summary`, `reported.reported_by_agent_id`.
- `test_evidence[]` entries carry `name`, `outcome` (`pass`/`fail`/`unknown`), optional
  `detail`, plus `trust: "self_reported"` and `objective: false`.

Self-reported evidence can only ever obstruct a decision:

- A reported `fail` blocks `verified` (`reported_test_failure`) until it is resolved.
- A reported `pass` is never sufficient. `verified` additionally requires at least one
  trusted local check with exit code 0 and no trusted check that failed
  (`trusted_check_required`, `trusted_check_failed`).
- Omitted or hidden failures are not detected, because self-reports are not trusted and
  are not compared against the workspace.

A verification view exposes both halves explicitly: `reported_completion` (boolean, from
the producer) and `independently_verified` (boolean, true only when the stored status is
`verified`, the reviewer agent is recorded, and the pinned evidence is still available).

## Submission

`POST /v1/verifications`

```json
{
  "task_id": "tsk_export",
  "run_id": "run_worker_1",
  "execution_id": "execution_...",
  "completion_claimed": true,
  "summary": "Export implemented; unit tests reported passing",
  "artifact_refs": [{"kind": "artifact", "id": "art_patch", "revision": 1}],
  "test_evidence": [{"name": "unit", "outcome": "pass", "detail": "agent-reported"}]
}
```

The submission is bound to authoritative state, not to caller claims:

- The task is read through the caller's authorization; `run_id` must belong to the
  producing agent, the same project, and must not be terminal (`terminal_run`).
- `execution_id` must match the task's current execution and that execution's run
  (`task_execution_required`, `stale_task_execution`). A recovered or replaced execution
  cannot be extended by the old verification.
- `artifact_refs` accept only `artifact` and `board_post`, are re-validated with the
  shared evidence rules, and are pinned to the current revision. Unpinned references are
  filled with the current revision. A task cannot reference itself
  (`self_evidence_forbidden`).
- Private evidence is refused: evidence private to another agent is invisible (`not_found`),
  and evidence private to the producer is rejected (`evidence_scope_violation`, 403).
- One *open* verification (status `pending` or `needs_corrections`) may exist per
  (task, execution); a second attempt returns `verification_open`. Rejected or verified
  verifications are immutable history and do not block a fresh submission.

`POST /v1/verifications/{id}:update` amends a `pending` submission by the producing
agent (an administrator may also act).
It restates `artifact_refs` and `test_evidence` completely, is bound to the same
execution, and is revision fenced. Decided verifications cannot be amended
(`verification_not_editable`).

Reads: `GET /v1/verifications/{id}` and
`GET /v1/verifications?project_id=&task_id=&status=`. The list is bounded to 1,000
recent verifications per project and is a bounded scan, not a scheduler.

## Reviewer assignment

`POST /v1/verifications/{id}:assign-reviewer` with `expected_revision` and
`reviewer_agent_id`.

- The reviewer must be a registered agent in the same project, and must differ from the
  producing agent (`reviewer_must_differ_from_producer`).
- Assigners: an administrator or human principal, or the producing agent requesting a
  reviewer. Unrelated agents and observers are refused (`reviewer_assignment_forbidden`).
  A reviewer agent cannot assign itself.
- Assignment is possible while the verification is `pending` or `needs_corrections`, so a
  second reviewer can take over after corrections. Decided verifications cannot be
  reassigned (`verification_decided`; this check runs before the other assignment
  checks). With the default quorum of 1 assigning a different reviewer replaces the
  single reviewer; with a quorum above 1 assignments accumulate up to
  `required_reviews` (see [multi-reviewer quorum](#multi-reviewer-quorum)).

`POST /v1/verifications/{id}:decide` with `expected_revision`, `decision`, `reason`,
`correction_items` (required for `needs_corrections`) and optional `reviewer_agent_id`.

- A decision requires an assigned reviewer (`reviewer_assignment_required`) and the
  caller must be able to represent that reviewer agent (`forbidden`). An administrative
  principal may record the decision, but a principal that represents the producing agent
  cannot (`self_review_forbidden`), and the reviewer agent must still differ from the
  producer. The voting reviewer is the optional `reviewer_agent_id` when supplied (it
  must be assigned, else `409 reviewer_not_assigned`), else the caller's own agent when
  it is assigned, else the single assigned reviewer; when several reviewers are assigned
  and none is named the request answers `422 reviewer_agent_id_required`.
- `verified` requires: no open corrections, all pinned evidence currently available, no
  producer-reported failing test, at least one trusted check with exit code 0, and no
  failing trusted check.
- `rejected` is terminal and may be recorded even while corrections are open.
- `needs_corrections` requires at least one correction item and is bounded by a cycle
  limit (default 5, `correction_limit_reached`). A second correction cannot be stacked
  while one is open (`corrections_open`).
- The decision is recorded in `review` (`decision`, `reviewer_agent_id`,
  `decided_by_principal_id`, `decided_at`, `reason`, `trust: "independent_review"`).

### Recusal and reviewer workload

- `POST /v1/verifications/{id}:recuse` with `expected_revision` and optional
  `reviewer_agent_id` lets an administrator or an assigned reviewer agent recuse one
  reviewer. The terminal check runs first: a decided verification answers `409
  verification_decided` before reviewer resolution. An explicit `reviewer_agent_id`
  must be assigned (`409 reviewer_not_assigned`) and must be representable by the caller
  (`403 forbidden` otherwise). Without an explicit id the caller's own agent is used
  when it is assigned; otherwise a single assigned reviewer may be recused only by an
  administrator (other roles answer `403 forbidden`); when several reviewers are
  assigned and none is named an administrator answers `422
  reviewer_agent_id_required` (other unassigned roles answer `403 forbidden`), and an
  unassigned verification answers `409 reviewer_not_assigned`. Recusal appends the agent
  id to `recused_reviewer_agent_ids` (at most 16, `422 recusal_limit_reached`), removes
  the reviewer from `assigned_reviewer_agent_ids`, moves `reviewer_agent_id` to the next
  assigned reviewer (null when none remain), clears `assignment` when the primary
  changes or none remain, and withdraws only that reviewer's own `review_votes`
  entries. A later `:assign-reviewer` for a recused agent answers `409
  reviewer_recused`. Every view includes `recused_reviewer_agent_ids` (empty list when
  none).
- Review automation policy also carries `excluded_reviewer_agent_ids` (up to 128 unique
  agent ids that are never selected), and a reviewer cannot receive more than
  `max_reviews_per_reviewer_per_tick` decisions in one tick (default 2, range 1..16);
  pending items that only have capped reviewers wait as `waiting_independent_reviewer`
  (or `waiting_review_quorum` under a quorum policy).
- `GET /v1/projects/{id}/reviewer-stats` is an admin or human operator read-only view of
  per-reviewer workload: for each recorded `reviewer_agent_id`, `assigned` total and
  counts in `pending`, `verified`, `rejected` and `needs_corrections`, computed from up
  to 1,000 recent visible verifications with a `truncated` flag. It is counts only, with
  no score, ranking or model output.

## Multi-reviewer quorum

Verification supports an opt-in quorum policy:

```python
from hivemind import verification
from hivemind.verification import VerificationPolicy

domain = verification.install(app, policy=VerificationPolicy(quorum=2))
```

`quorum` must be a real integer from 1 to 3 (default 1; a boolean or any other value
raises `ValueError`). With the default policy every decision path is unchanged from the
single-reviewer flow. The private integration configuration selects the same policy with
the `verification_review` section (`{"quorum": 2}`, only that strict integer key is
accepted), merged into `options["verification"]["policy"]` alongside the `verification`
verifier section.

With `quorum` above 1:

- A submission snapshots `required_reviews` equal to the policy quorum, starts with
  `assigned_reviewer_agent_ids: []` and `review_votes: []`, and keeps `reviewer_agent_id`
  as the first assigned reviewer (or null). `required_reviews` is snapshotted at
  submission, so a later policy change does not retroactively block or complete an open
  verification.
- `:assign-reviewer` appends distinct reviewer agent ids to `assigned_reviewer_agent_ids`
  up to `required_reviews`; re-assigning an existing reviewer is idempotent and a further
  distinct reviewer answers `409 reviewer_quorum_full`. The other assignment rules
  (same-project reviewer, `reviewer_must_differ_from_producer`, `reviewer_recused`,
  `reviewer_assignment_forbidden`, `verification_decided`) still apply. With the default
  quorum 1 assigning a different reviewer still replaces the single reviewer, as before.
- `:decide` accepts an optional `reviewer_agent_id`. The voting reviewer is that id
  (which must be assigned, else `409 reviewer_not_assigned`), else the caller's own agent
  when it is assigned, else the single assigned reviewer; when several reviewers are
  assigned and none is named the request answers `422 reviewer_agent_id_required`. The
  caller must still be able to represent the voting reviewer (`forbidden` otherwise).
- Every vote is recorded in `review_votes` with exactly `reviewer_agent_id`, `decision`,
  `reason`, `decided_by_principal_id`, `decided_at` and `trust` (`independent_review`).
  A reviewer may replace their own vote while the verification is open and is never
  counted twice; stored votes are bounded to the newest 8 entries.
- `rejected` and `needs_corrections` remain terminal on a single vote from any assigned
  reviewer.
- `verified` finalizes only when at least `required_reviews` distinct reviewer agents
  voted `verified`; the stored `review` then carries `quorum` (the requirement) and
  `votes` (the count of distinct verified votes). Before that the request returns the
  saved pending verification view with the new vote and status still `pending`. On a
  fresh submission `review` is null, and it is not replaced while the quorum is open;
  after a correction cycle resolves, the previous `review` dict from the
  `needs_corrections` decision may remain until a new decision replaces it. The view
  reports `quorum_remaining` (0 for terminal statuses, otherwise `required_reviews`
  minus the number of distinct verified votes). Producer self-review, evidence
  availability, reported failures, trusted-check gates and correction checks apply to
  every vote exactly as for the single-reviewer flow; in particular a `verified` vote
  while pinned evidence is unavailable answers `422 evidence_unavailable`.
- Recording a trusted check (`:check`), amending a pending submission (`:update`) or
  resolving a correction (`POST /v1/corrections/{correction_id}:resolve`) clears `review_votes`
  because the underlying checks or evidence changed; existing reviewer assignments are
  kept.
- `:recuse` with a quorum verification removes the recusing reviewer from
  `assigned_reviewer_agent_ids` and drops only that reviewer's own `review_votes`
  entries; other reviewers' votes remain. Recusal error ordering and resolution rules are
  described under [recusal and reviewer workload](#recusal-and-reviewer-workload).

Every verification view includes `assigned_reviewer_agent_ids`, `required_reviews`,
`review_votes` and `quorum_remaining`. Review automation with a quorum policy assigns
every needed distinct reviewer first, records the configured trusted checks once (which
clears any prior votes), then votes as each distinct reviewer principal; when fewer than
`required_reviews` eligible reviewers (after producer exclusion, exclusions, recusal and
the per-tick per-reviewer cap) exist it reports `state: "waiting_review_quorum"` with
`eligible` and `required` and writes nothing, while decided quorum results include
`votes` and `required`. The single-reviewer flow uses
`waiting_independent_reviewer` when no eligible reviewer is available and
`evidence_unavailable` when pinned evidence cannot be read; the quorum flow reports
`evidence_unavailable` before attempting assignment or voting. Preview items include
`required_reviews` when it is above 1. The automated tick is operator-configured server
side; the dashboard preview and tick buttons require an admin or human operator (see
[dashboard automation](dashboard-automation.md)).

## Trusted local verifier

`TrustedVerifier(workspace_root, checks, *, runner=None, timeout=60, max_output_bytes=65536,
max_file_bytes=1048576, extra_environment=None)`.

`checks` maps a check name to an operator-supplied argv array. Agents never supply a
command, a flag, an interpreter, or a shell string; a request can only name an
allowlisted entry.

Enforced properties:

- `shell=False` always; no `sh -c`, no inline source flags (`-c`, `-e`, `--eval`,
  `-command`, `/c`, `/k`, `-encodedCommand`, interactive flags), no shell programs as
  `argv[0]`, no `..` in the program path, no URL-like arguments (nothing is downloaded).
- Working directory is the resolved workspace root; every declared artifact path is
  normalized workspace-relative and resolved, and a path that escapes the root (including
  via symlink) is refused (`artifact_path_escape`, `invalid_artifact_path`).
- The environment is rebuilt from a fixed allowlist of variables plus explicit
  `extra_environment` entries; arbitrary inherited variables (secrets, tokens) are dropped.
- `stdin` is `DEVNULL`, output is captured, and the run is bounded by `timeout` (at most
  600 s). A timeout is recorded, not raised.
- Each run records `argv`, `cwd`, `returncode`, `timed_out`, `duration_ms`, full-stream
  `stdout_sha256`/`stderr_sha256` with byte counts, truncated text (`max_output_bytes`),
  and declared artifacts with `sha256`/`byte_size` (or `missing`/`skipped`).
- `ok` means exit code 0, no timeout, and no internal error. A broken check is recorded
  with `error` instead of failing the request.
- An injected `runner` may replace the subprocess: it receives a frozen `TrustedCommand`
  (`name`, `argv`, `cwd`, `timeout`) and returns `(returncode, stdout, stderr)` or an
  object with those attributes; raising `TimeoutError` records a timeout. This is how the
  tests exercise pass/fail without executing anything.

`POST /v1/verifications/{id}:check` with `expected_revision`, `check_name`, and optional
`artifact_paths`. Only an administrator or human principal may record a check
(`trusted_verifier_required`, 403); no verifier configured returns
`trusted_verifier_unavailable` (503). Checks are allowed while `pending` or
`needs_corrections`, are capped at 16 per verification, and store
`trust: "trusted_local_check"` and `objective: true`.

What a trusted check does and does not prove: it proves that the allowlisted command ran
with that argv, in that working directory, and exited with that code at that time, and it
records the hashes of the declared artifacts. It does **not** prove that the producing
agent ran the command, that the workspace was unmodified at the time, or that the work is
correct. Point the verifier at a pinned or operator-controlled checkout, not a live
directory the reviewed agent can freely rewrite, and prefer checks whose assertions are
in the operator's own test code.

## Corrections

`needs_corrections` creates a `correction` resource:

- `items` (required changes), `state` (`open`/`resolved`), `reason`, `reviewer_agent_id`,
  `verification_id`, `task_id`.
- Reads: `GET /v1/corrections/{correction_id}` and
  `GET /v1/verifications/{id}/corrections` (open then resolved ids, deleted corrections
  skipped).

`POST /v1/corrections/{correction_id}:resolve` with `expected_revision`, `run_id`, `execution_id`,
`summary`, and optional `artifact_refs`.

- Only a principal that can represent the producing agent may resolve (the reviewer and
  unrelated agents get `forbidden`; an administrator may also act), and only for the
  verification's original execution (`stale_task_execution`), so a recovered execution
  must submit a new verification instead.
- Resolution evidence is pinned and validated like submission evidence, appended to the
  verification's `evidence_refs` (deduplicated by kind/id/revision), and marked
  `trust: "self_reported"`.
- The correction becomes `resolved`, the verification returns to `pending` for re-review
  (the current reviewer assignment is kept unless it is reassigned), and both
  `correction_history` entries are appended (bounded to 20). A resolved correction cannot
  be resolved twice (`correction_not_open`).
- A cycle is counted when a correction is created. Nothing resolves automatically.

## Evidence invalidation and read privacy

Verification and correction reads re-validate every pinned reference against canonical
state on each read, including cached idempotent replies:

- Deleted, kind-mismatched, re-revisioned (tampered), or no-longer-visible evidence sets
  `evidence_unavailable: true`.
- When evidence is unavailable the producer summary and test evidence are redacted (the
  boolean `completion_claimed` and reporter identity remain), and `effective_status`
  becomes `pending`. The stored `status` is preserved for audit, but the verification can
  no longer be treated as proof (`independently_verified` is false).
- Verification reads are project-scoped. Another project cannot read a verification or
  list this project's verifications (`not_found`). Observers may read but cannot submit,
  assign, or decide.

## Commands, idempotency, and fencing

All mutating routes require an `Idempotency-Key` and go through the shared command path.
Repeating a key with the same payload returns the original response; reusing it with
different contents returns `idempotency_conflict`. Cached replies are re-validated against
current authorization and evidence state, so a retry cannot bypass a deletion or a privacy
change. Updates carry `expected_revision` and return `revision_conflict` (412) on stale
state.

## Dashboard Reviews destination

The dashboard exposes verification management at `/projects/<id>/reviews` (Agents
group, admin/human/observer). Observers are read-only and do not see reviewer stats or
auto-review controls. Human operators can assign reviewers, run the read-only preview
and tick and read reviewer workload stats; recusal and review decisions require an
administrator or the assigned reviewer agent's own credentials, so the page hides
those controls for humans and says so. Administrators get all controls. The page shows
quorum labels, per-reviewer votes, recused reviewers, evidence warnings and action
errors inline without revoking the session. See
[dashboard automation](dashboard-automation.md).

## Limitations

- No task, claim, control, or memory is changed by any verification route. There is no
  automatic promotion to memory, no automatic task completion, and no automatic
  correction resolution.
- `verified` is an independent-review verdict backed by local trusted checks. It is not
  proof that the agent's work is correct, that the workspace was untouched, or that a
  hidden test failure does not exist.
- The trusted verifier is not a sandbox. It does not isolate the process, restrict network
  access, or prevent the workspace contents from influencing a check. Privilege,
  filesystem, and network isolation remain the operator's responsibility.
- Artifact hashing happens after the command completes (TOCTOU): a workspace that changes
  a declared file between the run and the hash read is not detected.
- Check records are historical observations. Later changes to the workspace do not
  invalidate them, and no re-run is scheduled automatically.
- Verification bodies are not lexically or semantically indexed (the shared indexer only
  covers agent, board post, memory, task, work claim, and artifact), so verification text
  is not searchable through the board search surface.
- Reads and lists are bounded (1,000 recent verifications; a bounded scan per project) and
  there is no pagination or retention workflow for verification history.
- Reviewer eligibility is same-project registered-agent membership plus "not the
  producer", minus operators' `ReviewPolicy.excluded_reviewer_agent_ids` (a tuple of
  at most 128 unique non-empty agent ids) and any reviewer recused on the specific
  verification. `POST /v1/verifications/{id}:recuse` (admin or an assigned reviewer
  agent, with `expected_revision` and optional `reviewer_agent_id`) appends the reviewer
  agent id to `recused_reviewer_agent_ids` (at most 16 unique ids, `422
  recusal_limit_reached` beyond), removes that reviewer from
  `assigned_reviewer_agent_ids`, moves `reviewer_agent_id` to the next assigned
  reviewer (clearing `assignment` when the primary changes or none remain), withdraws
  only that reviewer's own `review_votes` entries, and blocks reassigning that
  reviewer (`409 reviewer_recused`); recusal also requires an assigned reviewer
  (`409 reviewer_not_assigned`, or `422 reviewer_agent_id_required` when several are
  assigned and none is named by an administrator; other unassigned roles answer `403
  forbidden`) and checks openness first (`409 verification_decided`).
  Review automation enforces a per-tick per-reviewer cap
  `max_reviews_per_reviewer_per_tick` (default 2, 1..16); reviewers at the cap are
  treated as ineligible for further decisions in that tick. `GET
  /v1/projects/{id}/reviewer-stats` (admin or human operator) returns read-only
  per-reviewer `assigned` totals and `pending`/`verified`/`rejected`/`needs_corrections`
  counts over up to 1,000 recent visible verifications with a `truncated` flag.
  Opt-in multi-reviewer quorum (`VerificationPolicy(quorum=1..3)` or the
  `verification_review.quorum` config section) records per-reviewer `review_votes`:
  `verified` requires `quorum` distinct reviewer votes while `rejected` and
  `needs_corrections` stay single-vote terminal decisions. Per-project eligibility
  rules and reputation are still not implemented.
- Review automation (`hivemind/review_automation.py`) is opt-in: when enabled through the
  private integration configuration, its scheduled tick assigns the configured reviewer
  or reviewers (skipping excluded and recused reviewers, honoring the per-tick cap and
  reporting `waiting_review_quorum` when the pool is short of the verification quorum),
  records the allowlisted trusted checks once and decides pending verifications. Without
  that configuration nothing schedules review and a parent process must poll
  `GET /v1/verifications?status=pending` (or open corrections).
- Fine-grained authorization grants, remote/multi-tenant deployment, SDK, MCP and CLI
  surfaces are not part of this module. The dashboard Reviews destination is the human
  surface for the HTTP routes (see [dashboard automation](dashboard-automation.md)).

## Host integration

```python
from hivemind import verification

domain = verification.install(app, verifier=verification.TrustedVerifier(root, {
    "unit": ["python", "-m", "pytest", "-q"],
}))
```

`install(app, service=None, principal=None, command=None, envelope=None, *, verifier=None, policy=None)`
accepts the same collaborators the API factory uses (service, principal dependency,
command/idempotency wrapper, response envelope) and falls back to self-contained defaults
built from `app.state.service` when they are omitted. `policy` is an optional
`VerificationPolicy` (default quorum 1). It registers the routes above, stores the domain
on `app.state.verification`, stores the verifier on `app.state.trusted_verifier`
(replaceable at runtime), and returns the domain so a parent can adjust `max_cycles`.

Follow-ups the host owns:

- Add a discovery capability such as `tasks.verification` to `GET /.well-known/hivemind`.
- SDK, MCP and CLI surfaces are not part of this milestone; the dashboard Reviews
  destination consumes the HTTP routes.
- Wire a scheduler if pending verifications and open corrections should be driven
  automatically; the API exposes the pending queue and open correction ids for that.
