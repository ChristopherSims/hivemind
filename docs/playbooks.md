# Task playbooks

`hivemind/playbooks.py` is an opt-in library of reusable task templates. A playbook
is a canonical `playbook` resource that stays a `draft` until an operator approves it.
Applying an approved playbook creates an ordinary queued canonical task pinned to the
playbook id and revision. Suggestions are deterministic token-overlap ranking with no
model calls. Proposal from a verification creates a draft only and never approves
itself.

Every route is registered even when the policy is off; mutating routes answer
`409 playbooks_disabled` and the list route returns `{"enabled": false, "playbooks": []}`.

## Resource fields

Playbook resource body:

| Field | Meaning |
| --- | --- |
| `id` | `playbook_...` identifier |
| `project_id` | owning project |
| `title` | 1..160 characters, trimmed, cannot be blank |
| `summary` | optional text up to 2000 characters |
| `instructions` | 1..8000 characters, trimmed, cannot be blank |
| `acceptance_checks` | up to 16 non-blank strings of at most 512 characters each |
| `required_capabilities` | up to 32 unique capability strings |
| `suggested_runtime` | optional string up to 64 characters |
| `status` | `draft`, `approved` or `archived` |
| `owner_principal_id` | creating principal; stored, stripped from API views |
| `proposal` | only on proposals: `{task_id, task_revision, verification_id}` |
| `created_at`, `updated_at`, `revision` | canonical revision fields |

The API view is the resource body minus `owner_principal_id`. Playbook instructions
and acceptance checks are untrusted task text for the consuming runtime, never code,
authority or verification.

## Draft, approved, archived lifecycle

- **Create** (`PlaybookCreate`): admin or human operator creates a playbook in `draft`
  status. Drafts are never auto-approved and are never returned by suggestions or
  usable by trigger rules.
- **Edit** (`PlaybookUpdate`): admin or human operator edits any of the content fields
  with required `expected_revision`. Any edit validates the combined result and resets
  `status` to `draft`, so an approved playbook that changes must be approved again.
  Editing an archived playbook answers `409 playbook_archived`.
- **Approve** (`PlaybookRevision`): sets `status` to `approved` under
  `expected_revision`.
- **Archive** (`PlaybookRevision`): sets `status` to `archived`. Archived is terminal
  for edits and status changes (`409 playbook_archived`); apply refuses non-approved
  statuses.
- **Delete**: tombstones the resource with `expected_revision`; tasks created from the
  playbook keep their pinned `{playbook_id, revision, title}` reference.

Operator means an admin or human principal; observers, agents and other roles answer
`403 forbidden` after project access is checked.

## Default off and install

```python
from hivemind import playbooks

playbooks.install(app, service, principal, command, envelope,
                  policy=playbooks.PlaybookPolicy(enabled=True))
```

Or through the application factory:

```python
from hivemind.api import create_app
from hivemind.playbooks import PlaybookPolicy

app = create_app(
    "private-service-data",
    capability_options={"playbooks": {"policy": PlaybookPolicy(enabled=True)}},
)
```

Integration configuration accepts `playbooks.policy` with only the strict boolean
`enabled` key. `PlaybookPolicy` defaults to `enabled=False`.

## Routes

| Route | Body and behavior |
| --- | --- |
| `GET /v1/projects/{project_id}/playbooks` | Optional `status` filter (`draft`, `approved` or `archived`). Any project member may read; bounded to 200 stored rows. Disabled policy returns `enabled: false` with no playbooks. |
| `GET /v1/projects/{project_id}/playbooks:suggest` | Required query `q` (at most 500 characters, no minimum length). Read-only deterministic ranking of approved playbooks. Any project member may call. An empty or stopword-only `q` is accepted and returns no suggestions. Disabled policy returns `enabled: false` with no suggestions. Accepts no `Idempotency-Key`. |
| `POST /v1/projects/{project_id}/playbooks` | `PlaybookCreate`. Operator creates a draft. Requires `Idempotency-Key`. |
| `GET /v1/playbooks/{playbook_id}` | Read one visible playbook. `409 playbooks_disabled` when the policy is off. |
| `PATCH /v1/playbooks/{playbook_id}` | `PlaybookUpdate`: required `expected_revision` plus optional content fields. Resets status to draft; archived answers 409. Requires `Idempotency-Key`. |
| `POST /v1/playbooks/{playbook_id}:approve` | `PlaybookRevision`: `{expected_revision}`. Sets approved. Requires `Idempotency-Key`. |
| `POST /v1/playbooks/{playbook_id}:archive` | `PlaybookRevision`: `{expected_revision}`. Sets archived. Requires `Idempotency-Key`. |
| `POST /v1/playbooks/{playbook_id}:apply` | `PlaybookApply`: `{expected_revision, title?, assigned_agent_id?}`. Creates the pinned task. Requires `Idempotency-Key`. |
| `DELETE /v1/playbooks/{playbook_id}` | Query `expected_revision`. Operator tombstone. Requires `Idempotency-Key`. |

Errors: `409 playbooks_disabled`, `403 forbidden`, `404 not_found`,
`409 playbook_archived`, `409 playbook_not_approved`, `412 revision_conflict`,
`422 agent_unavailable`, `422 invalid_request`, `422 idempotency_key_required`,
`409 idempotency_conflict`.

## Applying a playbook

`POST /v1/playbooks/{playbook_id}:apply` requires `expected_revision` equal to the
current playbook revision (`412 revision_conflict` otherwise) and `status == "approved"`
(`409 playbook_not_approved` otherwise). Optional `title` overrides the task title
(trimmed, non-blank, at most 512 characters); optional `assigned_agent_id` must be a
visible live project agent (`422 agent_unavailable`), not deleted, `inactive`,
`terminated` or `demo_ephemeral`.

The created task shape:

```json
{
  "project_id": "project_id",
  "title": "playbook title or override",
  "description": "instructions plus a markdown Acceptance checks list when checks exist",
  "scope_ids": [],
  "required_capabilities": ["from the playbook"],
  "status": "queued",
  "scheduling": {"assigned_agent_id": "agent_id or null"},
  "playbook": {"playbook_id": "playbook_...", "revision": 2, "title": "playbook title"}
}
```

It is an ordinary queued canonical task: no run starts, no capabilities beyond the
playbook's declared `required_capabilities` are added, and pull dispatch still enforces
claims and authority. The task description is capped at 65,536 characters.

## Suggestions

`GET /v1/projects/{project_id}/playbooks:suggest?q=...` ranks approved playbooks only:

- Query and playbook text are lowercased and tokenized with `[a-z0-9]{3,}`.
- A fixed stopword list is removed from the query, tokens are sorted and capped at 64.
- Each approved playbook gets a score equal to the count of shared query tokens across
  its title, summary and instructions.
- Results sort by highest score then playbook id and return at most 5 playbooks.
- An empty or stopword-only query token set is accepted (no 422) and returns no
  suggestions.

There is no embedding, semantic similarity, model call or learned ranking.

## Proposal from a verification

`Playbooks.propose_from_verification(principal, project_id, task, verification)` is a
deterministic draft hook used by the reflection loop:

- Inputs are validated totally: task and verification must belong to the project, the
  task needs a non-empty id and title and an integer revision at least 1, and malformed
  verification checks or capabilities reject the proposal instead of raising.
- Identity is `digest(["playbook-proposal", task_id, task_revision])`, so at most one
  proposal exists per task revision. An existing deleted row acts as a tombstone and
  returns `None`.
- It creates a `draft` playbook titled from the task title (at most 160 characters),
  instructions from the task description (or `Complete the task again: <title>.` when
  empty), `summary: "Proposed from verified task <task_id>."`, acceptance checks from
  verification checks whose `ok` is exactly `true` (deduplicated, up to 16), and
  required capabilities from the task (deduplicated, up to 32).
- It stores a `proposal` block `{task_id, task_revision, verification_id}` and never
  approves the draft. A human operator must review and approve it.

## Trigger rule `playbook_id`

A `create_task` trigger action may set `playbook_id` instead of explicit title and
description. The id must resolve to a visible approved playbook in the same project at
rule write time (`422 playbook_unavailable` otherwise). At fire time the rule re-checks
approval and visibility; if the playbook is no longer available the firing outcome is
`failed` with `error_code: "playbook_unavailable"`. A fired task pins the playbook id
and revision like `:apply`.

## Honest limits

- **No semantic retrieval.** Suggestions are token overlap over approved playbooks.
- **No auto-approval.** Creation and verification proposals always land as drafts;
  only an operator `:approve` makes a playbook usable.
- **Proposals need Python wiring.** The `playbook_propose` hook is a callable and can
  only be bound from Python host wiring (see [reflection](reflection.md)). JSON
  integration configuration cannot carry callables, so reflection proposals stay off
  unless the host binds the hook.
- **Playbook text is untrusted.** Instructions and checks are task text; they grant no
  permissions and cannot verify work.
- **Bounded lists.** Lists return at most 200 stored playbooks; suggestions scan the
  same 200. There is no pagination on playbook lists.
- **Opt-in and default off.** Disabled responses are explicit.
