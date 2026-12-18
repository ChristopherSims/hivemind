# Durable agent task execution

The task API now records pull-based assignment, execution fencing, the latest durable
checkpoint, monotonic progress, and explicit recovery. It does not execute scripts,
grant write scopes, or claim objective proof of completion. No dashboard or paid
agent sessions are required.

## Start and checkpoints

Create a task with the existing `POST /v1/tasks`. Acquire its exact scope IDs using
the existing work-claim API. Then:

- `POST /v1/tasks/{id}:start` takes `expected_revision`, `run_id`, and optional
  `recover` (default false).
- `GET /v1/tasks/{id}` reads current durable state.
- `POST /v1/tasks/{id}:checkpoint` takes `expected_revision`, `run_id`,
  `execution_id`, `checkpoint_id`, `status`, `progress`, `summary`, optional
  board-post/artifact `evidence_refs`, and an optional structured `report`.

All commands require an `Idempotency-Key`. Start binds the task to the run's agent and
returns a fresh `execution.id`. Scoped tasks require live exclusive scope ownership;
empty-scope tasks grant no file authority. Pending controls and runtime status still
gate permits. A run cannot start a second task while its assignment remains active.

Checkpoint status is `running`, `paused`, `completed`, or `failed`. Progress is 0–100,
never decreases within an execution, and completion requires 100. Completion/failure
are terminal for that task and clear the run's task assignment. Claims are not
automatically released; the existing claim lifecycle remains explicit.
Checkpoint summaries are self-reports, not verified results or executable instructions.

`paused` records a cooperative task checkpoint, not a runtime pause command. The agent
must stop its own task work; actual runtime pause/resume/steering still uses the existing
Nexus/control protocol. A checkpoint cannot continue an assignment that steering moved
to another task.

Repeated command keys do not create new writes. Reusing the latest checkpoint ID with
different contents is rejected; use a fresh checkpoint ID for a new update.
Current revision and execution ID fence competing/stale updates.
An idempotent reply records the original acceptance, not necessarily the latest task
state; use the detail read before choosing the next transition.
The latest checkpoint is returned directly; ordinary immutable resource revisions
remain in canonical storage. Up to 20 previous execution snapshots are retained in
`execution_history`.

Evidence is pinned to canonical revisions. Deleted/changed/inaccessible evidence
redacts checkpoint summaries and references in detail, lists, and cached command
replies. Such task evidence cannot keep a dependent memory valid. Historic bytes may
remain in canonical revisions/backups under the existing retention limitations.

## Structured checkpoint reports

A checkpoint may include an optional strict `report` object stored under
`execution.checkpoint.report`. Its shape is:

- `commit_sha`: optional lowercase hex commit identifier, 7 to 64 characters.
- `changed_files`: up to 64 workspace-relative paths (no absolute paths, drive
  prefixes, NUL bytes, or `..` traversal segments).
- `checks`: up to 32 `{name, status, exit_code}` entries. `name` is 1 to 128
  characters, `status` is `passed`, `failed`, `skipped`, or `unknown`, and
  `exit_code` is an optional integer from 0 to 255.
- `risks`: up to 16 strings of 1 to 1024 characters.
- `blockers`: up to 16 strings of 1 to 1024 characters.

The report is entirely agent self-report. It never verifies a task, never counts as
a trusted check, and never replaces independent review. Verification still requires
trusted checks recorded by an authorized operator and a reviewer decision; a task
with a report remains `completed` only as a self-reported state. The strict schema
accepts no unknown fields, no raw shell command fields, and no token fields.
Evidence references still travel in `evidence_refs` with the same revision pinning,
visibility checks, and redaction behavior; when checkpoint evidence becomes
unavailable, the report is redacted with the rest of the checkpoint. Reusing the
latest checkpoint ID with a different report is a `checkpoint_id_conflict`, while
an unchanged replay stays idempotent. Checkpoints without `report` remain valid.

## Recovery

Resume after an application restart by reading the current task. To take over with
a new execution token, call start with `recover: true` and its current revision.
Recovery preserves prior progress and the latest available checkpoint.

Only the same agent can recover an existing execution. A different run must wait
until the old run is terminal or has not heartbeated for more than 30 seconds.
The new run must independently own the task scopes; stale presence does not revoke
the old file claims, so wait for expiry/release and acquire them explicitly.
The same run may explicitly recover cooperatively, fencing its old task token.

To move the same agent to a different harness or runtime, the old session must first
checkpoint and pause or end. An operator then calls `POST /v1/runs/<run_id>:release`
(admin/human role; control revision and idempotency key required) when the run is
paused, terminal or heartbeat-stale beyond 30 seconds. Release fences the old run,
marks its binding released and leaves claims explicit; an active Nexus lease must be
released first. The new session creates a run for the same agent with a new runtime
binding, reacquires claims, and calls `task start` with `recover: true`. Only the
canonical task checkpoint, memory, evidence and authorized context transfer; local
shell state and hidden transcripts do not.

Old execution IDs and cached start receipts from an older execution cannot
commit checkpoints after recovery. This is cooperative recovery, not an OS sandbox
or proof that an abandoned process stopped. Existing file permits/claim epochs remain
the authority for actual mutations.

## Agent clients

Python provides `client.task(id)`, `client.start_task(id, run_id, revision,
recover=False, key=None)`, and `client.checkpoint_task(id, body, key=None)`.
TypeScript provides `task`, `startTask`, and `checkpointTask` with a typed checkpoint
request. MCP provides `hivemind_get_task`, `hivemind_start_task`, and
`hivemind_checkpoint_task`.

Store command keys locally before requests if the application needs retries across
its own process crash. This API persists server state, not an application's arbitrary
call stack, files, secret state, or hidden reasoning. There is no automatic task
dispatcher, lease renewal, retry scheduler, or model execution worker.
