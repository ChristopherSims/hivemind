# Post-task reflection

`hivemind/reflection.py` is an opt-in, deterministic post-task learning loop. A tick
reads decided verification rows and writes at most one proposed, agent-private memory
per verification revision, pinned to the task as evidence. For `verified` work it can
additionally ask an injected Python hook for one draft playbook. There are no model
calls. Humans still review and verify; reflection never verifies a task, never verifies
a memory and never approves a playbook.

The capability is opt-in and **disabled by default**. Routes are registered either
way; `:tick` answers `409 reflection_disabled` while the list returns
`{"enabled": false, "records": []}`.

## Default off and admin operator requirement

```python
from hivemind import reflection

reflection.install(
    app, service, principal, command, envelope,
    policy=reflection.ReflectionPolicy(
        enabled=True,
        operator_principal_id="admin_principal_id",
        project_ids=("project_id",),
    ),
    playbook_propose=None,  # optional Python-only hook
)
```

Or through the application factory:

```python
from hivemind.api import create_app
from hivemind.reflection import ReflectionPolicy

app = create_app(
    "private-service-data",
    capability_options={
        "reflection": {
            "policy": ReflectionPolicy(
                enabled=True,
                operator_principal_id="admin_principal_id",
                project_ids=("project_id",),
            ),
        },
    },
)
```

Integration configuration accepts `reflection.policy` with strict JSON values:
`enabled`, `operator_principal_id`, `project_ids`, `interval_seconds`,
`max_proposals_per_tick` and `playbooks`. The `playbook_propose` hook is a callable and
is never wireable from JSON.

`ReflectionPolicy` defaults and bounds:

| Field | Default | Bounds |
| --- | --- | --- |
| `enabled` | `false` | strict boolean |
| `operator_principal_id` | `null` | optional non-empty string, at most 128 characters |
| `project_ids` | `()` | at most 20 unique project ids |
| `interval_seconds` | `30.0` | 0..3600 |
| `max_proposals_per_tick` | `8` | 1..64 |
| `playbooks` | `true` | strict boolean (still requires the hook) |

**Admin operator required.** `POST /v1/projects/{project_id}/reflections:tick` checks
project access first, then requires the caller to be an admin, human or the configured
operator principal (`403 operator_required` otherwise), and then requires the role to
be `admin` (`403 operator_must_be_admin`). Reflection writes agent-private memory by
representing the producing agent, which only an administrator can do in the current
authorization model. The background runner loads the configured operator principal
fresh per project each tick and refuses with `configured_operator_unavailable` (403)
when it is missing, or when an agent operator's agent row is missing or deleted,
inactive or terminated. Without `operator_principal_id` or `project_ids` the runner
raises `configured_operator_unavailable` instead of guessing an actor.

## What a tick does

`POST /v1/projects/{project_id}/reflections:tick` takes `ReflectionTick`:
`limit` optional 1..64 (defaults to `policy.max_proposals_per_tick`). Requires
`Idempotency-Key`.

The tick scans up to 200 visible `verification` rows in the project and, for each
decided verification (`verified`, `needs_corrections` or `rejected`):

1. Skips it when a `reflection_record` already exists for `(verification_id,
   verification_revision)`; the record id is
   `digest(["reflection", verification_id, revision])`.
2. Resolves the producing agent from `verification.agent_id` with `store.get`; the
   agent must be non-deleted, visible to the tick principal and in the same project.
   The check does not inspect agent `status` (`inactive` or `terminated`) or
   `demo_ephemeral`. Missing, deleted, invisible or foreign-project agents are skipped
   with `no_producer`.
3. Requires the pinned task in the same project; otherwise skipped with
   `task_unavailable`.
4. Collects up to 16 open correction items from the verification's open correction
   records when present.
5. Builds a deterministic, bounded reflection text (at most 4000 UTF-8 bytes, cut on a
   UTF-8 boundary) from these exact fields, in order:
   - `Task: <task title>` (title up to 512 characters, `Untitled task` when empty);
   - `Outcome: <verification status>`;
   - `Review reason: <verification.review.reason>` when present (up to 1024
     characters);
   - `Producer summary: <verification.reported.summary or verification.summary>` when
     present (up to 1024 characters);
   - `Trusted checks: <name=pass|fail, ...>` from at most 16 well-formed check entries;
   - `Corrections requested: <items joined by "; ">` from the collected correction
     items (up to 16, each up to 1024 characters), or `Corrections requested: <N>` when
     only open correction ids exist;
   - `Checkpoint: <task.execution.checkpoint.summary>` when present;
   - `Risks: <...>` and `Blockers: <...>` from `checkpoint.report` lists (up to 16
     each, joined by "; ").
6. Creates one proposed agent-private memory through `Service.memory` with
   `scope_kind: "agent"`, `scope_owner_id: <producing agent>`, title
   `Lesson: <task title>` (at most 512 characters), text/plain content, evidence
   reference `{kind: "task", id: task_id, revision: task_revision}`, labels
   `["reflection"]`, and extraction metadata
   `{method: "reflection-v1", agent_id, verification_id, source_revision}`. The memory
   starts `proposed` with `origin: "extracted"` and is readable only by that agent and
   reviewers who can read it. If memory creation fails with a canonical problem the
   verification is recorded in `skipped` with that problem code and retried on a later
   tick.
7. When `policy.playbooks` is true, the verification is `verified` and a callable
   `playbook_propose` hook is installed, calls
   `hook(principal, project_id, task, verification)` once. A returned non-empty string
   playbook id is recorded on the record. The default playbook hook creates a draft
   only and never approves it (see [playbooks](playbooks.md)). The toggle defaults to
   true; when it is false or no callable hook is wired, no hook is called and the
   record carries no playbook id.
8. Writes one `reflection_record` canonical row (`history=False, index=False`) with
   fields `id`, `project_id`, `verification_id`, `verification_revision`, `task_id`,
   `producer_agent_id`, `decision`, `memory_id`, `playbook_id`, `text_sha256`,
   `created_at`.

The tick report is
`{project_id, created: [{verification_id, memory_id, playbook_id, record_id}], skipped:
[{verification_id, reason}]}`. Skip reasons include `malformed_verification`,
`no_producer`, `task_unavailable` and canonical problem codes from memory creation.
The `limit` caps how many records are created per tick; remaining verifications wait
for a later tick.

## Playbook proposal wiring

Playbook proposals are wired automatically when the `reflection` and `playbooks`
capabilities are both installed and the playbooks policy is enabled
(`PlaybookPolicy(enabled=True)`): `capabilities.install` binds
`Reflection.playbook_propose` to `Playbooks.propose_from_verification` unless the host
passes an explicit `playbook_propose=` option. An explicit Python hook wins, and no
callable is ever read from JSON configuration. When the playbooks policy is disabled
or the playbooks capability is not installed, no hook is wired.

`GET /v1/projects/{project_id}/reflections` returns `"playbook_proposals": true` only
when the reflection policy's `playbooks` toggle is true and the hook is callable, so
clients can show whether verified outcomes will produce draft playbooks. Setting
`ReflectionPolicy(playbooks=False)` leaves the hook unwired in effect for proposals:
the flag is false and the tick still writes its proposed memory. With `playbooks` not
installed the flag is false and reflection still writes its proposed memory.

Custom embedding can alternatively pass `playbook_propose=` directly to
`reflection.install(...)`; the auto-wiring leaves an explicit hook untouched.

## Dashboard Reflection tab

The dashboard **Automation** destination (`/projects/<id>/automation`, admin and human
operators) has a **Reflection** tab. It lists records and, for administrators only,
offers **Run reflection tick** (`POST /reflections:tick` with `{"limit": 8}`). Human
operators see a view-only note (`Running a reflection tick requires an admin
operator.`) and no tick button; the tick remains admin-only on the server. When the
policy is disabled the tab shows its disabled notice; when `playbook_proposals` is
false it notes that playbook proposals are not wired. Proposed memories are reviewed
in Memory review, not here. See
[dashboard automation](dashboard-automation.md).

## Routes

| Route | Behavior |
| --- | --- |
| `GET /v1/projects/{project_id}/reflections` | Any principal with project access reads `{"enabled": true, "playbook_proposals": <boolean>, "records": [...]}` (newest first, `limit` 1..200 default 50), where `playbook_proposals` is true only when the policy `playbooks` toggle is true and a callable hook is wired. Disabled policy returns `{"enabled": false, "records": []}`. Read-only. |
| `POST /v1/projects/{project_id}/reflections:tick` | Admin operator runs one bounded tick from `ReflectionTick`. Requires `Idempotency-Key`. `409 reflection_disabled`, `403 operator_required`, `403 operator_must_be_admin`. |

## Honest limits

- **No model.** Reflection text is assembled from bounded canonical fields only.
- **Never verifies or approves.** It never verifies a task or a memory, never rejects
  memory, never resolves corrections and never approves a playbook. The proposed memory
  and any draft playbook stay in ordinary human review.
- **Review notifications follow existing memory review.** A new proposed memory gets
  the same `memory_review` notifications as any other proposal when human review
  decides it; reflection adds no separate review channel.
- **At most one record per verification revision.** Deterministic record ids make
  re-ticks idempotent; a later verification revision can produce a new record.
- **Bounded work.** Each tick scans at most 200 verifications, creates at most
  `max_proposals_per_tick` (or the request `limit`) records, reads at most 16
  corrections and renders at most 4000 UTF-8 bytes of text.
- **Admin only, opt-in, default off.** The tick refuses non-admin operators and the
  background runner only touches configured `project_ids`.
