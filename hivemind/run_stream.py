"""Governed, content-bearing SSE run event stream aligned with AG-UI event shapes.

Exposes ``GET /v1/projects/{project_id}/runs/{run_id}:stream`` using
``sse-starlette`` for clean framing and disconnect handling. Every heartbeat
re-authenticates the caller and re-checks both project and run visibility; a
revoked reader receives a terminal ``event: revoked`` frame before closure.

Emitted frames are strictly derived from canonical run state (tool lifecycle,
checkpoints, run status, produced artifacts, and issued controls). Hidden
reasoning is never captured or streamed, and every artifact is permission-checked
before emission.
"""
from __future__ import annotations

import asyncio
import json
from typing import Any

from fastapi import Depends, Request
from sse_starlette.sse import EventSourceResponse

from . import live_state
from .storage import Problem, canonical


def _tool_signature(tool: dict[str, Any]) -> str:
    return canonical({
        "id": tool.get("tool_call_id") or tool.get("id"),
        "name": tool.get("name"),
        "status": tool.get("status"),
        "progress": tool.get("progress"),
        "history_len": len(tool.get("history") or ()),
    })


def _tool_event_type(status: str | None) -> str:
    if status in ("completed", "succeeded", "failed", "error", "cancelled"):
        return "tool.completed"
    if status in ("progressed", "running", "in_progress"):
        return "tool.progressed"
    return "tool.started"


CAPTURE_STATES = ("healthy", "gaps", "unknown")
MISSING_SOURCE_LIMIT = 8
SOURCE_ID_MAX = 200


def _capture_view(run: dict[str, Any]) -> dict[str, Any]:
    """Measured capture state for one run, bounded and content-free.

    ``capture_health`` is written by the agent's own heartbeat and by canonical
    gap detection; it is never inferred here. A run that never reported reads
    ``unknown`` -- "not measured", which is distinct from "healthy". The gap
    list names source ids and sequence ranges only: those are structural ids,
    never source content, and the list is capped so a pathological gap pattern
    cannot inflate every frame.
    """
    raw = run.get("capture_health")
    health: dict[str, Any] = raw if isinstance(raw, dict) else {}
    state = health.get("state") if health.get("state") in CAPTURE_STATES else "unknown"
    missing = health.get("missing_source_sequences")
    gaps: list[dict[str, Any]] = []
    if isinstance(missing, list):
        for entry in missing[:MISSING_SOURCE_LIMIT]:
            if not isinstance(entry, dict):
                continue
            source, start, end = entry.get("source_id"), entry.get("from"), entry.get("to")
            if not isinstance(source, str) or not source:
                continue
            if not isinstance(start, int) or not isinstance(end, int):
                continue
            gaps.append({"source_id": source[:SOURCE_ID_MAX], "from": start, "to": end})
    quarantined = health.get("quarantined_event_count")
    return {
        "state": state,
        "basis": "run_capture_health",
        "missing_source_sequences": gaps,
        "missing_sequences_truncated": isinstance(missing, list) and len(missing) > MISSING_SOURCE_LIMIT,
        "quarantined_event_count": quarantined if isinstance(quarantined, int) and quarantined >= 0 else None,
    }



def _snapshot_run_state(store, service, request, project_id: str, run_id: str, expected_principal: dict):
    """Re-authenticate, re-authorize, and snapshot the run's visible trajectory state."""
    with store.lock:
        fresh = request.app.state.authenticate_request(request)
        service.project_access(fresh, project_id)
        if any(fresh[k] != expected_principal[k] for k in
               ("id", "role", "project", "agent", "coordinator", "capture_authority")):
            raise Problem("permissions_changed", 403)
        run = service.run(fresh, run_id)
        if run["project_id"] != project_id:
            raise Problem("not_found", 404)
        # Collect authorized artifacts linked via PRODUCED relation
        rel_rows = store.db.execute(
            "SELECT target FROM relations WHERE project=? AND source=? AND kind='PRODUCED'",
            (project_id, run_id),
        ).fetchall()
        artifacts = {}
        for row in rel_rows:
            try:
                art = store.get(row["target"], fresh, "artifact")
                artifacts[art["id"]] = {
                    "id": art["id"],
                    "revision": art.get("revision"),
                    "kind": art.get("kind"),
                    "title": art.get("title"),
                    "media_type": (art.get("content") or {}).get("media_type"),
                }
            except Problem:
                continue
        tools = {}
        for tool in run.get("tools") or ():
            tid = tool.get("tool_call_id") or tool.get("id") or canonical(tool)
            tools[tid] = tool
        return {
            "run_id": run_id,
            "project_id": project_id,
            "revision": run.get("revision"),
            "status": run.get("status"),
            "task_id": run.get("task_id"),
            "summary": run.get("summary"),
            "tools": tools,
            "artifacts": artifacts,
            "capture_health": _capture_view(run),
            "seq": store.project(project_id)["seq"],
        }


def diff_run_states(prev: dict | None, curr: dict) -> list[dict]:
    """Produce ordered AG-UI-aligned SSE event dicts from two run state snapshots."""
    events: list[dict] = []
    if prev is None:
        events.append({
            "event": "run.snapshot",
            "id": str(curr["seq"]),
            "data": json.dumps({
                "type": "RUN_SNAPSHOT",
                "run_id": curr["run_id"],
                "project_id": curr["project_id"],
                "status": curr["status"],
                "task_id": curr["task_id"],
                "revision": curr["revision"],
                "tools": list(curr["tools"].values()),
                "artifacts": list(curr["artifacts"].values()),
                "capture_health": curr.get("capture_health"),
            }, sort_keys=True),
        })
        return events

    if curr.get("capture_health") != prev.get("capture_health"):
        # A separate, named event: capture is a measurement, so it must never be
        # folded into a status change or read as progress.
        events.append({
            "event": "capture.changed",
            "id": str(curr["seq"]),
            "data": json.dumps({
                "type": "CAPTURE_CHANGED",
                "run_id": curr["run_id"],
                "capture_health": curr["capture_health"],
            }, sort_keys=True),
        })

    if curr["status"] != prev["status"] or curr["task_id"] != prev["task_id"]:
        events.append({
            "event": "run.status",
            "id": str(curr["seq"]),
            "data": json.dumps({
                "type": "RUN_STATUS",
                "run_id": curr["run_id"],
                "status": curr["status"],
                "task_id": curr["task_id"],
                "revision": curr["revision"],
            }, sort_keys=True),
        })

    for tid, tool in curr["tools"].items():
        old = prev["tools"].get(tid)
        if old is None or _tool_signature(old) != _tool_signature(tool):
            ev_name = _tool_event_type(tool.get("status"))
            events.append({
                "event": ev_name,
                "id": str(curr["seq"]),
                "data": json.dumps({
                    "type": ev_name.upper().replace(".", "_"),
                    "run_id": curr["run_id"],
                    "tool_call_id": tid,
                    "tool": tool,
                }, sort_keys=True),
            })

    for aid, art in curr["artifacts"].items():
        old = prev["artifacts"].get(aid)
        if old is None or old.get("revision") != art.get("revision"):
            events.append({
                "event": "artifact.created",
                "id": str(curr["seq"]),
                "data": json.dumps({
                    "type": "ARTIFACT_CREATED",
                    "run_id": curr["run_id"],
                    "artifact": art,
                }, sort_keys=True),
            })

    return events


def install(app, service, principal, heartbeat_seconds: float = 1.0):
    """Register the governed run-event SSE endpoint on ``app``."""
    store = service.store

    @app.get("/v1/projects/{project_id}/runs/{run_id}:stream", include_in_schema=True)
    async def run_events_stream(request: Request, project_id: str, run_id: str, p=Depends(principal)):
        with store.lock:
            service.project_access(p, project_id)
            run = service.run(p, run_id)
            if run["project_id"] != project_id:
                raise Problem("not_found", 404)

        loop = asyncio.get_running_loop()
        wake = asyncio.Event()

        def on_commit(changes: dict[str, int]):
            if project_id in changes:
                loop.call_soon_threadsafe(wake.set)

        unsubscribe = store.subscribe_commits(on_commit)

        async def generator():
            prev = None
            try:
                while not await request.is_disconnected():
                    wake.clear()
                    try:
                        curr = _snapshot_run_state(store, service, request, project_id, run_id, p)
                    except Exception as failure:  # noqa: BLE001
                        terminal = live_state.classify_failure(failure)
                        if terminal is None:
                            raise
                        yield {
                            "event": terminal["event"],
                            "data": json.dumps({
                                "resync_required": True,
                                "reason": terminal["reason"],
                                "status": terminal["status"],
                                "code": terminal["code"],
                            }, sort_keys=True),
                        }
                        return
                    frames = diff_run_states(prev, curr)
                    prev = curr
                    if frames:
                        for frame in frames:
                            yield frame
                    else:
                        yield {"comment": "keepalive"}
                    try:
                        await asyncio.wait_for(wake.wait(), timeout=heartbeat_seconds)
                    except asyncio.TimeoutError:
                        pass
            finally:
                unsubscribe()

        return EventSourceResponse(
            generator(),
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )

    run_events_stream.hivemind_detached_work = True
