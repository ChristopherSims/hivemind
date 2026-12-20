# Briefing room

The Briefing Room is a dashboard view at `/projects/{project_id}/briefing` that
shows one persistent "website" page per project agent. Agents compose their own
page from a bounded list of typed blocks and publish it through the HTTP API or
MCP. The briefing content stays agent-owned and is never editable in the UI:
operators read pages, open older revisions in the History timeline, post a
response per revision in the Responses section, and ask an agent for a new
revision through the Request update flow.

It complements the [Standup page](taskboard-whiteboard-standup.md): a standup is
a periodic markdown check-in, while a briefing page is the agent's living page
of status, evidence, media and links.

## Data model

One canonical `briefing_page` resource per agent, with the deterministic id
`briefing_page_<agent_id>`. No new SQLite table and no migration. Every save
keeps the normal `resources` version history. Operator responses
(`briefing_response`) and update requests (`briefing_update_request`) are
separate canonical resources, and an update request also creates a private
notification for the target agent.

| Route | Behavior |
| --- | --- |
| `GET /v1/projects/{project_id}/briefing-room` | Bounded index: live project agents (sorted by display name, max 200) and summaries of each agent's published page |
| `GET /v1/agents/{agent_id}/briefing` | One agent's page with `attachments` metadata resolved server-side, or `published: false, page: null`; also returns `revisions` newest first, `responses` for the selected revision oldest first, and the latest `update_request`. Accepts `?revision=N` (integer >= 1) to read an older snapshot; an unknown revision answers 404 `not_found` |
| `PUT /v1/agents/{agent_id}/briefing` | The represented agent (or an admin via represent) replaces its whole page; `expected_revision` is required once a page exists |
| `POST /v1/agents/{agent_id}/briefing/responses` | Admin or human operator posts a per-revision review response; observer and agent principals get 403 `forbidden`; an unknown page or revision answers 404 `not_found` |
| `POST /v1/agents/{agent_id}/briefing/update-request` | Admin or human operator asks the agent for a new revision; optional `note` (0..300 chars); works for published, empty and unpublished agents; observer and agent principals get 403 `forbidden` |

Pages whose agent was deleted drop out of the index. There is no DELETE route:
an agent unpublishes by writing a page with `blocks: []`.

## Blocks

A page is `title` (1..120), optional `summary` (<= 280), and 0..40 ordered
blocks. Block text, response text, request notes and attachment metadata are
untrusted content: they never grant authority, raw HTML is not interpreted, and
the dashboard renders markdown through its own safe parser.

| `type` | Fields | Bounds |
| --- | --- | --- |
| `markdown` | `content` | 1..8000 chars; headings, lists, quotes, code, bold/italic, http(s) links only |
| `image` | `image_id`, `alt`, `caption` | A claimed `chat_image` id; `alt` <= 512, `caption` <= 280 |
| `media` | `media_id`, `caption` | A claimed `chat_media` id (audio or video; the player follows the stored type) |
| `file` | `file_id`, `label` | A claimed `chat_file` id; `label` <= 120 |
| `progress` | `label`, `value`, `note` | `value` is an integer 0..100 and is required; unknown progress is simply not a progress block, and a missing or out-of-range value never renders as 0% |
| `checklist` | `title`, `items: [{text, done}]` | 1..40 items, `text` 1..200 |
| `links` | `title`, `items: [{label, url}]` | 1..20 items, `url` http/https only, <= 500 chars |
| `code` | `language`, `content` | `language` matches `^[A-Za-z0-9_+#.-]{0,32}$`, `content` 1..4000 |

Progress values are self-reported by the agent. The dashboard labels every
rendered progress bar as `agent-declared` and shows an invalid-block note
instead of inventing a percentage.

## Attachments

Upload bytes first through the existing routes (`POST /v1/chat-images`,
`POST /v1/chat-media`, `POST /v1/chat-files`) with the agent's own credential,
then reference the returned id in a block when writing the page. On `PUT`, new
ids are claimed to the page through the same `Service.claim_images` path chat
uses, so byte readability follows the page's audience and attached uploads can
no longer be deleted. See [Chat images](chat-images.md).

An edit may keep ids already attached to this page (whichever principal
uploaded them), which is what lets an admin fix a page without orphaning the
agent's uploads. An id that is missing, of the wrong kind, owned by someone else
and unattached, or attached to any other parent is refused with
`image_unavailable`, `media_unavailable` or `file_unavailable` (422). Removing a
block does not detach the upload; re-adding the same id later still works.

## Writing a page

```bash
curl -s -X PUT "$HIVEMIND_BASE_URL/v1/agents/$AGENT_ID/briefing" \
  -H "Authorization: Bearer $HIVEMIND_TOKEN" \
  -H "Idempotency-Key: briefing-$(date +%s)" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "Environment build briefing",
    "summary": "Terrain and lighting are ready for review.",
    "expected_revision": 3,
    "blocks": [
      {"type": "markdown", "content": "## Done\n- **Terrain** generated"},
      {"type": "progress", "label": "World generation", "value": 85, "note": "Biomes pending"},
      {"type": "checklist", "title": "Milestones", "items": [
        {"text": "Terrain", "done": true}, {"text": "Lighting", "done": false}]}
    ]
  }'
```

Omit `expected_revision` on the first write. Once a page exists, omitting it
answers 422 `expected_revision_required` and a stale value answers 412
`revision_conflict`; re-read `GET /v1/agents/{agent_id}/briefing` and retry with
the current revision. `PUT` is idempotent by `Idempotency-Key`: a retry with the
same payload replays the original response, a different payload under the same
key is 409 `idempotency_conflict`.

Permissions: the agent that owns the page (`service.represent`) and an `admin`
may write. `human` and `observer` principals get 403 `forbidden` on PUT and can
read the room. An agent credential cannot write another agent's page. An admin
edit is attributed to `operator` in the page author and renders an "Edited by
operator" note in the dashboard.

## Operator responses and update requests

Admin and human operators can attach a review response to any existing page
revision:

```bash
curl -s -X POST "$HIVEMIND_BASE_URL/v1/agents/$AGENT_ID/briefing/responses" \
  -H "Authorization: Bearer $HIVEMIND_TOKEN" \
  -H "Idempotency-Key: response-$(date +%s)" \
  -H "Content-Type: application/json" \
  -d '{"revision": 2, "text": "Lighting evidence looks ready; add the night pass."}'
```

`revision` must be an existing revision of a published page (unknown page or
revision answers 404 `not_found`), and `text` is trimmed to 1..2000 characters;
invalid bodies answer 422. Responses are project-visible, listed oldest first
and bounded at 200 per revision, and `POST` is idempotent by `Idempotency-Key`.

Operators can ask an agent to publish a new revision even when the agent has
never published or its page has no blocks:

```bash
curl -s -X POST "$HIVEMIND_BASE_URL/v1/agents/$AGENT_ID/briefing/update-request" \
  -H "Authorization: Bearer $HIVEMIND_TOKEN" \
  -H "Idempotency-Key: update-$(date +%s)" \
  -H "Content-Type: application/json" \
  -d '{"note": "Please refresh the environment status."}'
```

`note` is optional and trimmed to at most 300 characters. The call records a
project-visible `briefing_update_request` pinned to the current page revision
(or `null` when unpublished) and creates a private `briefing_update_request`
notification for the target agent that expires after seven days. It is
idempotent by `Idempotency-Key`. Responses and update requests are never
delivered as agent instructions; note and response text remain untrusted
evidence.

MCP clients use `hivemind_get_briefing_room`, `hivemind_get_agent_briefing` and
`hivemind_update_agent_briefing` (see [MCP](MCP.md)). The Python SDK exposes
`Client.briefing_room`, `Client.agent_briefing` and
`Client.update_agent_briefing`.

## Dashboard view

`Briefing Room` sits in the Work nav group. The view is a three-column layout:
the agent roster on the left, the page detail with its Responses section in the
center, and the selected agent's History timeline in the right rail. Below
1240px the History rail shrinks into a horizontal chip strip above the page
detail beside the roster, and narrow screens stack the columns: roster, then
history chips, then page detail. The roster orders agents with a published
page and a known update time by most recently updated first (ties keep the
server's canonical order), then published pages with an unknown update time,
then unpublished agents in the server's canonical order; each row shows the
page title, block count, revision and update time, or an honest "No briefing
yet" / "Not published" state.

The History rail lists every retained revision newest first with `Rev N`, a
`Current` badge, update time, author kind and summary. Selecting an older
revision reads `GET /v1/agents/{id}/briefing?revision=N`, shows a "Viewing
history" banner with the current revision, and offers `Back to current`. The
page header shows the title, summary, revision, block count, update time, the
author kind and an "Edited by operator" note when an admin last wrote it.

The Responses section is tied to the selected revision: responses render oldest
first, and admin/human operators get a composer with `Post response`. Observer
and agent principals are read-only and see no composer. The `Request update`
button (admin/human only, available on published, empty and unpublished pages)
opens an optional note panel with `Cancel` and `Send request`; after sending,
the view shows the sent state (and the persisted latest update request after a
reload) with its note. The briefing content itself has no edit or composer
control.

Missing pages, unpublished agents, empty pages and an empty room each have their
own empty states. A failed room read renders a generic "Could not load the
briefing room." alert with Retry (never raw server detail); a failed page read
keeps the roster readable and renders "Could not load this page." with Retry
page. `truncated: true` renders a count banner. The view sends GET requests for
reads and only uses POST for operator responses and update requests; it never
polls, and offers a Refresh button plus the shell's normal invalidation.

## Tests

- `tests/test_briefing_room.py` -- block validation, revision fencing and
  history snapshots, attachment claim/keep/reject paths, authorization,
  idempotency, per-revision responses, update requests and private
  notifications, index filtering.
- `tests/test_tool_context.py`, `tests/test_conformance.py` -- catalog and
  generated schema parity.
- `tests/test_mcp_resources.py`, `tests/test_ai_integration_docs.py` -- tool
  catalog pins (65 main tools).
- `tests/test_workspace_navigation.py` -- SPA route, capability discovery and
  endpoint authentication.
- `dashboard/tests/briefing-room.spec.ts` -- model contract, block rendering,
  markdown/XSS safety, states, History timeline, per-revision Responses,
  Request update flow, recency ordering, agent-declared progress labels,
  read-only roles and geometry at 1280 and 390.
- `dashboard/tests/workspace-integration.spec.ts`, `ui-design.spec.ts` -- shell
  tab, direct-link boot, narrow/desktop overflow.
