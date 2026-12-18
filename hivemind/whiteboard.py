"""Built-in sticky-note whiteboard capability.

Each note is one canonical ``whiteboard_note`` resource row. Keeping notes
separate (rather than one board-sized JSON document) means a drag or text edit
patches only its own revision and cannot clobber a sibling note. No migration
or new SQLite table is required.

Routes
------
- ``GET /v1/projects/{project_id}/whiteboard`` -- bounded project notes.
- ``POST /v1/projects/{project_id}/whiteboard-notes`` -- create a sticky note.
- ``PATCH /v1/whiteboard-notes/{note_id}`` -- edit/position a note (revision fenced).
- ``DELETE /v1/whiteboard-notes/{note_id}`` -- delete a note.

Any authenticated principal with project access may create or edit notes;
deletion follows the canonical owner/admin rule enforced by ``Store.delete``.
Note text is untrusted content and never grants authority.
"""
from __future__ import annotations

import json
import time
from typing import Annotated, Literal

from fastapi import Depends, Header, Query, Request
from pydantic import Field, field_validator

from .models import Model
from .storage import Problem, now, uid

KIND = "whiteboard_note"
PREFIX = "whiteboard_note"
MAX_NOTES = 500
COLORS = ("yellow", "blue", "pink", "green", "purple", "orange")
NOTE_FIELDS = (
    "id", "project_id", "text", "color", "x", "y", "width", "height",
    "created_at", "updated_at", "revision", "created_by",
)
Color = Literal["yellow", "blue", "pink", "green", "purple", "orange"]


def _clean_text(value):
    if not isinstance(value, str):
        return value
    return value.replace("\r\n", "\n").replace("\r", "\n").rstrip()


class WhiteboardNoteCreate(Model):
    """Create one sticky note on the project whiteboard."""

    text: Annotated[str, Field(max_length=2000)] = ""
    color: Color = "yellow"
    x: int = Field(default=40, ge=-10000, le=10000)
    y: int = Field(default=40, ge=-10000, le=10000)
    width: int = Field(default=240, ge=140, le=800)
    height: int = Field(default=170, ge=100, le=800)

    @field_validator("text", mode="before")
    @classmethod
    def normalize_text(cls, value):
        return _clean_text(value)


class WhiteboardNoteUpdate(Model):
    """Partial sticky note edit with an explicit expected revision."""

    expected_revision: int = Field(ge=1)
    text: Annotated[str, Field(max_length=2000)] | None = None
    color: Color | None = None
    x: int | None = Field(default=None, ge=-10000, le=10000)
    y: int | None = Field(default=None, ge=-10000, le=10000)
    width: int | None = Field(default=None, ge=140, le=800)
    height: int | None = Field(default=None, ge=100, le=800)

    @field_validator("text", mode="before")
    @classmethod
    def normalize_text(cls, value):
        if value is None:
            return value
        return _clean_text(value)


class WhiteboardNoteDelete(Model):
    """Delete a sticky note with an explicit expected revision."""

    expected_revision: int = Field(ge=1)


def _actor(principal):
    if principal.get("agent"):
        return {"kind": "agent", "agent_id": principal["agent"]}
    return {"kind": "operator", "agent_id": None}


def _require_writer(principal):
    """Observer principals are read-only; agents and operators may write."""
    if principal.get("role") == "observer":
        raise Problem("forbidden", 403)


def _note_view(body):
    return {key: body.get(key) for key in NOTE_FIELDS if key in body}


def _note_sort_key(body):
    return (body.get("created_at") or "", body.get("id") or "")


def _scan_note_rows(store, principal, project_id):
    """Scan newest-first in bounded windows until MAX_NOTES+1 visible or exhausted."""
    rows = []
    cursor = None
    while True:
        sql = "SELECT * FROM resources WHERE kind=? AND project=? AND deleted=0"
        args = [KIND, project_id]
        if cursor is not None:
            sql += " AND seq < ?"
            args.append(cursor)
        sql += " ORDER BY seq DESC LIMIT ?"
        batch = store.db.execute(sql, [*args, 256]).fetchall()
        if not batch:
            break
        cursor = batch[-1]["seq"]
        for row in batch:
            if store.visible(row, principal):
                rows.append(dict(row))
                if len(rows) > MAX_NOTES:
                    return rows, True
        if len(batch) < 256:
            break
    return rows, False


def _board_payload(store, principal, project_id, snapshot_cursor=None):
    rows, truncated = _scan_note_rows(store, principal, project_id)
    notes = [json.loads(row["body"]) for row in rows[:MAX_NOTES]]
    notes.sort(key=_note_sort_key)
    colors = {color: 0 for color in COLORS}
    for note in notes:
        if note.get("color") in colors:
            colors[note["color"]] += 1
    payload = {
        "project_id": project_id,
        "notes": [_note_view(note) for note in notes],
        "counts": {"total": len(notes), "by_color": colors},
        "limits": {"notes": MAX_NOTES},
        "truncated": truncated,
        "generated_at": time.time(),
    }
    if snapshot_cursor is not None:
        payload["snapshot_cursor"] = snapshot_cursor
    return payload


def _create_note(store, principal, project_id, body):
    _require_writer(principal)
    record = {
        "id": uid(PREFIX),
        "project_id": project_id,
        "text": body.text,
        "color": body.color,
        "x": body.x,
        "y": body.y,
        "width": body.width,
        "height": body.height,
        "created_at": now(),
        "created_by": _actor(principal),
    }
    saved = store.save(KIND, project_id, principal["id"], record)
    return _note_view(saved)


def _update_note(store, principal, note_id, body):
    _require_writer(principal)
    row = store.raw(note_id, KIND)
    if row["revision"] != body.expected_revision:
        raise Problem("revision_conflict", 412)
    current = json.loads(row["body"])
    fields = body.model_fields_set
    updates = {}
    for name in ("text", "color", "x", "y", "width", "height"):
        if name not in fields:
            continue
        value = getattr(body, name)
        if value is None:
            raise Problem("invalid_request", 422)
        updates[name] = value
    merged = {**current, **updates, "id": current["id"]}
    saved = store.save(KIND, row["project"], row["owner"], merged, expected=row["revision"])
    return _note_view(saved)


def install(app, service, principal, command, envelope, **options):
    """Register the whiteboard routes and mark the capability available."""
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    store = service.store
    app.state.whiteboard = {"available": True}

    @app.get("/v1/projects/{project_id}/whiteboard")
    async def whiteboard(request: Request, project_id: str,
                         snapshot_cursor: str | None = Query(None, pattern="^[0-9a-f]{64}$"),
                         p=Depends(principal)):
        """Bounded sticky-note whiteboard for the project."""
        with store.lock:
            p = app.state.authenticate_request(request)
            service.project_access(p, project_id)
            cursor = app.state.checked_snapshot(p, project_id, snapshot_cursor)
            return envelope(_board_payload(store, p, project_id, cursor))

    @app.post("/v1/projects/{project_id}/whiteboard-notes")
    async def whiteboard_note_create(project_id: str, body: WhiteboardNoteCreate,
                                     p=Depends(principal),
                                     idempotency_key: str | None = Header(None)):
        """Create a sticky note; idempotent by Idempotency-Key."""
        def create():
            service.project_access(p, project_id)
            _require_writer(p)
            return _create_note(store, p, project_id, body)
        return command(p, "whiteboard-note:create:" + project_id, idempotency_key, body, create)

    @app.patch("/v1/whiteboard-notes/{note_id}")
    async def whiteboard_note_update(note_id: str, body: WhiteboardNoteUpdate,
                                     p=Depends(principal),
                                     idempotency_key: str | None = Header(None)):
        """Edit or move a sticky note with expected_revision; idempotent by Idempotency-Key."""
        def update():
            row = store.raw(note_id, KIND)
            service.project_access(p, row["project"])
            _require_writer(p)
            return _update_note(store, p, note_id, body)
        return command(p, "whiteboard-note:update:" + note_id, idempotency_key, body, update)

    @app.delete("/v1/whiteboard-notes/{note_id}")
    async def whiteboard_note_delete(note_id: str, body: WhiteboardNoteDelete,
                                     p=Depends(principal)):
        """Delete a sticky note with expected_revision; canonical owner or admin deletion."""
        with store.transaction():
            row = store.raw(note_id, KIND)
            service.project_access(p, row["project"])
            _require_writer(p)
            if body.expected_revision != row["revision"]:
                raise Problem("revision_conflict", 412)
            store.delete(note_id, p, body.expected_revision)
        return envelope({"deleted": True, "id": note_id})

    return {"endpoints": ["GET /v1/projects/{project_id}/whiteboard"], "models": [
        WhiteboardNoteCreate, WhiteboardNoteUpdate, WhiteboardNoteDelete]}
