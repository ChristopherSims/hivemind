"""Built-in async standup capability.

Standups are short markdown briefs posted by project agents (or the operator)
for a user-defined time window. The schedule is one ``standup_settings``
resource per project and every brief is one canonical ``standup_update``
resource. Images reuse the existing ``chat_image`` upload/claim pipeline, so
there is no new byte table, no new upload route and no new migration.

Routes
------
- ``GET /v1/projects/{project_id}/standups`` -- settings, current period and
  bounded period-grouped updates for the project.
- ``PUT /v1/projects/{project_id}/standup-settings`` -- operator-only schedule
  update (enabled, interval_minutes, optional anchor_at).
- ``POST /v1/projects/{project_id}/standups`` -- operator brief.
- ``POST /v1/agents/{agent_id}/standups`` -- agent brief for itself.
- ``GET /v1/standup-updates/{update_id}/markdown`` -- raw markdown download.

Period boundaries are computed in UTC from ``anchor_at`` and
``interval_minutes``. Brief text and filenames are untrusted content and never
grant authority.
"""
from __future__ import annotations

import json
import math
import re
import time
from datetime import datetime, timezone
from typing import Annotated

from fastapi import Depends, Header, Query, Request
from fastapi.responses import Response
from pydantic import Field, field_validator, model_validator

from .models import Model, Segment, UTCDateTime
from .storage import Problem, now, uid

SETTINGS_KIND = "standup_settings"
UPDATE_KIND = "standup_update"
SETTINGS_PREFIX = "standup_settings_"
UPDATE_PREFIX = "standup"
DEFAULT_INTERVAL_MINUTES = 1440
MAX_INTERVAL_MINUTES = 10080
DEFAULT_ANCHOR = "1970-01-01T00:00:00Z"
MAX_MARKDOWN = 8000
MAX_ATTACHMENTS = 4
MAX_UPDATES = 200
DEFAULT_LIMIT = 50
MAX_LIMIT = 200
SCAN_LIMIT = 1000
ATTACHMENT_CONTENT_TYPE = "application/vnd.hivemind.chat+json"
MIN_ANCHOR_EPOCH = 0.0
MAX_ANCHOR_EPOCH = datetime(2100, 1, 1, tzinfo=timezone.utc).timestamp()

# Segment kind -> (its id field, canonical resource kind), matching chat.
ATTACHMENT_KINDS = {
    "image": ("image_id", "chat_image"),
}


def _now() -> float:
    """Patchable clock seam for deterministic period tests."""
    return time.time()


def _epoch_iso(epoch: float) -> str:
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat().replace("+00:00", "Z")


def _iso_epoch(value: str) -> float:
    if value.endswith("Z"):
        value = value[:-1] + "+00:00"
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    epoch = parsed.timestamp()
    if not math.isfinite(epoch):
        raise ValueError("anchor_at is not finite")
    return epoch


def _check_anchor(value):
    if value is None:
        return None
    try:
        epoch = _iso_epoch(value)
        if epoch < MIN_ANCHOR_EPOCH or epoch > MAX_ANCHOR_EPOCH - MAX_INTERVAL_MINUTES * 60:
            raise ValueError("anchor_at out of supported range")
        # Ensure the computed period end is representable.
        _epoch_iso(epoch + MAX_INTERVAL_MINUTES * 60)
    except (ValueError, OSError, OverflowError) as exc:
        raise ValueError("anchor_at must be a valid UTC timestamp between 1970 and 2100") from exc
    return value


def _require_operator(principal):
    """Only admin and human operators may configure or post operator standups."""
    if principal.get("role") not in ("admin", "human"):
        raise Problem("forbidden", 403)


def current_period(settings: dict, at_epoch: float | None = None) -> dict:
    """Return ``{start, end, next_period_at}`` for the period containing at_epoch."""
    at_epoch = _now() if at_epoch is None else float(at_epoch)
    interval = int(settings.get("interval_minutes") or DEFAULT_INTERVAL_MINUTES) * 60
    interval = max(60, interval)
    try:
        anchor = _iso_epoch(settings.get("anchor_at") or DEFAULT_ANCHOR)
        if at_epoch < anchor:
            start = anchor
        else:
            start = anchor + math.floor((at_epoch - anchor) / interval) * interval
        end = start + interval
        return {"start": _epoch_iso(start), "end": _epoch_iso(end), "next_period_at": _epoch_iso(end)}
    except (ValueError, OSError, OverflowError) as exc:
        raise Problem("invalid_request", 422) from exc


def default_settings(project_id: str) -> dict:
    """Stable settings used before an operator has saved a schedule."""
    return {
        "id": None,
        "project_id": project_id,
        "enabled": True,
        "interval_minutes": DEFAULT_INTERVAL_MINUTES,
        "anchor_at": DEFAULT_ANCHOR,
        "revision": None,
        "updated_at": None,
        "created_at": None,
    }


def _settings_view(settings: dict, project_id: str) -> dict:
    return {
        "id": settings.get("id"),
        "project_id": project_id,
        "enabled": bool(settings.get("enabled", True)),
        "interval_minutes": int(settings.get("interval_minutes") or DEFAULT_INTERVAL_MINUTES),
        "anchor_at": settings.get("anchor_at") or DEFAULT_ANCHOR,
        "revision": settings.get("revision"),
        "updated_at": settings.get("updated_at"),
        "stored": bool(settings.get("id")),
    }


def _period_for_time(settings: dict, at_epoch: float) -> tuple[str, str]:
    period = current_period(settings, at_epoch)
    return period["start"], period["end"]


class StandupSettingsUpdate(Model):
    """Operator schedule update. Omitted fields keep their stored value."""

    expected_revision: int | None = Field(default=None, ge=1)
    enabled: bool | None = None
    interval_minutes: int | None = Field(default=None, ge=1, le=MAX_INTERVAL_MINUTES)
    anchor_at: UTCDateTime | None = None

    @field_validator("anchor_at")
    @classmethod
    def validate_anchor(cls, value):
        return _check_anchor(value)


class StandupUpdateCreate(Model):
    """One short markdown brief with optional claimed image attachments."""

    markdown: Annotated[str, Field(min_length=1, max_length=MAX_MARKDOWN)]
    attachments: list[Segment] | None = Field(default=None, max_length=MAX_ATTACHMENTS)

    @field_validator("markdown", mode="before")
    @classmethod
    def normalize_markdown(cls, value):
        if not isinstance(value, str):
            return value
        return value.replace("\r\n", "\n").replace("\r", "\n").strip()

    @model_validator(mode="after")
    def only_images(self):
        for segment in self.attachments or []:
            if segment.kind != "image":
                raise ValueError("Standup attachments must be image segments")
        return self


def _raw_settings(store, principal, project_id):
    rows = store.db.execute(
        "SELECT * FROM resources WHERE kind=? AND project=? AND deleted=0 ORDER BY seq DESC LIMIT 1",
        (SETTINGS_KIND, project_id)).fetchall()
    for row in rows:
        if store.visible(row, principal):
            return dict(row), json.loads(row["body"])
    return None, None


def _agents(store, principal, project_id):
    agents = store.list("agent", project_id, principal, 200)
    items = [{"id": agent.get("id"), "display_name": agent.get("display_name"),
              "zone": agent.get("zone")} for agent in agents if agent.get("id")]
    items.sort(key=lambda item: (item.get("display_name") or "", item["id"]))
    return items


def _agent_lookup(store, principal, project_id):
    lookup = {}
    for agent in _agents(store, principal, project_id):
        lookup[agent["id"]] = agent
    return lookup


def _word_count(markdown: str) -> int:
    return len([word for word in markdown.split() if word.strip()])


def _update_view(body, agents=None):
    agent_id = body.get("agent_id")
    agent = (agents or {}).get(agent_id) if agent_id else None
    view = {
        "id": body.get("id"),
        "project_id": body.get("project_id"),
        "agent_id": agent_id,
        "agent_name": (agent or {}).get("display_name") if agent else (
            "Operator" if not agent_id else agent_id),
        "agent_zone": (agent or {}).get("zone") if agent else None,
        "author": body.get("author") or ({"kind": "operator"} if not agent_id else {"kind": "agent"}),
        "period_start": body.get("period_start"),
        "period_end": body.get("period_end"),
        "markdown": body.get("markdown") or "",
        "attachments": body.get("attachments") or [],
        "word_count": _word_count(body.get("markdown") or ""),
        "created_at": body.get("created_at"),
        "updated_at": body.get("updated_at"),
        "revision": body.get("revision"),
        "markdown_url": f"/v1/standup-updates/{body.get('id')}/markdown",
    }
    if body.get("demo"):
        view["demo"] = True
    return view


def _check_attachments(store, principal, project_id, attachments):
    for segment in attachments:
        kind = segment.get("kind")
        if kind not in ATTACHMENT_KINDS:
            raise Problem("invalid_request", 422)
        field, resource_kind = ATTACHMENT_KINDS[kind]
        attachment_id = segment.get(field)
        try:
            row = store.raw(attachment_id)
            body = json.loads(row["body"])
        except (Problem, TypeError, ValueError):
            raise Problem("image_unavailable", 422) from None
        if (row["kind"] != resource_kind or row["project"] != project_id
                or row["owner"] != principal["id"] or body.get("attached_to")):
            raise Problem("image_unavailable", 422)


def _save_update(store, service, principal, project_id, agent_id, body, author):
    _, settings = _raw_settings(store, principal, project_id)
    active = settings or default_settings(project_id)
    if settings is not None and not bool(settings.get("enabled", True)):
        raise Problem("standup_disabled", 409)
    at_epoch = _now()
    period_start, period_end = _period_for_time(active, at_epoch)
    attachments = [segment.model_dump(exclude_none=True) for segment in body.attachments or []]
    if attachments:
        _check_attachments(store, principal, project_id, attachments)
    record = {
        "id": uid(UPDATE_PREFIX),
        "project_id": project_id,
        "agent_id": agent_id,
        "author": author,
        "period_start": period_start,
        "period_end": period_end,
        "markdown": body.markdown,
        "attachments": attachments,
        "created_at": now(),
    }
    if attachments:
        record["content"] = {
            "media_type": ATTACHMENT_CONTENT_TYPE,
            "segments": [dict(segment) for segment in attachments],
        }
    saved = store.save(UPDATE_KIND, project_id, principal["id"], record)
    if attachments:
        service.claim_images(principal, project_id, {"segments": attachments}, UPDATE_KIND, saved["id"])
    agents = _agent_lookup(store, principal, project_id)
    return _update_view(saved, agents)


def _render_markdown_file(body):
    lines = [body.get("markdown") or ""]
    for segment in body.get("attachments") or []:
        image_id = segment.get("image_id")
        if not image_id:
            continue
        alt = re.sub(r"[\[\]()\r\n\t]", " ", str(segment.get("alt") or "Standup attachment"))
        alt = " ".join(alt.split())[:200] or "Standup attachment"
        lines.append(f"![{alt}](/v1/chat-images/{image_id})")
    return "\n\n".join(line for line in lines if line.strip()) + "\n"


def _standups_payload(store, principal, project_id, *, limit, agent_id=None,
                      period_start=None, snapshot_cursor=None):
    _, raw_settings = _raw_settings(store, principal, project_id)
    active = raw_settings or default_settings(project_id)
    at_epoch = _now()
    period = current_period(active, at_epoch)
    agents_list = _agents(store, principal, project_id)
    agents = {agent["id"]: agent for agent in agents_list}
    rows = store.db.execute(
        "SELECT * FROM resources WHERE kind=? AND project=? AND deleted=0 "
        "ORDER BY seq DESC LIMIT ?",
        (UPDATE_KIND, project_id, SCAN_LIMIT + 1)).fetchall()
    scan_truncated = len(rows) > SCAN_LIMIT
    rows = rows[:SCAN_LIMIT]
    updates = []
    for row in rows:
        if not store.visible(row, principal):
            continue
        body = json.loads(row["body"])
        if agent_id is not None and body.get("agent_id") != agent_id:
            continue
        if period_start is not None and body.get("period_start") != period_start:
            continue
        updates.append(body)
    truncated = bool(scan_truncated or len(updates) > limit)
    updates = updates[:limit]
    grouped = {}
    for body in updates:
        start = body.get("period_start") or ""
        end = body.get("period_end") or ""
        bucket = grouped.setdefault(start, {
            "period_start": start, "period_end": end, "updates": []})
        bucket["updates"].append(_update_view(body, agents))
    periods = sorted(grouped.values(), key=lambda item: item["period_start"], reverse=True)
    payload = {
        "project_id": project_id,
        "settings": _settings_view(active, project_id),
        "current_period": period,
        "periods": periods,
        "agents": agents_list,
        "limits": {"updates": limit, "scan": SCAN_LIMIT, "attachments": MAX_ATTACHMENTS},
        "truncated": truncated,
        "generated_at": at_epoch,
    }
    if snapshot_cursor is not None:
        payload["snapshot_cursor"] = snapshot_cursor
    return payload


def install(app, service, principal, command, envelope, **options):
    """Register the standup routes and mark the capability available."""
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    store = service.store
    app.state.standup = {"available": True}

    @app.get("/v1/projects/{project_id}/standups")
    async def standups(request: Request, project_id: str,
                       limit: int = Query(DEFAULT_LIMIT, ge=1, le=MAX_LIMIT),
                       agent_id: str | None = Query(None, max_length=128),
                       period_start: str | None = Query(None, max_length=40),
                       snapshot_cursor: str | None = Query(None, pattern="^[0-9a-f]{64}$"),
                       p=Depends(principal)):
        """Read standup schedule, current period and period-grouped briefs."""
        with store.lock:
            p = app.state.authenticate_request(request)
            service.project_access(p, project_id)
            cursor = app.state.checked_snapshot(p, project_id, snapshot_cursor)
            return envelope(_standups_payload(
                store, p, project_id, limit=limit, agent_id=agent_id,
                period_start=period_start, snapshot_cursor=cursor))

    @app.put("/v1/projects/{project_id}/standup-settings")
    async def standup_settings_update(project_id: str, body: StandupSettingsUpdate,
                                      p=Depends(principal),
                                      idempotency_key: str | None = Header(None)):
        """Operator updates standup cadence; idempotent by Idempotency-Key."""
        def update():
            service.project_access(p, project_id)
            _require_operator(p)
            row, current = _raw_settings(store, p, project_id)
            if body.expected_revision is not None:
                current_revision = row["revision"] if row else None
                if current_revision != body.expected_revision:
                    raise Problem("revision_conflict", 412)
            base = dict(current) if current else default_settings(project_id)
            base["id"] = base.get("id") or (SETTINGS_PREFIX + project_id)
            base["project_id"] = project_id
            base["created_at"] = base.get("created_at") or now()
            fields = body.model_fields_set
            if "enabled" in fields:
                if body.enabled is None:
                    raise Problem("invalid_request", 422)
                base["enabled"] = body.enabled
            if "interval_minutes" in fields:
                if body.interval_minutes is None:
                    raise Problem("invalid_request", 422)
                base["interval_minutes"] = body.interval_minutes
            if "anchor_at" in fields:
                if body.anchor_at is None:
                    raise Problem("invalid_request", 422)
                _check_anchor(body.anchor_at)
                base["anchor_at"] = body.anchor_at
            base = {key: value for key, value in base.items()
                    if key in ("id", "project_id", "enabled", "interval_minutes",
                               "anchor_at", "created_at")}
            saved = store.save(SETTINGS_KIND, project_id,
                                row["owner"] if row else p["id"], base,
                                expected=row["revision"] if row else None)
            period = current_period(saved, _now())
            return {
                "id": saved["id"],
                "project_id": project_id,
                "settings": _settings_view(saved, project_id),
                "current_period": period,
                "next_period_at": period["next_period_at"],
            }
        return command(p, "standup-settings:" + project_id, idempotency_key, body, update)

    @app.post("/v1/projects/{project_id}/standups")
    async def standup_create_operator(project_id: str, body: StandupUpdateCreate,
                                      p=Depends(principal),
                                      idempotency_key: str | None = Header(None)):
        """Operator posts a markdown standup brief; idempotent by Idempotency-Key."""
        def create():
            service.project_access(p, project_id)
            _require_operator(p)
            author = {"kind": "operator"}
            if p.get("user_hash"):
                author["user_hash"] = p["user_hash"]
            if p.get("instance_hash"):
                author["instance_hash"] = p["instance_hash"]
            return _save_update(store, service, p, project_id, None, body, author)
        return command(p, "standup:" + project_id, idempotency_key, body, create)

    @app.post("/v1/agents/{agent_id}/standups")
    async def standup_create_agent(agent_id: str, body: StandupUpdateCreate,
                                   p=Depends(principal),
                                   idempotency_key: str | None = Header(None)):
        """Agent posts its own markdown standup brief; idempotent by Idempotency-Key."""
        def create():
            service.represent(p, agent_id)
            agent = store.get(agent_id, p, "agent")
            project_id = agent["project_id"]
            service.project_access(p, project_id)
            return _save_update(store, service, p, project_id, agent_id, body,
                                {"kind": "agent", "agent_id": agent_id})
        return command(p, "standup:" + agent_id, idempotency_key, body, create)

    @app.get("/v1/standup-updates/{update_id}/markdown")
    async def standup_markdown(request: Request, update_id: str, p=Depends(principal)):
        """Download one standup brief as text/markdown with attachment image links."""
        with store.lock:
            p = app.state.authenticate_request(request)
            body = store.get(update_id, p, UPDATE_KIND)
            service.project_access(p, body["project_id"])
            content = _render_markdown_file(body)
        filename = f"{update_id}.md"
        return Response(content=content, media_type="text/markdown; charset=utf-8", headers={
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "Cache-Control": "private, no-store",
            "Content-Disposition": f'attachment; filename="{filename}"',
        })

    return {"endpoints": ["GET /v1/projects/{project_id}/standups"], "models": [
        StandupSettingsUpdate, StandupUpdateCreate]}
