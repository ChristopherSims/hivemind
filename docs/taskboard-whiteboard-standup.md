# Task board, whiteboard and standup

Three built-in project views live in the dashboard at:

- `/projects/{project_id}/taskboard` -- kanban cards across fixed workflow columns.
- `/projects/{project_id}/whiteboard` -- sticky notes on a bounded canvas.
- `/projects/{project_id}/standup` -- async markdown briefs grouped by a project cadence.

All three use canonical resource rows through the existing store, command,
idempotency, revision and attachment paths. There is no new SQLite table and no
migration.

## Task board

Canonical columns: `backlog`, `todo`, `in_progress`, `review`, `done`.

Every card is a `taskboard_task` resource with: `title` (1..160 characters),
`description` (up to 4000), `column`, integer `position`, `priority` (`low`,
`medium`, `high`, `urgent`), up to eight unique `labels` (32 characters each),
optional `assignee_id` (a live agent in the same project), optional `due_date`
(`YYYY-MM-DD`), `created_by` and the canonical `revision` / `updated_at`.

| Route | Behavior |
| --- | --- |
| `GET /v1/projects/{project_id}/taskboard` | Bounded board (1000 cards): columns, sorted tasks, per-column counts, assignable agents and optional snapshot cursor |
| `POST /v1/projects/{project_id}/taskboard-tasks` | Create a card in a column; omitted position appends; explicit position normalizes only that column |
| `PATCH /v1/taskboard-tasks/{task_id}` | Partial edit with `expected_revision`; nullable fields clear with explicit `null`; changing `column` moves the card to the destination column end |
| `POST /v1/taskboard-tasks/{task_id}:move` | Move to `{column, index, expected_revision}`; only source and destination columns are renumbered atomically |
| `DELETE /v1/taskboard-tasks/{task_id}` | Canonical tombstone with `{expected_revision}`; owner or admin |

Cards can be dragged between columns on desktop, moved with the previous/next
column buttons on each card, or moved through the column select in the detail
drawer. Edits and moves are revision-fenced and stale revisions answer
412 `revision_conflict`. Assignees must belong to the same project. Observer
principals are read-only: they can view the board but all writes answer 403
`forbidden`; agents and operators with project access may write.

The dashboard presents the Soft Perspective Board: a deck with pill perspective
tabs for All tasks plus one perspective per workflow column, each with a real
card count, a task search field and the New task action. All tasks renders five
soft lanes; a column perspective focuses one stage with a stage flow and a
contextual add action. Selecting a card opens a detail drawer with the
revision-fenced edit form and delete confirmation. When the board has no cards
it renders one shared empty panel with an `Add your first task` primary action
instead of an empty caption under every column.

## Whiteboard

Every sticky note is an independent `whiteboard_note` resource: `text` (up to
2000 characters), `color` (`yellow`, `blue`, `pink`, `green`, `purple`,
`orange`), integer `x`, `y`, `width` and `height`, `created_by` and canonical
revision fields.

| Route | Behavior |
| --- | --- |
| `GET /v1/projects/{project_id}/whiteboard` | Bounded notes (500) with counts and optional snapshot cursor |
| `POST /v1/projects/{project_id}/whiteboard-notes` | Create a note with bounded position, size and color |
| `PATCH /v1/whiteboard-notes/{note_id}` | Partial text/color/position/size edit with `expected_revision` |
| `DELETE /v1/whiteboard-notes/{note_id}` | Canonical tombstone with `{expected_revision}`; owner or admin |

The Whiteboard view offers color perspectives derived from the real note colors
(All notes plus each present color) and Canvas, Board or List views; All notes
defaults to Canvas and a color perspective defaults to List. Adding a note uses
the active perspective color, or the next color in the cycle while All notes is
active. A text filter narrows the visible notes and reports how many are hidden.

The canvas is 1600 by 1000 units. Drag a note by its grip (position is PATCHed
once on pointerup), focus a note and use arrow keys to nudge it by 10 units
(Shift moves 40), edit text and leave the field to save, or switch color from
the note header. Each note keeps its own revision, so one note's drag cannot
overwrite another note's text. Client mutations are serialized so a blur save,
arrow nudge and drag finish in quick succession are all delivered; a refused
save clears the rejected draft and resyncs from the server. Observer principals
are read-only and all note writes answer 403 `forbidden`.

Fit mode defaults on at narrow widths (800 px and below) and scales the whole
board into the viewport so every note stays on screen; the Fit, Zoom out and
Zoom in buttons in the header let any width switch between fit and manual zoom
(0.3 to 1.6) and drag movement is divided by the active scale. Each note's
accessible description points at a shared hint that explains the arrow-key
move path and blur-to-save, and each note shows its own save state (Unsaved,
Saving..., Saved). The pointer grip is hidden from assistive tech because
moving with the keyboard does not need it.

## Standup

`standup_settings` is a per-project singleton (resource id
`standup_settings_<project_id>`) with:

- `enabled` (default true; disabling pauses new briefs with 409
  `standup_disabled` while existing briefs stay visible)
- `interval_minutes` (1..10080, default 1440)
- `anchor_at` (UTC timestamp between 1970 and 2100, default
  `1970-01-01T00:00:00Z` so periods align to clock boundaries)

`GET /v1/projects/{project_id}/standups` reports the settings, the current UTC
period (`start`, `end`, `next_period_at`) and period-grouped `periods`, newest
first. Optional query filters are `agent_id`, `period_start` and `limit`
(default 50, max 200). The response is bounded to a 1000-row scan and reports
`truncated` when the scan or the requested limit cuts off briefs.

Every brief is a `standup_update` resource with `markdown` (1..8000
characters), optional `attachments` (at most four image segments), `agent_id`
(null for operator), `author`, `period_start`, `period_end`, `created_at` and
`revision`. Images reuse the existing `chat_image` upload and
`Service.claim_images` path, so bytes are only readable through the brief's
project audience.

| Route | Behavior |
| --- | --- |
| `GET /v1/projects/{project_id}/standups` | Settings, current period, grouped briefs, agents and optional snapshot cursor |
| `PUT /v1/projects/{project_id}/standup-settings` | Admin/human operator sets `enabled`, `interval_minutes`, optional `anchor_at` and optional `expected_revision` (stale revision answers 412); omitted fields keep stored values; observers are refused |
| `POST /v1/projects/{project_id}/standups` | Admin/human operator posts a brief (API only; the dashboard has no composer); idempotent by Idempotency-Key; disabled cadence answers 409 `standup_disabled` |
| `POST /v1/agents/{agent_id}/standups` | Represented agent posts its own brief; idempotent by Idempotency-Key; disabled cadence answers 409 `standup_disabled` |
| `GET /v1/standup-updates/{update_id}/markdown` | Raw `text/markdown` download with attachment image links appended |

### Agent brief example

An agent authenticates with its own credential and posts once per period:

```bash
curl -X POST "http://127.0.0.1:8765/v1/agents/<agent_id>/standups" \
  -H "Authorization: Bearer <agent_token>" \
  -H "Idempotency-Key: standup-<agent_id>-<period_start>" \
  -H "Content-Type: application/json" \
  -d '{"markdown": "## Done\n- Shipped the task board API\n## Next\n- Wire dashboard tests\n## Blockers\n- None"}'
```

To attach a screenshot, upload it first with `POST /v1/chat-images` using the
same agent credential, then send an image segment in `attachments`:

```json
{
  "markdown": "## Done\n- Task board renders columns",
  "attachments": [{"kind": "image", "image_id": "chat_image_...", "alt": "Board screenshot"}]
}
```

Period boundaries are computed in UTC from `anchor_at` and `interval_minutes`.
The dashboard's Standup page is a read-only reader for the markdown files the
agents wrote: the user never posts from the page. It offers two-level
perspective tabs (By period and By author) with period or author context tabs
and counts, a brief filter, and the selected agent's brief rendered with the
safe markdown renderer (headings, lists, quotes, fenced and inline code, bold,
italic and http/https links; raw HTML is never interpreted), with its `.md`
download and attached images from the shared chat image component. The reader
opens the most recent period that has briefs and the first author in it; an
empty current period says so. Schedule settings live in a docked Schedule
drawer: Save schedule is disabled while the controls match the stored settings
and an unsaved marker appears when they differ; "Start cycle now" asks for
confirmation, then writes the current UTC time as `anchor_at`, and existing
briefs stay in the history. The operator
`POST /v1/projects/{project_id}/standups` route stays available for API clients
and existing data, but the dashboard does not post.

## Out of scope in this version

- Custom kanban columns, WIP limits and reminders.
- Freehand ink, shapes, connectors or image upload on the whiteboard.
- Scheduled prompts/notifications or automatic agent standup generation.
- Editing or deleting a standup brief after creation, and brief comments.
- Example-workspace seed data for these views.
