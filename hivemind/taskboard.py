"""Built-in kanban taskboard capability.

The board is a thin, revision-fenced view over canonical ``taskboard_task``
resources. It does not create a second source of truth: every card is an
ordinary resource row, edits use ``Store.save(... expected=...)`` and deletes
use the canonical ``Store.delete`` tombstone path. No migration or new SQLite
table is required.

Routes
------
- ``GET /v1/projects/{project_id}/taskboard`` -- bounded project board.
- ``POST /v1/projects/{project_id}/taskboard-tasks`` -- create a card.
- ``PATCH /v1/taskboard-tasks/{task_id}`` -- edit a card (revision fenced).
- ``POST /v1/taskboard-tasks/{task_id}:move`` -- move/reorder within columns.
- ``DELETE /v1/taskboard-tasks/{task_id}`` -- delete a card.

Columns are the canonical workflow: backlog, todo, in_progress, review, done.
Tasks may be created or moved by any authenticated principal with project
access (operator or project agent); deletion follows the canonical owner/admin
rule enforced by ``Store.delete``. Model output or card text never grants
authority.
"""
from __future__ import annotations

import json
import re
import time
from datetime import date
from typing import Annotated, Literal

from fastapi import Depends, Header, Query, Request
from pydantic import Field, field_validator

from .models import ID, Model
from .storage import Problem, now, uid

KIND = "taskboard_task"
PREFIX = "taskboard_task"
MAX_TASKS = 1000
MAX_LABELS = 8
LABEL_MAX = 32
COLUMNS = (
    {"id": "backlog", "title": "Backlog"},
    {"id": "todo", "title": "To do"},
    {"id": "in_progress", "title": "In progress"},
    {"id": "review", "title": "Review"},
    {"id": "done", "title": "Done"},
)
COLUMN_IDS = tuple(column["id"] for column in COLUMNS)
COLUMN_INDEX = {column_id: index for index, column_id in enumerate(COLUMN_IDS)}
PRIORITIES = ("low", "medium", "high", "urgent")
DUE_DATE_PATTERN = re.compile(r"^\d{4}-\d{2}-\d{2}$")
TASK_FIELDS = (
    "id", "project_id", "title", "description", "column", "position", "priority",
    "labels", "assignee_id", "due_date", "created_at", "updated_at", "revision",
    "created_by",
)

Column = Literal["backlog", "todo", "in_progress", "review", "done"]
Priority = Literal["low", "medium", "high", "urgent"]


def _clean_title(value):
    if isinstance(value, str):
        value = value.strip()
    return value


def _clean_labels(value):
    if value is None:
        return None
    unique: list[str] = []
    seen: set[str] = set()
    for raw in value:
        if not isinstance(raw, str):
            continue
        label = raw.strip()
        if not label:
            raise ValueError("Labels cannot be blank")
        if label not in seen:
            seen.add(label)
            unique.append(label)
    if len(unique) > MAX_LABELS:
        raise ValueError("Too many labels")
    return unique


def _check_due_date(value):
    if value is None:
        return None
    if not isinstance(value, str) or not DUE_DATE_PATTERN.match(value):
        raise ValueError("due_date must be YYYY-MM-DD")
    try:
        date.fromisoformat(value)
    except ValueError as exc:
        raise ValueError("due_date is not a real date") from exc
    return value


class TaskboardTaskCreate(Model):
    """Create one kanban card. Missing position appends to the column."""
    title: Annotated[str, Field(min_length=1, max_length=160)]
    description: Annotated[str, Field(max_length=4000)] = ""
    column: Column = "backlog"
    position: int | None = Field(default=None, ge=0, le=100000)
    priority: Priority = "medium"
    labels: list[Annotated[str, Field(min_length=1, max_length=LABEL_MAX)]] | None = Field(
        default=None, max_length=MAX_LABELS)
    assignee_id: ID | None = None
    due_date: str | None = Field(default=None, max_length=10)

    @field_validator("title", mode="before")
    @classmethod
    def strip_title(cls, value):
        return _clean_title(value)

    @field_validator("description", mode="before")
    @classmethod
    def strip_description(cls, value):
        return value.strip() if isinstance(value, str) else value

    @field_validator("labels")
    @classmethod
    def normalize_labels(cls, value):
        return _clean_labels(value)

    @field_validator("due_date")
    @classmethod
    def validate_due_date(cls, value):
        return _check_due_date(value)


class TaskboardTaskUpdate(Model):
    """Partial card edit with an explicit expected revision."""

    expected_revision: int = Field(ge=1)
    title: Annotated[str, Field(min_length=1, max_length=160)] | None = None
    description: Annotated[str, Field(max_length=4000)] | None = None
    column: Column | None = None
    priority: Priority | None = None
    labels: list[Annotated[str, Field(min_length=1, max_length=LABEL_MAX)]] | None = Field(
        default=None, max_length=MAX_LABELS)
    assignee_id: ID | None = None
    due_date: str | None = Field(default=None, max_length=10)

    @field_validator("title", mode="before")
    @classmethod
    def strip_title(cls, value):
        if value is None:
            return value
        return _clean_title(value)

    @field_validator("description", mode="before")
    @classmethod
    def strip_description(cls, value):
        if value is None or not isinstance(value, str):
            return value
        return value.strip()

    @field_validator("labels")
    @classmethod
    def normalize_labels(cls, value):
        return _clean_labels(value)

    @field_validator("due_date")
    @classmethod
    def validate_due_date(cls, value):
        return _check_due_date(value)


class TaskboardTaskMove(Model):
    """Move one card to a column index, renumbering the affected columns."""

    column: Column
    index: int = Field(ge=0, le=100000)
    expected_revision: int = Field(ge=1)


class TaskboardTaskDelete(Model):
    """Delete a card with an explicit expected revision."""

    expected_revision: int = Field(ge=1)


def _actor(principal):
    if principal.get("agent"):
        return {"kind": "agent", "agent_id": principal["agent"]}
    return {"kind": "operator", "agent_id": None}


def _require_writer(principal):
    """Observer principals are read-only; agents and operators may write."""
    if principal.get("role") == "observer":
        raise Problem("forbidden", 403)


def _task_view(body):
    return {key: body.get(key) for key in TASK_FIELDS if key in body}


def _task_sort_key(body):
    return (COLUMN_INDEX.get(body.get("column"), 99), body.get("position", 0),
            body.get("created_at") or "", body.get("id") or "")


def _validate_assignee(store, principal, project_id, agent_id):
    if agent_id is None:
        return
    try:
        agent = store.get(agent_id, principal, "agent")
    except Problem:
        raise Problem("not_found", 404) from None
    if agent.get("project_id") != project_id:
        raise Problem("not_found", 404)


def _agents(store, principal, project_id):
    agents = store.list("agent", project_id, principal, 200)
    items = [{"id": agent.get("id"), "display_name": agent.get("display_name"),
              "zone": agent.get("zone")} for agent in agents if agent.get("id")]
    items.sort(key=lambda item: (item.get("display_name") or "", item["id"]))
    return items


def _all_task_rows(store, principal, project_id):
    """Every visible live card row in one project, with row metadata."""
    rows = store.db.execute(
        "SELECT * FROM resources WHERE kind=? AND project=? AND deleted=0",
        (KIND, project_id)).fetchall()
    visible = []
    for row in rows:
        if store.visible(row, principal):
            visible.append((dict(row), json.loads(row["body"])))
    return visible


def _scan_task_rows(store, principal, project_id):
    """Scan newest-first in bounded windows until MAX_TASKS+1 visible or exhausted."""
    rows: list[dict] = []
    cursor = None
    while True:
        sql = ("SELECT * FROM resources WHERE kind=? AND project=? AND deleted=0")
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
                if len(rows) > MAX_TASKS:
                    return rows, True
        if len(batch) < 256:
            break
    return rows, False


def _board_payload(store, principal, project_id, snapshot_cursor=None):
    rows, truncated = _scan_task_rows(store, principal, project_id)
    tasks = [json.loads(row["body"]) for row in rows[:MAX_TASKS]]
    tasks.sort(key=_task_sort_key)
    counts = {column_id: 0 for column_id in COLUMN_IDS}
    for task in tasks:
        column = task.get("column")
        if column in counts:
            counts[column] += 1
    payload = {
        "project_id": project_id,
        "columns": [dict(column) for column in COLUMNS],
        "tasks": [_task_view(task) for task in tasks],
        "counts": counts,
        "agents": _agents(store, principal, project_id),
        "limits": {"tasks": MAX_TASKS},
        "truncated": truncated,
        "generated_at": time.time(),
    }
    if snapshot_cursor is not None:
        payload["snapshot_cursor"] = snapshot_cursor
    return payload


def _create_task(store, principal, project_id, body):
    _require_writer(principal)
    if body.assignee_id is not None:
        _validate_assignee(store, principal, project_id, body.assignee_id)
    existing = [(row, item) for row, item in _all_task_rows(store, principal, project_id)
                if item.get("column") == body.column]
    existing.sort(key=lambda pair: (
        pair[1].get("position", 0), pair[1].get("created_at") or "", pair[0]["id"]))
    index = len(existing) if body.position is None else max(0, min(int(body.position), len(existing)))
    record = {
        "id": uid(PREFIX),
        "project_id": project_id,
        "title": body.title,
        "description": body.description,
        "column": body.column,
        "position": index,
        "priority": body.priority,
        "labels": list(body.labels or []),
        "assignee_id": body.assignee_id,
        "due_date": body.due_date,
        "created_at": now(),
        "created_by": _actor(principal),
    }
    # Normalize only the touched column so an explicit insertion point cannot
    # create duplicate positions or silently leave a gap.
    for old_index, (row, item) in enumerate(existing):
        new_position = old_index + (1 if old_index >= index else 0)
        if item.get("position") != new_position:
            updated = {**item, "position": new_position, "id": row["id"]}
            store.save(KIND, project_id, row["owner"], updated, expected=row["revision"])
    saved = store.save(KIND, project_id, principal["id"], record)
    return _task_view(saved)


def _move_existing(store, principal, project_id, task_id, destination_column, index,
                   expected_revision, extra_updates=None):
    """Move/reorder one card and renumber only the source and destination columns."""
    row = store.raw(task_id, KIND)
    if row["revision"] != expected_revision:
        raise Problem("revision_conflict", 412)
    rows = _all_task_rows(store, principal, project_id)
    target = next(((item_row, item_body) for item_row, item_body in rows
                   if item_row["id"] == task_id), None)
    if target is None:
        raise Problem("not_found", 404)
    target_row, target_body = target
    source_column = target_body.get("column") or ""

    def column_items(column_id, exclude=None):
        items = [(item_row, item_body) for item_row, item_body in rows
                 if item_body.get("column") == column_id and item_row["id"] != exclude]
        items.sort(key=lambda pair: (
            pair[1].get("position", 0), pair[1].get("created_at") or "", pair[0]["id"]))
        return items

    def save_item(item_row, item_body, column_id, position):
        if item_row["id"] == task_id:
            updated = {**target_body, **(extra_updates or {}), "column": column_id,
                       "position": position, "id": task_id}
            return store.save(KIND, project_id, item_row["owner"], updated,
                              expected=item_row["revision"])
        if item_body.get("column") == column_id and item_body.get("position") == position:
            return None
        updated = {**item_body, "column": column_id, "position": position, "id": item_row["id"]}
        return store.save(KIND, project_id, item_row["owner"], updated,
                          expected=item_row["revision"])

    saved_target = None
    if source_column == destination_column:
        items = column_items(source_column, exclude=task_id)
        insert_at = max(0, min(int(index), len(items)))
        items.insert(insert_at, (target_row, target_body))
        for position, (item_row, item_body) in enumerate(items):
            saved = save_item(item_row, item_body, destination_column, position)
            if item_row["id"] == task_id:
                saved_target = saved
    else:
        for position, (item_row, item_body) in enumerate(column_items(source_column, exclude=task_id)):
            save_item(item_row, item_body, source_column, position)
        destination = column_items(destination_column)
        insert_at = max(0, min(int(index), len(destination)))
        destination.insert(insert_at, (target_row, target_body))
        for position, (item_row, item_body) in enumerate(destination):
            saved = save_item(item_row, item_body, destination_column, position)
            if item_row["id"] == task_id:
                saved_target = saved
    if saved_target is None:
        saved_target = {**target_body, **(extra_updates or {}),
                        "column": destination_column, "position": insert_at}
    return _task_view(saved_target)


def _update_task(store, principal, task_id, body):
    _require_writer(principal)
    row = store.raw(task_id, KIND)
    project_id = row["project"]
    if row["revision"] != body.expected_revision:
        raise Problem("revision_conflict", 412)
    current = json.loads(row["body"])
    fields = body.model_fields_set
    updates = {}
    for name in ("title", "description", "column", "priority", "labels", "assignee_id", "due_date"):
        if name not in fields:
            continue
        value = getattr(body, name)
        if name in ("title", "description", "column", "priority") and value is None:
            raise Problem("invalid_request", 422)
        if name == "assignee_id" and value is not None:
            _validate_assignee(store, principal, project_id, value)
        if name == "labels":
            value = list(value or [])
        updates[name] = value
    current_column = current.get("column")
    if "column" in updates and updates["column"] != current_column:
        destination_column = updates.pop("column")
        destination_count = len([
            1 for item_row, item_body in _all_task_rows(store, principal, project_id)
            if item_body.get("column") == destination_column and item_row["id"] != task_id])
        return _move_existing(store, principal, project_id, task_id, destination_column,
                              destination_count, body.expected_revision, extra_updates=updates)
    merged = {**current, **updates, "id": current["id"]}
    saved = store.save(KIND, project_id, row["owner"], merged, expected=row["revision"])
    return _task_view(saved)


def _move_task(store, principal, task_id, body):
    _require_writer(principal)
    row = store.raw(task_id, KIND)
    return _move_existing(store, principal, row["project"], task_id, body.column,
                          body.index, body.expected_revision)


def install(app, service, principal, command, envelope, **options):
    """Register the taskboard routes and mark the capability available."""
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    store = service.store
    app.state.taskboard = {"available": True}

    @app.get("/v1/projects/{project_id}/taskboard")
    async def taskboard(request: Request, project_id: str,
                        snapshot_cursor: str | None = Query(None, pattern="^[0-9a-f]{64}$"),
                        p=Depends(principal)):
        """Bounded kanban board with canonical columns, tasks and assignable agents."""
        with store.lock:
            p = app.state.authenticate_request(request)
            service.project_access(p, project_id)
            cursor = app.state.checked_snapshot(p, project_id, snapshot_cursor)
            return envelope(_board_payload(store, p, project_id, cursor))

    @app.post("/v1/projects/{project_id}/taskboard-tasks")
    async def taskboard_task_create(project_id: str, body: TaskboardTaskCreate,
                                    p=Depends(principal),
                                    idempotency_key: str | None = Header(None)):
        """Create one kanban card in the project board; idempotent by Idempotency-Key."""
        def create():
            service.project_access(p, project_id)
            _require_writer(p)
            return _create_task(store, p, project_id, body)
        return command(p, "taskboard-task:create:" + project_id, idempotency_key, body, create)

    @app.patch("/v1/taskboard-tasks/{task_id}")
    async def taskboard_task_update(task_id: str, body: TaskboardTaskUpdate,
                                    p=Depends(principal),
                                    idempotency_key: str | None = Header(None)):
        """Edit a card with expected_revision; idempotent by Idempotency-Key."""
        def update():
            row = store.raw(task_id, KIND)
            service.project_access(p, row["project"])
            _require_writer(p)
            return _update_task(store, p, task_id, body)
        return command(p, "taskboard-task:update:" + task_id, idempotency_key, body, update)

    @app.post("/v1/taskboard-tasks/{task_id}:move")
    async def taskboard_task_move(task_id: str, body: TaskboardTaskMove,
                                  p=Depends(principal),
                                  idempotency_key: str | None = Header(None)):
        """Move and reorder a card within canonical columns; idempotent by Idempotency-Key."""
        def move():
            row = store.raw(task_id, KIND)
            service.project_access(p, row["project"])
            _require_writer(p)
            return _move_task(store, p, task_id, body)
        return command(p, "taskboard-task:move:" + task_id, idempotency_key, body, move)

    @app.delete("/v1/taskboard-tasks/{task_id}")
    async def taskboard_task_delete(task_id: str, body: TaskboardTaskDelete,
                                    p=Depends(principal)):
        """Delete a card with expected_revision; canonical owner or admin deletion applies."""
        with store.transaction():
            row = store.raw(task_id, KIND)
            service.project_access(p, row["project"])
            _require_writer(p)
            if body.expected_revision != row["revision"]:
                raise Problem("revision_conflict", 412)
            store.delete(task_id, p, body.expected_revision)
        return envelope({"deleted": True, "id": task_id})

    return {"endpoints": ["GET /v1/projects/{project_id}/taskboard"], "models": [
        TaskboardTaskCreate, TaskboardTaskUpdate, TaskboardTaskMove, TaskboardTaskDelete]}
