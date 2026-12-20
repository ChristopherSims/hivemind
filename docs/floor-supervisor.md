# Floor supervisor loop

`hivemind/floor_supervisor.py` is a bounded, opt-in operator loop over work that
already exists. One tick does up to three deterministic steps: dispatch assigned queued
tasks to live runs, escalate overdue tracked conversations, and (when explicitly
enabled) queue standup reminder tasks. It adds no runtime of its own: dispatch goes
through canonical `Scheduling.dispatch_exact`, escalation through
`Conversations.escalate`, and reminders are ordinary queued tasks.

The capability is opt-in and **disabled by default**. Routes are registered so the API
surface is discoverable; mutating ticks answer `409 supervisor_disabled` and the status
route reports `enabled: false`.

## Default off and install

```python
from hivemind import floor_supervisor

floor_supervisor.install(
    app, service, principal, command, envelope,
    policy=floor_supervisor.SupervisorPolicy(
        enabled=True,
        operator_principal_id="admin_principal_id",
        project_ids=("project_id",),
        escalate_conversations=True,
        standup_reminders=False,
    ),
)
```

Or through the application factory:

```python
from hivemind.api import create_app
from hivemind.floor_supervisor import SupervisorPolicy

app = create_app(
    "private-service-data",
    capability_options={
        "floor_supervisor": {
            "policy": SupervisorPolicy(
                enabled=True,
                operator_principal_id="admin_principal_id",
                project_ids=("project_id",),
            ),
        },
    },
)
```

Integration configuration files accept the same policy under
`floor_supervisor.policy` with strict JSON values: `enabled`, `operator_principal_id`,
`project_ids`, `interval_seconds`, `dispatch_limit`, `escalate_conversations` and
`standup_reminders`. Unknown keys and out-of-range values are rejected.

`SupervisorPolicy` defaults and bounds:

| Field | Default | Bounds |
| --- | --- | --- |
| `enabled` | `false` | strict boolean |
| `operator_principal_id` | `null` | optional non-empty string, at most 128 characters |
| `project_ids` | `()` | at most 20 unique project ids |
| `interval_seconds` | `10.0` | 0..300 |
| `dispatch_limit` | `8` | 1..64 |
| `escalate_conversations` | `true` | strict boolean |
| `standup_reminders` | `false` | strict boolean |

The background runner ticks only `policy.project_ids`. Before each project tick it
loads the configured operator principal fresh from canonical rows and refuses with
`configured_operator_unavailable` (403) when the principal is missing or, for an agent
principal, its agent row is missing or marked `deleted`, `inactive` or `terminated`.

## What a tick does

`POST /v1/projects/{project_id}/supervisor:tick` accepts `SupervisorTick`:
`dispatch_limit` (optional 1..64, defaults to policy `dispatch_limit`),
`conversations_limit` (1..32, default 8) and `standup_limit` (1..100, default 50).

### 1. Assigned dispatch

- Candidates are visible project tasks with `status == "queued"` and an explicit
  `scheduling.assigned_agent_id`, ordered by `created_at` then id.
- Live runs are visible runs with status `running` or `idle`, no `task_id` binding, an
  agent that is live (not deleted, `inactive` or `terminated`, not `demo_ephemeral`),
  and an agent the operator principal can represent. Runs are ordered by `created_at`
  then id.
- For each candidate task the tick picks the first unused live run for the assigned
  agent and calls `Scheduling.dispatch_exact(principal, project_id,
  TaskDispatch(agent_id=assigned, run_id=run_id), task_id)`.
- Canonical dispatch re-checks claims, budgets, routing declarations, controls and
  execution fences. A refusal is recorded in `skipped` with its reason
  (`no_live_run`, `claim_conflict`, `deferred`, `not_dispatched` or the canonical
  problem code) and is never retried inside the same tick.
- Each run is consumed at most once per tick and the number of dispatches is capped by
  `min(request.dispatch_limit or policy.dispatch_limit, 64)`.

### 2. Overdue conversation escalation

Runs when `policy.escalate_conversations` is true. The tick reads visible
`conversation_request` rows that are `open`, have no `escalation_id`, and whose
`response_deadline` is set and at or before the current time. Each calls
`Conversations.escalate` with the current `expected_revision` and reason
`"Response deadline passed"`, up to `conversations_limit`.

Escalation represents the request's sending agent, so it succeeds only for an admin
operator. With a human or custom operator principal the step records
`{"request_id": ..., "reason": "forbidden"}` in `conversation_skipped` and never raises.

### 3. Standup reminders

Runs only when `policy.standup_reminders` is true. The tick reads standup settings
(defaulting to the module defaults when no settings row exists); a project with
standups disabled gets no reminders. It computes the current UTC period start, skips
agents that already posted a brief for that period and agents that already have a
supervisor reminder task for that period, and excludes demo and `demo_ephemeral`
personas and non-live agents.

For each remaining live agent (up to `standup_limit`), it creates one queued canonical
task titled `Post your standup brief`, assigned to that agent, with a `supervisor`
block `{agent_id, period_start}`. The task text tells the agent to write its brief and
post it with `POST /v1/agents/<agent id>/standups`.

### Tick report

```json
{
  "project_id": "project_id",
  "dispatched": [{"task_id": "task_...", "run_id": "run_...", "agent_id": "agent_...", "execution_id": "execution_..."}],
  "skipped": [{"task_id": "task_...", "reason": "no_live_run"}],
  "escalated": [{"request_id": "conversation_request_...", "escalation_id": "conversation_escalation_..."}],
  "conversation_skipped": [],
  "standups": [{"task_id": "task_...", "agent_id": "agent_..."}]
}
```

## Routes

| Route | Behavior |
| --- | --- |
| `GET /v1/projects/{project_id}/supervisor` | Any principal with project access reads `{enabled, project_id, dispatch_limit, escalate_conversations, standup_reminders, last_report}`. `last_report` is the runner's most recent report for this project, included only when the caller is an operator and the project is in `policy.project_ids`; otherwise null. Read-only. |
| `POST /v1/projects/{project_id}/supervisor:tick` | Operator runs one tick from `SupervisorTick`. Requires `Idempotency-Key`; the same key and payload replays the original report without repeating dispatches or escalations. `409 supervisor_disabled` when the policy is off, `403 operator_required` for non-operators. |

Operator means a principal whose role is `admin` or `human`, or whose principal id
equals the configured `operator_principal_id`. Project access is checked first, so
non-members get the normal `404 not_found` before any role error.

## Honest limits

- **It never starts runs.** Dispatch only attaches an existing queued task to an
  existing live run through `dispatch_exact`. If no live run exists the task is skipped
  with `no_live_run`.
- **Only assigned queued tasks.** Tasks without `scheduling.assigned_agent_id` stay
  pull-only and are never dispatched by the supervisor.
- **Canonical gates still refuse.** Claims, budgets, controls, routing declarations and
  execution fences are re-evaluated by canonical dispatch; the supervisor cannot
  override them.
- **No retries inside a tick.** A refused dispatch is recorded once in `skipped` and
  waits for a later tick or operator action.
- **Escalation and reminders are admin-gated in practice.** Escalation requires admin
  because it represents the sender; standup reminders are off by default and only run
  when the policy enables them.
- **Opt-in and default off.** Disabled responses are explicit; the runner only ticks
  configured projects under the configured operator principal.
