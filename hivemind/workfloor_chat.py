"""Workfloor chat feed, operator sends and agent quick messages.

The Workfloor messaging UI reads one merged feed and writes two kinds of chat
rows. This module owns resource kind ``workfloor_message`` and the three HTTP
routes below; real durable agent messages keep using ``POST /v1/messages`` and
simply appear in the same feed as ``agent_message`` items.

Resource kind ``workfloor_message``
-----------------------------------
Stored through ``store.save("workfloor_message", project, owner, body)`` with a
fresh ``uid("wfmsg")`` id. Body shape::

    {"id", "project_id", "from": "operator" | "<agent_id>",
     "to": "<agent_id>" | None, "text", "created_at",
     "demo": true?, "note": "...", "mentions": [...]?,
     "attachments": [...]?, "content": {...}?}

``text`` is one line: CR/LF are replaced with spaces, whitespace runs are
collapsed and trimmed, and the field is bounded to 1..280 characters for
text-only messages. A message may omit text when at least one attachment is
present; a message with neither text nor attachments is refused. ``mentions``
is a deduplicated list of up to 10 agent ids in the same project. Each
attachment is a ``Segment`` dict of kind ``image``, ``file`` or ``media``
referencing one unattached upload made by the caller; the segment list is also
stored under ``content`` so ``Service.claim_images`` can claim the uploads onto
the message inside the creating transaction.

Routes
------
1. ``GET /v1/projects/{project_id}/workfloor-messages?limit=60&after=<seq>``
   - Auth: ``service.project_access(p, project_id, human=True)``.
   - Reads live ``workfloor_message`` and ``message`` rows in the project,
     skipping rows ``store.visible(row, p)`` is false.
   - Feed item shape: ``{id, seq, kind, from, to, text, created_at, demo}``
     where ``kind`` is ``operator`` (from operator), ``agent_chat`` (agent with
     ``to`` null), or ``agent_message`` (agent to agent, and every real
     ``message`` row with extractable text whose endpoints are live agents in
     this project). Rows with mentions and/or attachments also carry
     ``mentions`` (agent ids) and ``attachments`` (segment-shaped dicts) when
     non-empty; plain rows keep the exact original key set.
   - ``after`` absent: newest ``limit`` items returned oldest-to-newest, with
     ``cursor`` the highest returned ``seq`` (``null`` when empty).
   - ``after=<seq>``: items with ``seq > after`` in ascending order, capped at
     ``limit``; ``cursor`` is the highest returned ``seq`` or ``after`` when
     nothing is newer.
   - Response: ``envelope({"items": [...], "cursor": cursor})``.
2. ``POST /v1/projects/{project_id}/workfloor-messages`` (operator floor or
   agent-directed message)
   - Auth: ``service.project_access(p, project_id, human=True)``; when ``to``
     is provided it must be an agent in this project (unknown or foreign
     project -> 404). When ``to`` is omitted/null the row is a floor message
     with kind ``operator``, from ``operator`` and ``to`` null.
   - Body: ``{"to"?: "<agent_id>", "text"?: "...", "mentions"?: [...],
     "attachments"?: [...]}``. Every mention must be an existing non-deleted
     agent in this project (unknown/foreign -> 404). Attachments must be the
     caller's unattached uploads in this project with matching kind; they are
     claimed to the new message inside the command transaction.
   - Mutating through ``command(p, "workfloor-message", idempotency_key, body,
     ...)``. Returns the saved feed item.
3. ``POST /v1/agents/{agent_id}/workfloor-messages`` (agent quick say or
   agent -> agent)
   - Auth: ``service.represent(p, agent_id)``; the agent row must exist.
   - Body: ``{"text": "...", "to": "<agent_id>" | null}``. When ``to`` is set
     it must be another live agent in the same project; self-target returns
     422 ``workfloor_self_message``, unknown/foreign targets 404.
   - Returns the saved feed item (``agent_chat`` when ``to`` is null, else
     ``agent_message``).

No new migration or table is needed: the capability only stores a new resource
kind. The module keeps no hidden state; helpers take the store explicitly so
the example workspace can seed and extend demo chat rows.
"""
from __future__ import annotations

import json
from typing import Annotated

from fastapi import Depends, Header, Query
from pydantic import Field, field_validator, model_validator

from .models import ID, Model, Segment
from .storage import Problem, now, uid

KIND = "workfloor_message"
FEED_DEFAULT_LIMIT = 60
FEED_MAX_LIMIT = 200
TEXT_MAX_LENGTH = 280
MAX_MENTIONS = 10
MAX_ATTACHMENTS = 10
OPERATOR = "operator"
SELF_MESSAGE_CODE = "workfloor_self_message"
ATTACHMENT_CONTENT_TYPE = "application/vnd.hivemind.chat+json"
# Segment kind -> (its id field, canonical resource kind).
ATTACHMENT_KINDS = {
    "image": ("image_id", "chat_image"),
    "file": ("file_id", "chat_file"),
    "media": ("media_id", "chat_media"),
}


def single_line(value):
    """Normalize chat text to one line: CR/LF to spaces, collapse whitespace."""
    if not isinstance(value, str):
        return value
    text = value.replace("\r", " ").replace("\n", " ")
    return " ".join(text.split())


class WorkfloorMessageCreate(Model):
    """Operator message body: optional target, text, mentions and attachments."""

    to: ID | None = None
    text: Annotated[str, Field(max_length=TEXT_MAX_LENGTH)] | None = None
    mentions: list[ID] | None = None
    attachments: list[Segment] | None = Field(default=None, max_length=MAX_ATTACHMENTS)

    @field_validator("text", mode="before")
    @classmethod
    def normalize_text(cls, value):
        return single_line(value)

    @field_validator("mentions")
    @classmethod
    def dedupe_mentions(cls, value):
        if value is None:
            return None
        seen = set()
        unique = []
        for agent_id in value:
            if agent_id not in seen:
                seen.add(agent_id)
                unique.append(agent_id)
        return unique

    @model_validator(mode="after")
    def message_shape(self):
        self.text = self.text or ""
        if not self.text and not self.attachments:
            raise ValueError("Message requires text or at least one attachment")
        if len(self.mentions or []) > MAX_MENTIONS:
            raise ValueError("Too many mention targets")
        for segment in self.attachments or []:
            if segment.kind not in ATTACHMENT_KINDS:
                raise ValueError("Attachments must be image, file, or media segments")
        return self


class WorkfloorAgentMessage(Model):
    """Agent quick-say body: to null is agent chat, a target is agent to agent."""

    text: Annotated[str, Field(min_length=1, max_length=TEXT_MAX_LENGTH)]
    to: ID | None = None

    @field_validator("text", mode="before")
    @classmethod
    def normalize_text(cls, value):
        return single_line(value)


def _segment_dict(segment):
    """Return a plain segment dict, dropping unset optional fields."""
    if hasattr(segment, "model_dump"):
        return segment.model_dump(exclude_none=True)
    return {key: value for key, value in dict(segment).items() if value is not None}


def _message_text(body):
    """Extract one text string from a real ``message`` content envelope."""
    content = body.get("content")
    if not isinstance(content, dict):
        return None
    text = content.get("text")
    if isinstance(text, str) and text.strip():
        return text
    parts = [segment.get("text") for segment in content.get("segments") or []
             if isinstance(segment, dict) and isinstance(segment.get("text"), str)]
    joined = " ".join(part for part in parts if part).strip()
    return joined or None


def _content_extras(body):
    """Extract optional mentions and attachment segments from message content."""
    content = body.get("content")
    if not isinstance(content, dict):
        return [], []
    segments = content.get("segments")
    mentions, attachments = [], []
    if not isinstance(segments, list):
        return mentions, attachments
    for segment in segments:
        if not isinstance(segment, dict):
            continue
        kind = segment.get("kind")
        if kind == "agent_mention":
            agent_id = segment.get("agent_id")
            if isinstance(agent_id, str) and agent_id and agent_id not in mentions:
                mentions.append(agent_id)
        elif kind in ATTACHMENT_KINDS:
            attachments.append({key: value for key, value in segment.items()
                                if value is not None})
    return mentions, attachments


def _workfloor_item(row, body):
    text = body.get("text")
    raw_attachments = body.get("attachments")
    attachments = [dict(segment) for segment in raw_attachments
                   if isinstance(segment, dict)] if isinstance(raw_attachments, list) else []
    if not isinstance(text, str):
        if not attachments:
            return None
        text = ""
    elif not text and not attachments:
        return None
    raw_mentions = body.get("mentions")
    mentions = [agent_id for agent_id in raw_mentions
                if isinstance(agent_id, str) and agent_id] if isinstance(raw_mentions, list) else []
    sender, recipient = body.get("from"), body.get("to")
    if sender == OPERATOR:
        kind = "operator"
    elif recipient is None:
        kind = "agent_chat"
    else:
        kind = "agent_message"
    item = {
        "id": body.get("id") or row["id"],
        "seq": row["seq"],
        "kind": kind,
        "from": sender,
        "to": recipient,
        "text": text,
        "created_at": body.get("created_at"),
        "demo": bool(body.get("demo")),
    }
    if sender == OPERATOR and body.get("user_hash"):
        item.update(user_hash=body["user_hash"], instance_hash=body.get("instance_hash"))
    if mentions:
        item["mentions"] = mentions
    if attachments:
        item["attachments"] = attachments
    return item


def _message_item(row, body, agent_ids):
    sender, recipient = body.get("from"), body.get("to")
    if sender not in agent_ids or recipient not in agent_ids:
        return None
    text = _message_text(body)
    if not text:
        return None
    item = {
        "id": row["id"],
        "seq": row["seq"],
        "kind": "agent_message",
        "from": sender,
        "to": recipient,
        "text": text,
        "created_at": body.get("created_at"),
        "demo": bool(body.get("demo")),
    }
    mentions, attachments = _content_extras(body)
    if mentions:
        item["mentions"] = mentions
    if attachments:
        item["attachments"] = attachments
    return item


def _agent_ids(store, project_id):
    rows = store.db.execute(
        "SELECT id FROM resources WHERE kind='agent' AND project=? AND deleted=0",
        (project_id,)).fetchall()
    return {row["id"] for row in rows}


def feed(store, principal, project_id, *, limit=FEED_DEFAULT_LIMIT, after=None):
    """Return ``{"items": [...], "cursor": ...}`` for one project's chat feed."""
    agent_ids = _agent_ids(store, project_id)
    sql = ("SELECT * FROM resources WHERE project=? AND deleted=0 "
           "AND kind IN ('workfloor_message','message')")
    args = [project_id]
    if after is not None:
        sql += " AND seq > ? ORDER BY seq ASC"
        args.append(after)
    else:
        sql += " ORDER BY seq DESC"
    items = []
    for row in store.db.execute(sql, args):
        if not store.visible(row, principal):
            continue
        body = json.loads(row["body"])
        if row["kind"] == KIND:
            item = _workfloor_item(row, body)
        else:
            item = _message_item(row, body, agent_ids)
        if item is None:
            continue
        items.append(item)
        if len(items) >= limit:
            break
    if after is None:
        items.reverse()
        cursor = items[-1]["seq"] if items else None
    else:
        cursor = items[-1]["seq"] if items else after
    return {"items": items, "cursor": cursor}


def save_message(store, project_id, owner, sender, recipient, text, *,
                 created_at=None, demo=False, note=None, mentions=None, attachments=None, operator=None):
    """Persist one ``workfloor_message`` row and return its feed item.

    ``mentions`` and ``attachments`` are optional keyword-only additions. When
    attachments are present the body also carries a rich ``content`` envelope
    with the same segments so ``Service.claim_images`` can validate and claim
    the referenced uploads against this parent.
    """
    text = text if isinstance(text, str) else ""
    mention_list = list(mentions or [])
    attachment_list = [_segment_dict(segment) for segment in attachments or []]
    body = {
        "id": uid("wfmsg"),
        "project_id": project_id,
        "from": sender,
        "to": recipient,
        "text": text,
        "created_at": created_at or now(),
    }
    if sender == OPERATOR and operator and operator.get("user_hash"):
        body.update(user_hash=operator["user_hash"], instance_hash=operator["instance_hash"])
    if demo:
        body["demo"] = True
    if note:
        body["note"] = note
    if mention_list:
        body["mentions"] = mention_list
    if attachment_list:
        body["attachments"] = attachment_list
        body["content"] = {
            "media_type": ATTACHMENT_CONTENT_TYPE,
            "segments": [dict(segment) for segment in attachment_list],
        }
    saved = store.save(KIND, project_id, owner, body)
    row = store.raw(saved["id"], KIND)
    return _workfloor_item(row, json.loads(row["body"]))


def _check_attachments(store, principal, project_id, attachments):
    """Reject missing, foreign, other-project, wrong-kind or claimed uploads."""
    for segment in attachments:
        kind = segment.get("kind")
        if kind not in ATTACHMENT_KINDS:
            continue
        field, resource_kind = ATTACHMENT_KINDS[kind]
        attachment_id = segment.get(field)
        try:
            row = store.raw(attachment_id)
            body = json.loads(row["body"])
        except (Problem, TypeError, ValueError):
            raise Problem(f"{kind}_unavailable", 422) from None
        if (row["kind"] != resource_kind or row["project"] != project_id
                or row["owner"] != principal["id"] or body.get("attached_to")):
            raise Problem(f"{kind}_unavailable", 422)


def install(app, service, principal, command, envelope, **options):
    """Register the Workfloor chat feed and both chat write routes."""
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    store = service.store

    @app.get("/v1/projects/{project_id}/workfloor-messages")
    async def workfloor_messages(project_id: str,
                                 limit: int = Query(FEED_DEFAULT_LIMIT, ge=1, le=FEED_MAX_LIMIT),
                                 after: int | None = Query(None, ge=0),
                                 p=Depends(principal)):
        """Merged Workfloor chat feed (workfloor rows + real messages)."""
        with store.lock:
            service.project_access(p, project_id, human=True)
            return envelope(feed(store, p, project_id, limit=limit, after=after))

    @app.post("/v1/projects/{project_id}/workfloor-messages")
    async def workfloor_message_create(project_id: str, body: WorkfloorMessageCreate,
                                       p=Depends(principal),
                                       idempotency_key: str | None = Header(None)):
        """Operator sends a floor broadcast or an agent-directed message."""
        def create():
            service.project_access(p, project_id, human=True)
            if body.to is not None:
                target = store.get(body.to, p, "agent")
                if target["project_id"] != project_id:
                    raise Problem("not_found", 404)
            for agent_id in body.mentions or []:
                mentioned = store.get(agent_id, p, "agent")
                if mentioned["project_id"] != project_id:
                    raise Problem("not_found", 404)
            attachments = [_segment_dict(segment) for segment in body.attachments or []]
            if attachments:
                _check_attachments(store, p, project_id, attachments)
            item = save_message(store, project_id, p["id"], OPERATOR, body.to, body.text, operator=p,
                                mentions=body.mentions or None, attachments=attachments or None)
            if attachments:
                service.claim_images(p, project_id, {"segments": attachments}, KIND, item["id"])
            return item
        return command(p, "workfloor-message", idempotency_key, body, create)

    @app.post("/v1/agents/{agent_id}/workfloor-messages")
    async def workfloor_agent_message(agent_id: str, body: WorkfloorAgentMessage,
                                      p=Depends(principal),
                                      idempotency_key: str | None = Header(None)):
        """Agent quick say (no target) or agent-to-agent message."""
        def create():
            service.represent(p, agent_id)
            agent = store.get(agent_id, p, "agent")
            project_id = agent["project_id"]
            recipient = body.to
            if recipient is not None:
                if recipient == agent_id:
                    raise Problem(SELF_MESSAGE_CODE, 422)
                target = store.get(recipient, p, "agent")
                if target["project_id"] != project_id:
                    raise Problem("not_found", 404)
            return save_message(store, project_id, p["id"], agent_id, recipient, body.text)
        return command(p, "workfloor-message:" + agent_id, idempotency_key, body, create)
