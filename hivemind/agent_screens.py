"""Latest-wins screen frames for live agents (one bounded frame per agent).

A frame is ephemeral, agent-provided telemetry: it is never evidence, never a
canonical resource revision and never grants authority. One row per
(project, agent) keeps storage bounded no matter how often a runtime uploads.

Routes
------
- ``PUT /v1/projects/{project_id}/agents/{agent_id}/screen`` -- the represented
  agent (or an admin) replaces its latest frame for one of its own runs.
- ``GET /v1/projects/{project_id}/agents/{agent_id}/screen`` -- latest bytes,
  visible to whoever may read that agent.
- ``GET /v1/projects/{project_id}/screens`` -- bounded metadata index (no bytes).
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import time
from typing import ClassVar

from fastapi import Depends, Response
from pydantic import Field

from .chat_images import inspect_image
from .models import ID, Model
from .storage import Problem

MAX_SCREEN_BYTES = 4_000_000
MAX_SCREEN_AGENTS = 64


class AgentScreenPut(Model):
    BYTE_LIMIT_EXEMPT: ClassVar[frozenset[str]] = frozenset({"data_base64"})
    project_id: ID
    run_id: ID
    media_type: str = Field(pattern=r"^image/(png|jpeg)$")
    data_base64: str = Field(min_length=8, max_length=MAX_SCREEN_BYTES * 2)
    alt_text: str = Field(default="", max_length=512)


def install(app, service, principal, command, envelope, **options):
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    store = service.store
    app.state.agent_screens = {"available": True, "max_bytes": MAX_SCREEN_BYTES}

    def readable_agent(p, project_id, agent_id):
        service.project_access(p, project_id)
        agent = store.get(agent_id, p, "agent")
        if agent.get("project_id") != project_id:
            raise Problem("not_found", 404)
        return agent

    @app.put("/v1/projects/{project_id}/agents/{agent_id}/screen")
    async def agent_screen_put(project_id: str, agent_id: str, body: AgentScreenPut,
                               p=Depends(principal)):
        """Replace the latest-wins screen frame for one agent from one of its runs."""
        with store.lock:
            if body.project_id != project_id:
                raise Problem("not_found", 404)
            readable_agent(p, project_id, agent_id)
            service.represent(p, agent_id)
            run = service.run(p, body.run_id)
            if run.get("agent_id") != agent_id or run.get("project_id") != project_id:
                raise Problem("run_agent_mismatch", 422)
            try:
                raw = base64.b64decode(body.data_base64, validate=True)
            except (binascii.Error, ValueError):
                raise Problem("image_encoding_invalid", 422) from None
            if len(raw) > MAX_SCREEN_BYTES:
                raise Problem("image_too_large", 422)
            media_type, width, height, error = inspect_image(raw)
            if error:
                raise Problem(error, 422)
            if media_type != body.media_type:
                raise Problem("image_media_type_mismatch", 422)
            stamp = time.time()
            digest = hashlib.sha256(raw).hexdigest()
            with store.transaction():
                store.db.execute(
                    "INSERT INTO agent_screens(project,agent,run_id,media_type,width,height,"
                    "size_bytes,sha256,alt_text,updated_at,bytes) VALUES(?,?,?,?,?,?,?,?,?,?,?) "
                    "ON CONFLICT(project,agent) DO UPDATE SET run_id=excluded.run_id,"
                    " media_type=excluded.media_type, width=excluded.width, height=excluded.height,"
                    " size_bytes=excluded.size_bytes, sha256=excluded.sha256,"
                    " alt_text=excluded.alt_text, updated_at=excluded.updated_at, bytes=excluded.bytes",
                    (project_id, agent_id, body.run_id, media_type, width, height, len(raw),
                     digest, body.alt_text, stamp, raw))
            return envelope({"agent_id": agent_id, "run_id": body.run_id, "media_type": media_type,
                             "width": width, "height": height, "size_bytes": len(raw),
                             "alt_text": body.alt_text, "updated_at": stamp})

    @app.get("/v1/projects/{project_id}/agents/{agent_id}/screen")
    async def agent_screen_get(project_id: str, agent_id: str, p=Depends(principal)):
        """Return the latest screen frame bytes for one agent."""
        with store.lock:
            readable_agent(p, project_id, agent_id)
            row = store.db.execute(
                "SELECT media_type,sha256,bytes FROM agent_screens WHERE project=? AND agent=?",
                (project_id, agent_id)).fetchone()
        if row is None:
            raise Problem("screen_unavailable", 404)
        return Response(content=bytes(row["bytes"]), media_type=row["media_type"], headers={
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "Cache-Control": "private, no-store",
            "ETag": '"' + row["sha256"] + '"',
        })

    @app.get("/v1/projects/{project_id}/screens")
    async def agent_screens_index(project_id: str, p=Depends(principal)):
        """Return bounded metadata for the latest screen frame of each visible agent."""
        with store.lock:
            service.project_access(p, project_id)
            visible = {agent["id"] for agent in store.list("agent", project_id, p)[:MAX_SCREEN_AGENTS]}
            rows = store.db.execute(
                "SELECT agent,run_id,media_type,width,height,size_bytes,sha256,alt_text,updated_at"
                " FROM agent_screens WHERE project=? ORDER BY updated_at DESC LIMIT ?",
                (project_id, MAX_SCREEN_AGENTS)).fetchall()
        screens = [{"agent_id": row["agent"], "run_id": row["run_id"],
                    "media_type": row["media_type"], "width": row["width"],
                    "height": row["height"], "size_bytes": row["size_bytes"],
                    "sha256": row["sha256"], "alt_text": row["alt_text"],
                    "updated_at": row["updated_at"]}
                   for row in rows if row["agent"] in visible]
        return envelope({"project_id": project_id, "screens": screens, "limit": MAX_SCREEN_AGENTS})
