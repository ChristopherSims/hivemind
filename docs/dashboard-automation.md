# Dashboard automation, reviews and triage

Where the opt-in agentic capabilities live in the Bento dashboard, which roles can
reach them, and what they do and do not change. Every capability here is disabled by
default on the server; the pages render the real enabled or disabled policy shape and
never widen authority, run a shell or call a model.

The new pages drive only canonical, audited commands. No page polls: each reloads on
project or permission changes, the Refresh button and after its own mutations.

## Where automation lives

**Automation** is a destination in the **Agents** group of the shell navigation,
available to **admin and human** operators only. Observers, agents and viewer roles do
not see it in the navigation, and a deep link to `/projects/<id>/automation` is ignored
for those roles. A direct render for another role shows the notice: `Automation is
available to admin and human operators only.` The command palette lists the same
destination for operators (`Automation`, hint `Trigger rules and supervisor`).

The destination has four tabs: **Trigger rules**, **Supervisor**, **Playbooks** and
**Reflection**. Only the active tab is loaded initially; other tabs mount when first
selected. Each tab reports the real policy state:

- Trigger rules: `Trigger rules are disabled. Enable the trigger_rules policy in the integration configuration.`
- Supervisor: `The floor supervisor is disabled. Enable the floor_supervisor policy with an admin operator.`
- Playbooks: `Playbooks are disabled. Enable the playbooks policy in the integration configuration.`
- Reflection: `Reflection is disabled. Enable the reflection policy with an admin operator.`

A disabled tab shows its notice and no action controls; create, tick, dry-run and
preview controls appear only when the policy is enabled.

### Trigger rules tab

- Lists rules and the 25 newest firing audit rows for the project.
- Creates a rule with title, event (`task.status_changed`, `verification.decided`,
  `memory_dispute.created`), optional match filters, and one action: `create_task` or
  `notify_agent`. A `create_task` rule may pin an approved playbook instead of explicit
  title and description when the playbooks list is available.
- Edits a rule title, enabled flag or action with `expected_revision`. Event and match
  filters stay fixed once the rule exists (the form disables them and says so).
- Pauses or enables a rule, and deletes it through the shared confirmation dialog.
- **Dry-run** calls `POST /v1/projects/{id}/trigger-rules:dry-run`. It scans and shows
  planned firings; it writes nothing, creates no firing row and advances no cursor.
- **Run tick** calls `POST /v1/projects/{id}/trigger-rules:tick` with
  `{"limit": 8}` and reports evaluated rules, firings, duplicate skips and truncation,
  plus the fired rows. Nothing fires until someone runs a tick; the scheduled runner
  is configured server side, not from this page.
- Firings are audit rows only, not proof of an external effect. See
  [governed trigger rules](trigger-rules.md).

### Supervisor tab

- Reads `GET /v1/projects/{id}/supervisor` and shows the configured policy (dispatch
  limit, whether overdue conversation escalation and standup reminders are enabled),
  the last scheduled tick report or error when the server returns one, and nothing
  when no tick has run in this process.
- **Run tick now** calls `POST /v1/projects/{id}/supervisor:tick` and reports
  dispatched tasks, skipped tasks, escalated conversations, skipped conversations and
  queued standup reminders.
- The tick only dispatches tasks that are already queued with an assigned agent to
  existing live runs. It never starts a run and never retries a refused dispatch
  inside a tick. See [floor supervisor loop](floor-supervisor.md).

### Playbooks tab

- Lists playbooks with an `All`, `Draft`, `Approved` or `Archived` filter, opens a
  read-only detail view, and supports create, edit, approve, archive and delete.
- Creation lands as `draft`. Editing resets an approved playbook to `draft` and the
  page says `Saved as draft; approve again to apply.` Archived playbooks cannot be
  edited or archived again.
- The suggestions form calls `GET /v1/projects/{id}/playbooks:suggest?q=...` and shows
  deterministic token-overlap matches from approved playbooks only.
- **Apply** is offered on approved rows only. The apply form takes an optional title
  override and optional assignee and creates one queued canonical task pinned to the
  playbook id and revision. After success the page reports `Queued task created;
  nothing was dispatched.` and disables the submit button while the result is shown,
  so a second click cannot submit again; close and reopen the form to apply again.
- Clearing **Summary** or **Suggested runtime** on an existing playbook is not
  supported from the panel: blank optional fields are omitted from the update request
  so the stored text remains. The edit form states this and asks for replacement text
  or leaving the fields unchanged.
- See [task playbooks](playbooks.md).

### Reflection tab

- Reads `GET /v1/projects/{id}/reflections` (newest first, limit 50) and shows records:
  verification decision, verification id and revision, task, producer, proposed
  memory, proposed playbook and creation time.
- The **Run reflection tick** button (`POST /v1/projects/{id}/reflections:tick` with
  `{"limit": 8}`) is shown for administrators only. Human operators see `Running a
  reflection tick requires an admin operator.` and remain view-only. The page carries
  the note `Memories are proposed for human review; nothing is verified automatically.`
- The response's `playbook_proposals` flag is true only when the reflection policy's
  `playbooks` toggle is true and a callable `playbook_propose` hook is wired. The hook
  is wired automatically when the playbooks capability is installed with
  `PlaybookPolicy(enabled=True)` and no explicit Python hook is supplied. When the
  flag is false the page shows a notice that playbook proposals are not wired;
  verified outcomes still create proposed memories.
- Records are readable through the API by any principal with project access, but the
  dashboard home for them is this admin/human destination. See
  [post-task reflection](reflection.md).

## Reviews destination

**Reviews** is a destination in the **Agents** group at
`/projects/<id>/reviews`, available to **admin, human and observer** roles. Other
roles do not see it, deep links are ignored for them, and a direct render shows
`Reviews is available to admin, human and observer roles only.` The command palette
lists it for those roles (`Reviews`, hint `Verification queue and reviewer stats`).

- The queue lists verifications for the project with `All`, `Pending`,
  `Needs corrections`, `Verified` and `Rejected` filters. Selecting a row opens the
  detail: producer, assigned reviewers, quorum state, corrections, evidence warning
  when pinned evidence is unavailable, producer-reported summary and test evidence
  (self-reported), trusted local checks, review votes, recused reviewers and the
  recorded review.
- **Observer** is read-only: the page shows `Observer: read-only.`, renders the queue
  and detail, and does not fetch or show reviewer stats, the auto-review section or
  any mutation control.
- **Human operators** can assign a reviewer, run the auto-review preview and tick,
  and see reviewer workload stats. **Recuse** and **Record decision** are not shown to
  humans: for the human role the page shows `Recusal and review decisions require an
  admin operator or the assigned reviewer's own credentials.` and hides those
  controls. The server enforces the same boundary: recusal and decisions require an
  administrator or the assigned reviewer agent's own credentials.
- **Administrators** get every control: assign reviewer, recuse reviewer, record a
  decision (`verified`, `needs_corrections` or `rejected` with a required reason and
  one correction item per line for corrections), auto-review preview and tick, and
  reviewer workload stats.
- Assignment candidates exclude the producer, already assigned reviewers and recused
  reviewers. When the assigned count reaches `required_reviews` the page shows
  `Quorum assignments full` and disables further assignment.
- Quorum labels come from the server fields: `Single reviewer` for a required count
  of one, otherwise `N of M verified votes` with `(K remaining)`, `(pending review)`,
  `(rejected)`, `(needs corrections)` or `(evidence unavailable)` as applicable. When
  several reviewers are assigned, the decision form asks which assigned reviewer is
  acting (the server answers `422 reviewer_agent_id_required` without it). A vote
  below quorum returns a pending verification and the page reports
  `Vote recorded. N of M verified votes (...)`. The vote and recused lists show
  reviewer, decision, reason, decision time, trust or recused id.
- **Auto-review** preview (`POST /v1/review-automation:preview`) is read-only and
  shows pending items, eligible reviewers, required checks, quorum when above one,
  evidence availability and an advisory triage suggestion when an administrator has a
  local decision model configured. **Run review tick** (`POST
  /v1/review-automation:tick`) assigns reviewers, records configured trusted checks
  and records decisions, reporting waiting states (`waiting_review_quorum`,
  `waiting_independent_reviewer`, `evidence_unavailable`), vote counts and correction
  ids.
- **Reviewer workload** (`GET /v1/projects/{id}/reviewer-stats`) is shown to operators
  only: assigned totals and `verified`, `rejected`, `needs_corrections` and `pending`
  counts, with a truncation warning when the scan clipped. Counts only, no ranking or
  score.
- Action-level 403 responses on assign, recuse, decide, preview and tick stay inline
  as the action error instead of revoking the browser session. A 401 still revokes the
  session as everywhere else.

See [objective task verification](task-verification.md).

## Timers v2 in the Timers page

Timers remains `/projects/<id>/timers` (no new destination). Admin and human operators
get the docked editor rail; other project members can read the ledger, fires and
digest, and observers and agents see a read-only notice instead of editor actions.

The editor form adds the timers v2 fields:

- **Schedule** mode as a two-option radio group, `Interval` or `Cron`. Cron mode shows
  a 5-field expression input with a helper example (`0 9 * * 1-5` runs at 09:00 on
  weekdays) and an IANA timezone input defaulting to `UTC`, labelled that `UTC works
  everywhere, non-UTC needs tzdata on Windows`. Switching an interval timer to cron
  sends `interval_minutes: 60`; switching a stored cron timer back to interval sends
  `cron: ""` so the server clears `cron`, `timezone` and `schedule_kind`.
- **Skip agents with an active execution** checkbox maps to
  `conditions.skip_if_agent_busy`. When on, an agent is busy when it has a live task
  execution (a non-terminal task whose execution has no `ended_at` and names the
  agent). Busy targets are skipped for that fire and listed in `skipped_agents` with
  reason `busy`; if every target is busy the fire is recorded as skipped with reason
  `no_agents`. A busy skip does not defer the task to a later fire.
- **Webhook URL (optional)** with helper text: `Loopback http://127.0.0.1:<port>/...
  works by default; remote https URLs work only when the operator allowlisted the
  URL prefix. Delivery is attempted once after the fire commits.`
- A stored webhook URL **cannot be cleared** from the page or through `PATCH`.
  Emptying the field while editing a timer that already has `webhook_url` is refused
  inline: `Webhook URL cannot be removed here; enter a replacement URL or keep the
  existing one.` On the API an explicit `null` answers `422 invalid_request` and an
  empty string answers `422 invalid_webhook_url`. Enter a replacement URL or delete
  the timer instead.

The recent fires table has a **Webhook** column showing a badge from the server's
`webhook_result`: `delivered (HTTP 200)`, `failed (HTTP 500)`,
`attempted; outcome unknown`, or `not recorded` when no result is present. Unknown is
never shown as success. The fire digest deliberately does not include webhook results.

Each ledger row has a **Digest** button that opens a read-only **Fire digest** panel
from `GET /v1/projects/{id}/timers/{timer_id}/digest?limit=20`: newest fires first,
trigger, status, fire time and per-fire task ids and statuses (with
`execution_status` only when a canonical checkpoint carries one). When the server
reports `truncated` the panel says `Truncated: the server limited the fires or tasks
in this digest.` The panel has a Close button and writes nothing.

See [scheduled timers](timers.md).

## Memory review Duplicates perspective

The **Duplicates** perspective is the sixth tab in **Memory review**
(`/projects/<id>/memories`): memories, proposals, contradictions, duplicates, history
and evidence. It is available to **admin and human** roles only. For an observer the
tab is hidden and the suggestions endpoint answers 403 before disclosing whether the
steward policy is enabled.

Selecting the tab calls `GET /v1/projects/{id}/memory-steward:suggestions` with the
selected threshold and `limit=20`. The threshold select offers 30%, 50%, 70% and 100%
shared wording (threshold values 0.3, 0.5, 0.7 and 1.0) and defaults to 0.5; the API
accepts a continuous 0.1 to 1.0 range. The pane labels the view **advisory only**:
clusters group visible verified memories by exact token overlap and never change,
merge or verify anything. Each cluster lists member titles and ids plus shared tokens;
**Open memory** switches to the memories perspective with the memory filter set to
that id. **Refresh** reloads the suggestions. When the policy is off the pane shows
`Memory steward is disabled. Enable the memory_steward policy in the integration
configuration.`; an empty result says `No duplicate wording candidates met this
threshold. Nothing was changed.` There are no mutation controls on the tab.

See [memory steward](memory-steward.md).

## Intake triage actions

Intake has no destination of its own. The action button is shown to **admin and
human** operators on three existing surfaces:

- **Main board**: `Triage to task` on shared board posts (not on agent direct
  messages).
- **Standup**: `Draft task` on each brief for roles that can manage standup settings.
- **Task board**: `Triage to task` in the card detail for operators.

Opening the action renders the shared intake drawer and immediately calls
`POST /v1/projects/{id}/intake:draft` for the exact source kind, id and revision. That
draft request writes nothing; the drawer shows the server note (`Draft only. No task
was created.`) and prefills editable title, description, priority, required
capabilities and an optional assignee picker. Submitting calls `POST
/v1/projects/{id}/intake:create-task` with the same source, `expected_source_revision`
equal to the source revision, the edited fields, and `scope_ids: []`. There is no
scope picker in the drawer, so tasks created here carry no scopes.

A source edited after drafting answers `409 stale_source`; the drawer shows `The
source changed. Close this drawer, refresh the source, then reopen triage.` Success
shows the created task id and `Task queued; nothing was dispatched.` Nothing is
created or dispatched automatically from the source surface, and the drawer renders
nothing for other roles.

See [intake triage](intake-triage.md).

## Deep links

| Path | Destination | Roles |
| --- | --- | --- |
| `/projects/<id>/automation` | Automation: Trigger rules, Supervisor, Playbooks, Reflection tabs | admin, human |
| `/projects/<id>/reviews` | Reviews: verification queue, detail, auto-review, reviewer workload | admin, human, observer |
| `/projects/<id>/timers` | Timers ledger, editor rail (operators) and fire digest | all members read; admin/human edit |
| `/projects/<id>/memories` | Memory review including the Duplicates perspective | admin/human/observer; Duplicates admin/human |

Role-gated deep links fall back to the ordinary default view when the caller's role is
not allowed. `Automation` and `Reviews` were added to the project view list, the
navigation groups and the role-gated view guard so the catch-all route cannot grant
them to a refused role.

## Not in the dashboard

- Agent-facing notifications stay agent-facing: dispute-review notices
  (`memory_dispute_review`) and mention/review notifications are read through the
  agent inbox API and SDK. There is no operator notification inbox UI for them.
- No new page makes model calls or runs a shell. Preview, dry-run and draft requests
  write nothing; every mutation is a canonical audited command with its existing
  authorization. Auto-review preview can include an optional advisory local decision
  triage suggestion when the server has that configured, and it is labeled advisory.
- The new pages are tested with isolated Playwright harnesses and `page.route` stubs
  with policies left at their default off. Enabling the capabilities for a live smoke
  check requires the server integration configuration; the defaults do not seed or
  enable them.
