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
     "demo": true?, "note": "..."?}

``text`` is one line: CR/LF are replaced with spaces, whitespace runs are
collapsed and trimmed, and the field is bounded to 1..280 characters.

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
     this project).
   - ``after`` absent: newest ``limit`` items returned oldest-to-newest, with
     ``cursor`` the highest returned ``seq`` (``null`` when empty).
   - ``after=<seq>``: items with ``seq > after`` in ascending order, capped at
     ``limit``; ``cursor`` is the highest returned ``seq`` or ``after`` when
     nothing is newer.
   - Response: ``envelope({"items": [...], "cursor": cursor})``.
2. ``POST /v1/projects/{project_id}/workfloor-messages`` (operator -> agent)
   - Auth: ``service.project_access(p, project_id, human=True)``; ``to`` must
     be an agent in this project (unknown or foreign project -> 404).
   - Body: ``{"to": "<agent_id>", "text": "..."}``. Mutating through
     ``command(p, "workfloor-message", idempotency_key, body, ...)``.
   - Returns the saved feed item (``kind: "operator"``).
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
from pydantic import Field, field_validator

from .models import ID, Model
from .storage import Problem, now, uid

KIND = "workfloor_message"
FEED_DEFAULT_LIMIT = 60
FEED_MAX_LIMIT = 200
TEXT_MAX_LENGTH = 280
OPERATOR = "operator"
SELF_MESSAGE_CODE = "workfloor_self_message"


def single_line(value):
    """Normalize chat text to one line: CR/LF to spaces, collapse whitespace."""
    if not isinstance(value, str):
        return value
    text = value.replace("\r", " ").replace("\n", " ")
    return " ".join(text.split())


class WorkfloorMessageCreate(Model):
    """Operator chat message body: one agent target and 1..280 chars of text."""

    to: ID
    text: Annotated[str, Field(min_length=1, max_length=TEXT_MAX_LENGTH)]

    @field_validator("text", mode="before")
    @classmethod
    def normalize_text(cls, value):
        return single_line(value)


class WorkfloorAgentMessage(Model):
    """Agent quick-say body: to null is agent chat, a target is agent to agent."""

    text: Annotated[str, Field(min_length=1, max_length=TEXT_MAX_LENGTH)]
    to: ID | None = None

    @field_validator("text", mode="before")
    @classmethod
    def normalize_text(cls, value):
        return single_line(value)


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


def _workfloor_item(row, body):
    text = body.get("text")
    if not isinstance(text, str) or not text:
        return None
    sender, recipient = body.get("from"), body.get("to")
    if sender == OPERATOR:
        kind = "operator"
    elif recipient is None:
        kind = "agent_chat"
    else:
        kind = "agent_message"
    return {
        "id": body.get("id") or row["id"],
        "seq": row["seq"],
        "kind": kind,
        "from": sender,
        "to": recipient,
        "text": text,
        "created_at": body.get("created_at"),
        "demo": bool(body.get("demo")),
    }


def _message_item(row, body, agent_ids):
    sender, recipient = body.get("from"), body.get("to")
    if sender not in agent_ids or recipient not in agent_ids:
        return None
    text = _message_text(body)
    if not text:
        return None
    return {
        "id": row["id"],
        "seq": row["seq"],
        "kind": "agent_message",
        "from": sender,
        "to": recipient,
        "text": text,
        "created_at": body.get("created_at"),
        "demo": bool(body.get("demo")),
    }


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
                 created_at=None, demo=False, note=None):
    """Persist one ``workfloor_message`` row and return its feed item."""
    body = {
        "id": uid("wfmsg"),
        "project_id": project_id,
        "from": sender,
        "to": recipient,
        "text": text,
        "created_at": created_at or now(),
    }
    if demo:
        body["demo"] = True
    if note:
        body["note"] = note
    saved = store.save(KIND, project_id, owner, body)
    row = store.raw(saved["id"], KIND)
    saved_body = json.loads(row["body"])
    return {
        "id": saved_body["id"],
        "seq": row["seq"],
        "kind": "operator" if sender == OPERATOR else (
            "agent_chat" if recipient is None else "agent_message"),
        "from": sender,
        "to": recipient,
        "text": saved_body["text"],
        "created_at": saved_body["created_at"],
        "demo": bool(saved_body.get("demo")),
    }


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
        """Operator sends one message to an agent in this project."""
        def create():
            service.project_access(p, project_id, human=True)
            target = store.get(body.to, p, "agent")
            if target["project_id"] != project_id:
                raise Problem("not_found", 404)
            return save_message(store, project_id, p["id"], OPERATOR, body.to, body.text)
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
