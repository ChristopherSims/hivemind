"""Per-agent Briefing Room pages: block-structured, agent-owned project pages.

Each project agent owns at most one canonical ``briefing_page`` resource with a
deterministic id (``briefing_page_<agent_id>``). Pages are a bounded, ordered
list of typed blocks so an agent can publish text, images, audio/video, files,
progress, checklists, links and code without sending HTML, JavaScript, or
touching frontend source.

Attachments reuse the existing chat upload pipeline (``chat_image``,
``chat_file``, ``chat_media``) and ``Service.claim_images``; there is no new
SQLite table, no new upload route and no migration. Page text and attachment
metadata are untrusted content and never grant authority.

Routes
------
- ``GET /v1/projects/{project_id}/briefing-room`` -- bounded index of project
  agents and their published page summaries.
- ``GET /v1/agents/{agent_id}/briefing`` -- one agent's page with resolved
  attachment metadata, revision history, per-revision operator responses and
  the latest update request. ``?revision=N`` selects an older revision snapshot.
- ``PUT /v1/agents/{agent_id}/briefing`` -- the represented agent (or an admin)
  creates or replaces its page; revision-fenced once it exists and idempotent by
  Idempotency-Key.
- ``POST /v1/agents/{agent_id}/briefing/responses`` -- an admin or human
  operator posts a review response for one existing revision.
- ``POST /v1/agents/{agent_id}/briefing/update-request`` -- an admin or human
  operator asks an agent for a new revision; also delivered to that agent as a
  private notification.
"""
from __future__ import annotations

import json
import time
from typing import Annotated, Literal, Union
from urllib.parse import urlparse

from fastapi import Depends, Header, Query, Request
from pydantic import Field, field_validator

from .models import ID, Model
from .storage import Problem, now

PAGE_KIND = "briefing_page"
PAGE_PREFIX = "briefing_page_"
RESPONSE_KIND = "briefing_response"
REQUEST_KIND = "briefing_update_request"
NOTIFICATION_KIND = "notification"
OPERATOR_ROLES = ("admin", "human")
MAX_RESPONSE_TEXT = 2000
MAX_REQUEST_NOTE = 300
MAX_RESPONSES = 200
REQUEST_NOTIFICATION_TTL = 7 * 86400
ATTACHMENT_CONTENT_TYPE = "application/vnd.hivemind.chat+json"
MAX_TITLE = 120
MAX_SUMMARY = 280
MAX_BLOCKS = 40
MAX_MARKDOWN = 8000
MAX_CODE = 4000
MAX_CAPTION = 280
MAX_ALT = 512
MAX_LABEL = 120
MAX_CHECKLIST_ITEMS = 40
MAX_LINKS = 20
MAX_URL = 500
MAX_AGENTS = 200
MAX_PAGES = 200
SCAN_LIMIT = 1000
CODE_LANGUAGE = r"^[A-Za-z0-9_+#.-]{0,32}$"

# Block type -> (id field, attachment kind, canonical resource kind).
ATTACHMENT_BLOCKS = {
    "image": ("image_id", "image", "chat_image"),
    "media": ("media_id", "media", "chat_media"),
    "file": ("file_id", "file", "chat_file"),
}


def page_id_for(agent_id: str) -> str:
    """Deterministic page resource id: one page per agent, no index table."""
    return PAGE_PREFIX + agent_id


def _http_url(value: str) -> str:
    if not isinstance(value, str):
        raise ValueError("url must be a string")
    text = value.strip()
    if not text or len(text) > MAX_URL or any(
            ch.isspace() or ord(ch) < 32 or 0x7F <= ord(ch) <= 0x9F for ch in text):
        raise ValueError("url must be one http(s) URL without whitespace or control characters")
    parsed = urlparse(text)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("url must use http or https")
    return text


class MarkdownBlock(Model):
    type: Literal["markdown"]
    content: Annotated[str, Field(min_length=1, max_length=MAX_MARKDOWN)]


class ImageBlock(Model):
    type: Literal["image"]
    image_id: ID
    alt: Annotated[str, Field(max_length=MAX_ALT)] = ""
    caption: Annotated[str, Field(max_length=MAX_CAPTION)] = ""


class MediaBlock(Model):
    type: Literal["media"]
    media_id: ID
    caption: Annotated[str, Field(max_length=MAX_CAPTION)] = ""


class FileBlock(Model):
    type: Literal["file"]
    file_id: ID
    label: Annotated[str, Field(max_length=MAX_LABEL)] = ""


class ProgressBlock(Model):
    type: Literal["progress"]
    label: Annotated[str, Field(min_length=1, max_length=MAX_LABEL)]
    value: Annotated[int, Field(ge=0, le=100)]
    note: Annotated[str, Field(max_length=MAX_CAPTION)] = ""


class ChecklistItem(Model):
    text: Annotated[str, Field(min_length=1, max_length=200)]
    done: bool = False


class ChecklistBlock(Model):
    type: Literal["checklist"]
    title: Annotated[str, Field(max_length=MAX_LABEL)] = ""
    items: Annotated[list[ChecklistItem], Field(min_length=1, max_length=MAX_CHECKLIST_ITEMS)]


class LinkItem(Model):
    label: Annotated[str, Field(min_length=1, max_length=MAX_LABEL)]
    url: Annotated[str, Field(max_length=MAX_URL)]

    @field_validator("url")
    @classmethod
    def validate_url(cls, value):
        return _http_url(value)


class LinksBlock(Model):
    type: Literal["links"]
    title: Annotated[str, Field(max_length=MAX_LABEL)] = ""
    items: Annotated[list[LinkItem], Field(min_length=1, max_length=MAX_LINKS)]


class CodeBlock(Model):
    type: Literal["code"]
    language: Annotated[str, Field(max_length=32, pattern=CODE_LANGUAGE)] = ""
    content: Annotated[str, Field(min_length=1, max_length=MAX_CODE)]


Block = Annotated[
    Union[MarkdownBlock, ImageBlock, MediaBlock, FileBlock, ProgressBlock,
          ChecklistBlock, LinksBlock, CodeBlock],
    Field(discriminator="type"),
]


class BriefingPageUpdate(Model):
    """Full replacement of the represented agent's briefing page."""

    title: Annotated[str, Field(min_length=1, max_length=MAX_TITLE)]
    summary: Annotated[str, Field(max_length=MAX_SUMMARY)] | None = None
    blocks: Annotated[list[Block], Field(max_length=MAX_BLOCKS)] = []
    expected_revision: Annotated[int, Field(ge=1)] | None = None

    @field_validator("title", mode="before")
    @classmethod
    def _trim_title(cls, value):
        return value.strip() if isinstance(value, str) else value

    @field_validator("summary", mode="before")
    @classmethod
    def _normalize_summary(cls, value):
        if value is None:
            return None
        if isinstance(value, str):
            text = value.strip()
            return text or None
        return value


class BriefingResponseCreate(Model):
    """Operator review response attached to one briefing page revision."""

    revision: Annotated[int, Field(ge=1)]
    text: Annotated[str, Field(min_length=1, max_length=MAX_RESPONSE_TEXT)]

    @field_validator("text", mode="before")
    @classmethod
    def _trim_text(cls, value):
        return value.strip() if isinstance(value, str) else value


class BriefingUpdateRequestCreate(Model):
    """Operator request asking an agent to publish a new briefing revision."""

    note: Annotated[str, Field(max_length=MAX_REQUEST_NOTE)] = ""

    @field_validator("note", mode="before")
    @classmethod
    def _trim_note(cls, value):
        return value.strip() if isinstance(value, str) else value


def _agent_list(store, principal, project_id):
    """Visible live project agents by lowercased display name, plus overflow flag.

    Scans at most SCAN_LIMIT + 1 rows in deterministic display-name order so the
    alphabetically first MAX_AGENTS are selected regardless of resource seq order.
    Returns every visible agent up to the scan bound; callers slice to MAX_AGENTS
    after reading the overflow flag.
    """
    rows = store.db.execute(
        "SELECT * FROM resources WHERE kind='agent' AND project=? AND deleted=0 "
        "ORDER BY lower(json_extract(body,'$.display_name')) ASC, id ASC LIMIT ?",
        (project_id, SCAN_LIMIT + 1)).fetchall()
    scan_truncated = len(rows) > SCAN_LIMIT
    items = []
    for row in rows[:SCAN_LIMIT]:
        if not store.visible(row, principal):
            continue
        body = json.loads(row["body"])
        if not body.get("id"):
            continue
        items.append({"id": body.get("id"), "display_name": body.get("display_name"),
                      "zone": body.get("zone")})
    items.sort(key=lambda item: ((item.get("display_name") or "").lower(), item["id"]))
    return items, bool(scan_truncated or len(items) > MAX_AGENTS)


def _page_row(store, agent_id):
    """Raw page row for an agent, or None when absent or tombstoned."""
    try:
        row = store.raw(page_id_for(agent_id))
    except Problem:
        return None
    if row["kind"] != PAGE_KIND or row["deleted"]:
        return None
    return row


def _scan_pages(store, principal, project_id):
    """Visible briefing_page bodies in the project, bounded at SCAN_LIMIT rows."""
    rows = store.db.execute(
        "SELECT * FROM resources WHERE kind=? AND project=? AND deleted=0 "
        "ORDER BY seq DESC LIMIT ?",
        (PAGE_KIND, project_id, SCAN_LIMIT + 1)).fetchall()
    scan_truncated = len(rows) > SCAN_LIMIT
    pages = []
    for row in rows[:SCAN_LIMIT]:
        if not store.visible(row, principal):
            continue
        pages.append(json.loads(row["body"]))
    return pages, scan_truncated


def _attachment_segments(blocks):
    """Unique segment-shaped references for the attachment blocks in a page.

    Deduplicated by (kind, id): Service.claim_images iterates content.segments and
    fails on a second claim of the same id, so the list must never repeat an id.
    """
    seen, segments = set(), []
    for block in blocks:
        spec = ATTACHMENT_BLOCKS.get(block.get("type"))
        if spec is None:
            continue
        field, kind, _resource_kind = spec
        attachment_id = block.get(field)
        if not isinstance(attachment_id, str) or (kind, attachment_id) in seen:
            continue
        seen.add((kind, attachment_id))
        segment = {"kind": kind, field: attachment_id}
        if kind == "image":
            alt = (block.get("alt") or "").strip()
            if alt:
                segment["alt"] = alt
        segments.append(segment)
    return segments


def _resolved_attachments(store, page_id, segments):
    """Server-verified metadata for attachments claimed to this page."""
    out = {}
    for segment in segments:
        kind = segment.get("kind")
        spec = ATTACHMENT_BLOCKS.get(kind)
        if spec is None:
            continue
        field, _kind, resource_kind = spec
        attachment_id = segment.get(field)
        try:
            row = store.raw(attachment_id)
            body = json.loads(row["body"])
        except (Problem, TypeError, ValueError):
            continue
        if row["kind"] != resource_kind:
            continue
        if (body.get("attached_to") or {}) != {"kind": PAGE_KIND, "id": page_id}:
            continue
        item = {"id": attachment_id, "kind": kind, "media_type": body.get("media_type")}
        for extra in ("filename", "width", "height", "size_bytes"):
            if body.get(extra) is not None:
                item[extra] = body[extra]
        out[attachment_id] = item
    return out


def _agent_view(agent):
    return {"id": agent.get("id"), "display_name": agent.get("display_name"),
            "zone": agent.get("zone")}


def _page_view(body, agent, attachments):
    view = {
        "id": body.get("id"),
        "project_id": body.get("project_id"),
        "agent_id": body.get("agent_id"),
        "agent": agent,
        "title": body.get("title") or "",
        "summary": body.get("summary"),
        "blocks": body.get("blocks") or [],
        "attachments": attachments,
        "author": body.get("author") or {"kind": "agent", "agent_id": body.get("agent_id")},
        "created_at": body.get("created_at"),
        "updated_at": body.get("updated_at"),
        "revision": body.get("revision"),
    }
    if body.get("demo"):
        view["demo"] = True
    return view


def _page_summary(body, agent):
    view = {
        "page_id": body.get("id"),
        "agent_id": body.get("agent_id"),
        "agent": agent,
        "title": body.get("title") or "",
        "summary": body.get("summary"),
        "block_count": len(body.get("blocks") or []),
        "revision": body.get("revision"),
        "updated_at": body.get("updated_at"),
        "author": body.get("author") or {"kind": "agent", "agent_id": body.get("agent_id")},
    }
    if body.get("demo"):
        view["demo"] = True
    return view


def _split_attachments(store, principal, project_id, page_id, segments):
    """Return the segments to claim (new uploads) or raise 422 *_unavailable.

    Acceptable references: a kind-matched, non-deleted row in this project that
    is either (a) unattached and owned by the calling principal (claimed on this
    write) or (b) already attached to this exact page (kept across an edit,
    whichever principal uploaded it originally).
    """
    new_segments = []
    for segment in segments:
        kind = segment["kind"]
        field, _kind, resource_kind = ATTACHMENT_BLOCKS[kind]
        attachment_id = segment[field]
        code = f"{kind}_unavailable"
        try:
            row = store.raw(attachment_id)
            body = json.loads(row["body"])
        except (Problem, TypeError, ValueError):
            raise Problem(code, 422) from None
        if row["kind"] != resource_kind or row["project"] != project_id or row["deleted"]:
            raise Problem(code, 422)
        attached = body.get("attached_to")
        if attached:
            if attached != {"kind": PAGE_KIND, "id": page_id}:
                raise Problem(code, 422)
            continue
        if row["owner"] != principal["id"]:
            raise Problem(code, 422)
        new_segments.append(segment)
    return new_segments


def _room_payload(store, principal, project_id, at_epoch):
    all_agents, agents_truncated = _agent_list(store, principal, project_id)
    agents = all_agents[:MAX_AGENTS]
    known = {agent["id"]: agent for agent in agents}
    pages, scan_truncated = _scan_pages(store, principal, project_id)
    by_agent = {}
    for body in pages:
        agent_id = body.get("agent_id")
        if agent_id not in known or agent_id in by_agent:
            continue
        by_agent[agent_id] = body
    ordered = [by_agent[agent["id"]] for agent in agents if agent["id"] in by_agent]
    summaries = [_page_summary(body, _agent_view(known[body["agent_id"]])) for body in ordered]
    # Overflow is judged before slicing agents or summaries so both bounds stay
    # reachable when the two limits are equal (MAX_AGENTS == MAX_PAGES == 200).
    page_truncated = len(pages) > MAX_PAGES
    truncated = bool(scan_truncated or agents_truncated or page_truncated)
    return {
        "project_id": project_id,
        "agents": agents,
        "pages": summaries[:MAX_PAGES],
        "limits": {"agents": MAX_AGENTS, "pages": MAX_PAGES, "blocks": MAX_BLOCKS},
        "truncated": truncated,
        "generated_at": at_epoch,
    }


def _operator_author(principal):
    author = {"kind": "operator", "role": principal.get("role")}
    for field in ("user_hash", "instance_hash"):
        if principal.get(field):
            author[field] = principal[field]
    return author


def _revision_bodies(store, row):
    """Revision -> snapshot body map built from the versions table plus the live row.

    Deduplicated by revision; the live page row always wins for its revision so
    the current revision is never lost even if its versions row is missing.
    """
    bodies = {}
    rows = store.db.execute(
        "SELECT revision, body FROM versions WHERE id=? ORDER BY revision DESC",
        (row["id"],)).fetchall()
    for version in rows:
        try:
            body = json.loads(version["body"])
        except (TypeError, ValueError):
            continue
        if isinstance(body, dict):
            bodies[version["revision"]] = body
    current = json.loads(row["body"])
    bodies[row["revision"]] = current
    return bodies


def _revision_entries(row, bodies):
    entries = []
    for revision in sorted(bodies, reverse=True):
        body = bodies[revision]
        entries.append({
            "revision": revision,
            "title": body.get("title") or "",
            "summary": body.get("summary"),
            "updated_at": body.get("updated_at"),
            "author": body.get("author") or {"kind": "agent", "agent_id": body.get("agent_id")},
            "block_count": len(body.get("blocks") or []),
            "current": revision == row["revision"],
        })
    return entries


def _response_view(body):
    return {
        "id": body.get("id"),
        "project_id": body.get("project_id"),
        "agent_id": body.get("agent_id"),
        "page_id": body.get("page_id"),
        "revision": body.get("page_revision"),
        "text": body.get("text"),
        "author": body.get("author"),
        "created_at": body.get("created_at"),
    }


def _request_view(body):
    return {
        "id": body.get("id"),
        "project_id": body.get("project_id"),
        "agent_id": body.get("agent_id"),
        "note": body.get("note") or "",
        "author": body.get("author"),
        "created_at": body.get("created_at"),
        "revision": body.get("page_revision"),
    }


def _responses_for(store, principal, project_id, agent_id, revision):
    """Oldest-first operator responses for one agent revision, bounded at MAX_RESPONSES."""
    rows = store.db.execute(
        "SELECT * FROM resources WHERE kind=? AND project=? AND deleted=0 "
        "AND json_extract(body,'$.agent_id')=? "
        "AND json_extract(body,'$.page_revision')=? "
        "ORDER BY seq ASC LIMIT ?",
        (RESPONSE_KIND, project_id, agent_id, revision, MAX_RESPONSES)).fetchall()
    items = []
    for row in rows:
        if not store.visible(row, principal):
            continue
        items.append(_response_view(json.loads(row["body"])))
    return items[:MAX_RESPONSES]


def _latest_update_request(store, principal, project_id, agent_id):
    """Newest operator update request for one agent, or None."""
    rows = store.db.execute(
        "SELECT * FROM resources WHERE kind=? AND project=? AND deleted=0 "
        "AND json_extract(body,'$.agent_id')=? ORDER BY seq DESC LIMIT ?",
        (REQUEST_KIND, project_id, agent_id, 50)).fetchall()
    for row in rows:
        if not store.visible(row, principal):
            continue
        return _request_view(json.loads(row["body"]))
    return None


def _detail_payload(store, principal, agent, revision=None):
    agent_view = _agent_view(agent)
    row = _page_row(store, agent["id"])
    project_id = agent["project_id"]
    if row is None:
        if revision is not None:
            raise Problem("not_found", 404)
        return {"agent": agent_view, "published": False, "page": None, "revisions": [],
                "responses": [],
                "update_request": _latest_update_request(store, principal, project_id, agent["id"])}
    bodies = _revision_bodies(store, row)
    entries = _revision_entries(row, bodies)
    selected = row["revision"]
    if revision is not None:
        if revision not in bodies:
            raise Problem("not_found", 404)
        selected = revision
    body = bodies[selected]
    segments = _attachment_segments(body.get("blocks") or [])
    attachments = _resolved_attachments(store, row["id"], segments)
    return {
        "agent": agent_view,
        "published": True,
        "page": _page_view(body, agent_view, attachments),
        "revisions": entries,
        "responses": _responses_for(store, principal, project_id, agent["id"], selected),
        "update_request": _latest_update_request(store, principal, project_id, agent["id"]),
    }


def install(app, service, principal, command, envelope, **options):
    """Register the Briefing Room routes and mark the capability available."""
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    store = service.store
    app.state.briefing_room = {"available": True}

    @app.get("/v1/projects/{project_id}/briefing-room")
    async def briefing_room(request: Request, project_id: str, p=Depends(principal)):
        """Read the bounded per-agent briefing index for a project."""
        with store.lock:
            p = app.state.authenticate_request(request)
            service.project_access(p, project_id)
            return envelope(_room_payload(store, p, project_id, time.time()))

    @app.get("/v1/agents/{agent_id}/briefing")
    async def agent_briefing(request: Request, agent_id: str,
                             revision: int | None = Query(None, ge=1),
                             p=Depends(principal)):
        """Read one agent's briefing page, its revision history, responses and update request."""
        with store.lock:
            p = app.state.authenticate_request(request)
            agent = store.get(agent_id, p, "agent")
            service.project_access(p, agent["project_id"])
            return envelope(_detail_payload(store, p, agent, revision))

    @app.post("/v1/agents/{agent_id}/briefing/responses")
    async def agent_briefing_response(agent_id: str, body: BriefingResponseCreate,
                                      p=Depends(principal),
                                      idempotency_key: str | None = Header(None)):
        """Admin or human operator posts a response for one page revision; idempotent by key."""
        def create():
            agent = store.get(agent_id, p, "agent")
            project_id = agent["project_id"]
            service.project_access(p, project_id)
            if p.get("role") not in OPERATOR_ROLES:
                raise Problem("forbidden", 403)
            row = _page_row(store, agent_id)
            if row is None:
                raise Problem("not_found", 404)
            if body.revision not in _revision_bodies(store, row):
                raise Problem("not_found", 404)
            saved = service.create(p, RESPONSE_KIND, {
                "project_id": project_id,
                "agent_id": agent_id,
                "page_id": row["id"],
                "page_revision": body.revision,
                "text": body.text,
                "author": _operator_author(p),
            })
            return _response_view(saved)
        return command(p, "briefing_response:" + agent_id, idempotency_key, body, create)

    @app.post("/v1/agents/{agent_id}/briefing/update-request")
    async def agent_briefing_update_request(agent_id: str, body: BriefingUpdateRequestCreate,
                                            p=Depends(principal),
                                            idempotency_key: str | None = Header(None)):
        """Admin or human operator asks an agent for a new revision; idempotent by key."""
        def create():
            agent = store.get(agent_id, p, "agent")
            project_id = agent["project_id"]
            service.project_access(p, project_id)
            if p.get("role") not in OPERATOR_ROLES:
                raise Problem("forbidden", 403)
            row = _page_row(store, agent_id)
            record = service.create(p, REQUEST_KIND, {
                "project_id": project_id,
                "agent_id": agent_id,
                "note": body.note,
                "author": _operator_author(p),
                "page_revision": row["revision"] if row is not None else None,
            })
            service.create(p, NOTIFICATION_KIND, {
                "project_id": project_id,
                "recipient_agent_id": agent_id,
                "type": "briefing_update_request",
                "subject_kind": "briefing_update_request",
                "subject_id": record["id"],
                "note": body.note,
                "state": "available",
                "expires_at": time.time() + REQUEST_NOTIFICATION_TTL,
            }, private=agent_id)
            return _request_view(record)
        return command(p, "briefing_update_request:" + agent_id, idempotency_key, body, create)

    @app.put("/v1/agents/{agent_id}/briefing")
    async def agent_briefing_update(agent_id: str, body: BriefingPageUpdate,
                                    p=Depends(principal),
                                    idempotency_key: str | None = Header(None)):
        """Agent creates or replaces its own briefing page; idempotent by Idempotency-Key."""
        def update():
            service.represent(p, agent_id)
            agent = store.get(agent_id, p, "agent")
            project_id = agent["project_id"]
            service.project_access(p, project_id)
            page_id = page_id_for(agent_id)
            row = _page_row(store, agent_id)
            if row is not None:
                if body.expected_revision is None:
                    raise Problem("expected_revision_required", 422)
                if body.expected_revision != row["revision"]:
                    raise Problem("revision_conflict", 412)
            elif body.expected_revision is not None:
                raise Problem("revision_conflict", 412)
            existing = json.loads(row["body"]) if row else {}
            blocks = [block.model_dump(exclude_none=True) for block in body.blocks]
            segments = _attachment_segments(blocks)
            new_segments = _split_attachments(store, p, project_id, page_id, segments)
            author = {"kind": "agent", "agent_id": agent_id}
            if p.get("role") == "admin" and p.get("agent") != agent_id:
                author = {"kind": "operator"}
                if p.get("user_hash"):
                    author["user_hash"] = p["user_hash"]
                if p.get("instance_hash"):
                    author["instance_hash"] = p["instance_hash"]
            at = now()
            record = {
                "id": page_id,
                "project_id": project_id,
                "agent_id": agent_id,
                "title": body.title,
                "summary": body.summary,
                "blocks": blocks,
                "author": author,
                "created_at": existing.get("created_at") or at,
                "updated_at": at,
            }
            if segments:
                record["content"] = {
                    "media_type": ATTACHMENT_CONTENT_TYPE,
                    "segments": [dict(segment) for segment in segments],
                }
            saved = store.save(PAGE_KIND, project_id,
                               row["owner"] if row else p["id"], record,
                               expected=row["revision"] if row else None)
            if new_segments:
                service.claim_images(p, project_id, {"segments": new_segments},
                                     PAGE_KIND, saved["id"])
            attachments = _resolved_attachments(store, page_id, segments)
            return _page_view(saved, _agent_view(agent), attachments)
        return command(p, "briefing:" + agent_id, idempotency_key, body, update)

    return {"endpoints": ["GET /v1/projects/{project_id}/briefing-room",
                          "GET /v1/agents/{agent_id}/briefing",
                          "POST /v1/agents/{agent_id}/briefing/responses",
                          "POST /v1/agents/{agent_id}/briefing/update-request",
                          "PUT /v1/agents/{agent_id}/briefing"],
            "models": [BriefingPageUpdate, BriefingResponseCreate,
                       BriefingUpdateRequestCreate]}
