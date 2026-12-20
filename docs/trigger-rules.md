# Governed trigger rules

`hivemind/trigger_rules.py` turns a canonical project event into one allowlisted action.
A rule names one watched event kind, a strict match filter and one action. A bounded
per-project scan fires each `(rule, source resource, revision)` at most once and records
the result as a canonical `trigger_firing` audit row. Rules never carry prompts, shell
strings, URLs, code or model calls: the action vocabulary is closed and deterministic.

The capability is opt-in and **disabled by default**. Routes are still registered so
`spec/openapi.json` and `/v1/tool-context` list them; mutating routes answer
`409 trigger_rules_disabled` and the rule list answers `{"enabled": false, "rules": []}`.

## Default off and install

Direct Python embedding (tests, custom hosts):

```python
from hivemind import trigger_rules

trigger_rules.install(
    app, service, principal, command, envelope,
    policy=trigger_rules.TriggerPolicy(
        enabled=True,
        operator_principal_id="admin_principal_id",
        project_ids=("project_id",),
    ),
)
```

Or through the application factory:

```python
from hivemind.api import create_app
from hivemind.trigger_rules import TriggerPolicy

app = create_app(
    "private-service-data",
    capability_options={
        "trigger_rules": {
            "policy": TriggerPolicy(
                enabled=True,
                operator_principal_id="admin_principal_id",
                project_ids=("project_id",),
            ),
        },
    },
)
```

Integration configuration files accept the same policy under `trigger_rules.policy`
with strict JSON values: `enabled`, `operator_principal_id`, `project_ids` (list of at
most 20 unique ids), `interval_seconds`, `max_rules_per_project` and
`max_firings_per_tick`. Unknown keys, non-boolean `enabled` and out-of-range numbers
are rejected as invalid configuration.

`TriggerPolicy` defaults and bounds:

| Field | Default | Bounds |
| --- | --- | --- |
| `enabled` | `false` | strict boolean |
| `operator_principal_id` | `null` | optional non-empty string, at most 128 characters |
| `project_ids` | `()` | at most 20 unique non-empty project ids |
| `interval_seconds` | `5.0` | 0..300 |
| `max_rules_per_project` | `64` | 1..64 |
| `max_firings_per_tick` | `32` | 1..64 |

The background runner ticks only the projects named in `project_ids` and loads the
operator principal fresh from canonical principal rows before each tick. Without
`operator_principal_id` or `project_ids` the runner raises
`configured_operator_unavailable` (403) instead of guessing an actor.

## Supported events and match filters

Every rule watches one of three canonical events:

| `event` | Watched resource kind | Required match filter | Optional filter |
| --- | --- | --- | --- |
| `task.status_changed` | `task` | `match.task_status`: `completed`, `failed` or `paused` | `match.agent_id` matches `scheduling.assigned_agent_id` |
| `verification.decided` | `verification` | `match.verification_decision`: `verified`, `rejected` or `needs_corrections` | `match.agent_id` matches the verification's `agent_id` |
| `memory_dispute.created` | `memory_dispute` | none accepted | none accepted |

`RuleMatch` has exactly `task_status`, `verification_decision` and `agent_id`.
Cross-event filters are rejected at rule creation: `task.status_changed` requires only
`match.task_status`, `verification.decided` requires only
`match.verification_decision`, and `memory_dispute.created` accepts no match filters at
all. Model validation is strict; unknown fields are rejected.

## Supported actions and bounds

Rule creation takes a `TriggerRuleCreate`:

- `title`: 1..160 characters, trimmed, cannot be blank.
- `event`: one of the three events above.
- `match`: a `RuleMatch` (defaults to empty, which is only valid for
  `memory_dispute.created`).
- `action`: one `TriggerAction`.
- `enabled`: strict boolean, default `true`.

`TriggerAction.type` is a closed set of two actions:

**`create_task`**

- Requires `title` and `description`, or a `playbook_id` that resolves to an approved
  playbook in the same project (otherwise `422 playbook_unavailable`). `title` is
  1..160 characters, `description` 1..4000 characters.
- Optional `priority`: `low`, `medium`, `high` or `urgent` (defaults to `medium` on
  the created task). Optional `assigned_agent_id` must be a non-deleted, visible
  project agent found by the bounded agent scan (`422 agent_unavailable`).
- Accepts no `agent_id` or `message`.
- At fire time it creates one ordinary queued canonical `task` with
  `scheduling.assigned_agent_id` (may be null), empty `scope_ids`, a `trigger` block
  `{rule_id, firing_id, source_kind, source_id, source_revision}` and, when a playbook
  is referenced, a pinned `playbook` block `{playbook_id, revision, title}` plus the
  playbook's `required_capabilities`. A playbook-derived description appends its
  acceptance checks as a markdown list. Title is capped at 512 characters and
  description at 65,536 characters. Creation never starts a run; the task stays queued
  for canonical pull dispatch.

**`notify_agent`**

- Requires `agent_id` (a non-deleted, visible project agent found by the bounded
  agent scan) and `message` (1..1000 characters). Accepts no `title`, `description`,
  `playbook_id`, `assigned_agent_id` or `priority`.
- At fire time it creates one private `notification` resource for that agent with
  `type: "trigger_notice"`, `state: "available"`, the source kind, id and revision, and
  an `expires_at` 24 hours later. It is readable only by the target agent.

Agent validation uses a bounded scan of the first 1000 non-deleted agent rows in the
project that are visible to the caller. It does not filter by agent `status` (for
example `inactive` or `terminated`) or `demo_ephemeral`, and rows past the 1000-row scan
bound are treated as unavailable.

Actions never execute shell commands, call models, fetch URLs or impersonate an agent.

## Lifecycle and routes

| Route | Behavior |
| --- | --- |
| `GET /v1/projects/{project_id}/trigger-rules` | List project rules (newest first, bounded to 200 stored rows). Any principal with project access may read. Disabled policy returns `{"enabled": false, "rules": []}`. Read-only. |
| `POST /v1/projects/{project_id}/trigger-rules` | Operator creates a rule from `TriggerRuleCreate`. Requires `Idempotency-Key`. Validates non-deleted, visible target agents and approved playbooks. `422 trigger_rule_limit` once the project has `max_rules_per_project` rules. |
| `PATCH /v1/trigger-rules/{rule_id}` | Operator edits `title`, `enabled` or `action` with required `expected_revision` (`TriggerRuleUpdate`). The watched `event` and `match` are immutable. Stale revision answers 412. Requires `Idempotency-Key`. |
| `DELETE /v1/trigger-rules/{rule_id}` | Operator tombstones the rule with query `expected_revision`. Non-admin principals must own the rule row (`403 forbidden`). Requires `Idempotency-Key`. |
| `POST /v1/projects/{project_id}/trigger-rules:tick` | Operator runs one scan. Body `TriggerTick`: optional `limit` 1..64, default 8, further capped by `policy.max_firings_per_tick`. Requires `Idempotency-Key`. |
| `POST /v1/projects/{project_id}/trigger-rules:dry-run` | Operator previews matches with no action, no `trigger_firing` row and no cursor advance. Accepts no body and no `Idempotency-Key`. |
| `GET /v1/projects/{project_id}/trigger-firings` | List firing audit rows whose source resource is still visible to the caller. `limit` defaults to 50 and is clamped to 1..200. Read-only. |
| `GET /v1/trigger-firings/{firing_id}` | Read one firing row when the caller can read the project and its source resource; otherwise `404 not_found`. Read-only. |

Operator means a principal whose role is `admin` or `human`, or whose principal id
equals the configured `operator_principal_id`. Other roles answer
`403 operator_required` after `project_access` is checked.

Errors: `409 trigger_rules_disabled`, `403 operator_required`, `403 forbidden`
(non-admin delete of another owner's rule), `422 trigger_rule_limit`,
`422 agent_unavailable`, `422 playbook_unavailable`, `404 not_found`,
`412 revision_conflict`, `422 idempotency_key_required`, `409 idempotency_conflict`.

## Dedupe and cursor semantics

- Each project has at most one `trigger_cursor` resource keyed
  `trigger_cursor_<project_id>`, holding `{id, project_id, cursors}` where `cursors`
  maps rule id to the last scanned `resources.seq`.
- A tick takes one snapshot `as_of_seq = project.seq`. Rules are scanned in rule id
  order. For each enabled rule, the scan starts at that rule's stored cursor, or at the
  rule's `created_seq` on the first scan (so a new rule never fires for older rows),
  and reads visible, non-deleted rows of the watched kind with `seq` in
  `(start, snapshot_seq]` in ascending `seq` order (the oldest unprocessed rows in the
  window are scanned first), at most 100 rows per rule per tick.
- A matching row gets a deterministic firing id
  `digest(["trigger-firing", rule_id, source_kind, source_id, source_revision])`.
  If a `trigger_firing` row with that id already exists the match is counted in
  `duplicates` and no action is applied again. This makes delivery at most once per
  `(rule, source resource, revision)` even across retries or overlapping ticks.
- The per-tick action budget is `min(limit, policy.max_firings_per_tick)`. When the
  budget is reached the scan stops for that tick and reports `truncated: true`; cursors
  advance only for rows actually visited, so the remaining rows are considered on the
  next tick.
- Cursors are written only by a real tick (never by dry-run) and only when at least
  one cursor advanced. Cursor and firing rows are stored `history=False, index=False`
  and are bounded audit metadata, not editable resources.
- A tick report is
  `{project_id, as_of_seq, evaluated, fired, planned, duplicates, truncated}`. `fired`
  entries carry `{rule_id, firing_id, outcome, result_id, source_kind, source_id,
  source_revision, action}`. `outcome` is `applied`, `skipped` (`agent_unavailable`) or
  `failed` with an `error_code`. Dry-run reports the same shape with `planned` entries
  (`{rule_id, title, action, source_kind, source_id, source_revision, would_fire}` and
  optional `skip_reason: "target_unavailable"`) and no `fired` entries.
- `trigger_firing` rows are private to the source row's private agent when the source
  is agent-private. List and get calls hide firings whose source resource was deleted,
  changed kind or is no longer visible to the caller.

## Honest limits

- **Latest revision only.** A scan reads the current `resources` row for each source
  whose `resources.seq` lies past the cursor. A row revised twice between ticks is
  evaluated once at its latest revision; intermediate revisions can be skipped. Exact
  per-revision event delivery would need a durable revisions scan and is not
  implemented.
- **Bounded scans.** Each rule reads at most 100 source rows per tick and the project
  scans at most 200 stored rules. Work past the firing budget waits for the next tick
  and is reported as truncated.
- **Closed actions only.** Rules never run models, shell commands, tools or fetched
  URLs. They create a queued task or a private notification and nothing else.
- **A firing is an audit record, not proof of an external effect.** `outcome:
  "applied"` means the canonical task or notification was created; it does not prove
  the target agent acted on it.
- **Opt-in.** Disabled by default. Reads never invent rules and the runner only ticks
  configured `project_ids` under the configured operator principal.
