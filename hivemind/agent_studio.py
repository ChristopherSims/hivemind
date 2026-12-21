"""Read-only, authorized live studio aggregate for the dashboard agent views.

The agent studio answers one question per request: what is each authorized agent
observably doing *right now*, derived only from canonical rows the requesting
principal may already read. It is a single bounded aggregate so the fleet view,
the per-agent live strip, and the live-run panel do not fan out N+1 reads on
every snapshot invalidation.

Authority
---------
* Authentication/authorization reuse the canonical seams: the route
  re-authenticates under ``store.lock`` via ``app.state.authenticate_request``,
  then ``Service.project_access``. Agents are read through
  ``agent_activity.activity_roster`` (the same projection as ``GET /v1/agents``),
  tasks through ``store.list``/``store.task_view`` (private evidence redaction
  included), runs through ``store.list`` (visibility included), and coordination
  events only while their run is readable now.
* Presence is heartbeat recency only: an online run is not attestation, and a
  reported summary is agent-reported text, never verified work.
* Nothing here mutates canonical state and no route accepts a body.

Screenshots
-----------
An agent may upload a ``chat_image`` already attached to its own run
(``POST /v1/chat-images`` with ``run_id``). Those rows surface here as
run-scoped screenshots, and their audience is the run's audience: the same
visibility the studio already applied to the run before listing it. They are
agent-provided pixels, not verified evidence, and an unreadable or deleted
image renders as an explicit placeholder in the client rather than a broken
frame.

Live preview
------------
The optional application preview is **operator-configured and client-side**:
the dashboard validates a loopback/HTTPS URL, stores it in local storage per
project/agent, and loads it in a sandboxed frame on click. This module stores no
preview location, resolves no URL, and grants no authority: preview content is
untrusted app output, not evidence.

Honest limits
-------------
Every scan and list is bounded; each cap is echoed in ``limits`` and reported in
``truncated`` instead of silently dropping rows. Unknown stay unknown: an agent
with no visible run reports ``run_id: None`` and ``presence: "unknown"`` rather
than a guessed state.
"""
from __future__ import annotations

import json
import time

from fastapi import Depends, Query, Request

from .agent_activity import activity_roster
from .storage import Problem

AGENT_LIMIT = 64
TASK_LIMIT = 200
RUN_LIMIT = 200
EVENT_SCAN = 240
EVENT_LIMIT = 120
EDIT_LIMIT = 40
AGENT_EDIT_LIMIT = 6
SCREENSHOT_SCAN = 120
SCREENSHOT_LIMIT = 40
AGENT_SCREENSHOT_LIMIT = 6
TOOL_LIMIT = 4
LABEL_CHARS = 120
ONLINE_WITHIN_SECONDS = 15
STALE_WITHIN_SECONDS = 30
TERMINAL = {"completed", "failed", "cancelled"}

ACTIVITY_SUFFIXES = (
    "tool.started", "tool.progressed", "tool.completed",
    "file.changed", "editor.buffer_observed", "editor.acp_observed",
    "vcs.observed", "run.status_changed", "run.ended", "capture.gap_detected",
    "blocker.recorded", "decision.recorded", "conversation.observed",
    "correction.recorded", "agent.status_reported",
)

_FILE_VERBS = {"created": "Created", "modified": "Edited", "deleted": "Deleted"}


def _clip(value, limit=LABEL_CHARS):
    """Collapse whitespace and bound reported text; never invent content."""
    if not isinstance(value, str):
        return None
    text = " ".join(value.split())
    if not text:
        return None
    return text if len(text) <= limit else text[:limit].rstrip() + "…"


def _label(suffix, data):
    """Structural, bounded label for one event; free text stays attributed."""
    data = data if isinstance(data, dict) else {}
    name = _clip(data.get("name"), 64) or "tool"
    if suffix == "tool.started":
        return f"Started {name}"
    if suffix == "tool.completed":
        failed = data.get("success") is False
        return f"Finished {name}" + (" (reported failed)" if failed else "")
    if suffix == "tool.progressed":
        return _clip(data.get("detail")) or f"Progress on {name}"
    if suffix == "file.changed":
        verb = _FILE_VERBS.get(data.get("change"), "Changed")
        path = _clip(data.get("path"), 96)
        return f"{verb} {path}" if path else verb
    if suffix == "editor.buffer_observed":
        observation = _clip(data.get("observation"), 32) or "observed"
        path = _clip(data.get("path"), 96)
        return f"Editor buffer {observation}" + (f" · {path}" if path else "")
    if suffix == "editor.acp_observed":
        observation = _clip(data.get("observation"), 40) or "observed"
        path = _clip(data.get("path"), 96)
        return f"Editor/ACP {observation}" + (f" · {path}" if path else "")
    if suffix == "vcs.observed":
        branch = _clip(data.get("branch"), 64)
        dirty = data.get("dirty_count")
        parts = ["VCS observed"]
        if branch:
            parts.append(branch)
        if isinstance(dirty, int):
            parts.append(f"{dirty} dirty")
        return " · ".join(parts)
    if suffix in ("run.status_changed", "run.ended"):
        status = _clip(data.get("status"), 32) or "unknown"
        return f"Run {status}"
    if suffix == "capture.gap_detected":
        return "Capture gap detected"
    if suffix == "blocker.recorded":
        assistance = _clip(data.get("requested_assistance"), 32)
        return "Blocker reported" + (f" · {assistance} requested" if assistance and assistance != "none" else "")
    if suffix == "decision.recorded":
        return "Decision recorded"
    if suffix == "conversation.observed":
        return "Conversation observed"
    if suffix == "correction.recorded":
        return "Correction recorded"
    if suffix == "agent.status_reported":
        text = _clip(data.get("text"))
        return f"Status reported: {text}" if text else "Status reported"
    return None


CAPTURE_STATES = ("healthy", "gaps", "unknown")


def _capture(run):
    """Measured capture state for one run, with the gap detail when there is one.

    ``capture_health`` is written by the agent's own heartbeat and by canonical gap
    detection; it is never inferred here. A run whose state is missing or off-vocabulary
    reports ``unknown`` — "not measured", which is distinct from "healthy".
    """
    if not run:
        return {"state": "unknown", "quarantined_event_count": None,
                "missing_sources": 0, "reason": None}
    health = run.get("capture_health") if isinstance(run.get("capture_health"), dict) else {}
    state = health.get("state") if health.get("state") in CAPTURE_STATES else "unknown"
    missing = health.get("missing_source_sequences")
    missing_count = len(missing) if isinstance(missing, list) else 0
    quarantined = health.get("quarantined_event_count")
    if health.get("state") == "gaps":
        reason = "missing_source_sequences" if missing_count else \
            "quarantined_events" if isinstance(quarantined, int) and quarantined > 0 else "reported"
    else:
        reason = None
    return {
        "state": state,
        "quarantined_event_count": quarantined if isinstance(quarantined, int) else None,
        "missing_sources": missing_count,
        "reason": reason,
    }


def _presence(last_seen_at, now):
    if not isinstance(last_seen_at, (int, float)):
        return "unknown"
    gap = now - last_seen_at
    return "offline" if gap >= STALE_WITHIN_SECONDS else \
        "stale" if gap >= ONLINE_WITHIN_SECONDS else "online"


def _tools(run):
    """Reported tool calls, active first, bounded; detail stays agent-reported."""
    items = []
    for tool in (run.get("tools") or {}).values():
        if not isinstance(tool, dict):
            continue
        items.append({
            "name": _clip(tool.get("name"), 64) or "tool",
            "state": _clip(tool.get("state") or tool.get("status"), 32) or "unknown",
            "detail": _clip(tool.get("detail")),
        })
    items.sort(key=lambda item: 0 if item["state"] == "active" else 1)
    return items[:TOOL_LIMIT]


def _edits(run, event_times):
    """Observed file changes for one run, newest source sequence first."""
    records = []
    for record in (run.get("files") or {}).values():
        if not isinstance(record, dict):
            continue
        records.append({
            "path": record.get("path"),
            "change": record.get("change"),
            "attribution": record.get("attribution"),
            "event_id": record.get("event_id"),
            "at": event_times.get(record.get("event_id")),
            "sequence": record.get("sequence") if isinstance(record.get("sequence"), int) else -1,
        })
    records.sort(key=lambda item: item["sequence"], reverse=True)
    return [{key: item[key] for key in ("path", "change", "attribution", "event_id", "at")}
            for item in records[:AGENT_EDIT_LIMIT]]


def _screenshots(store, principal, project_id):
    """Run-attached images and files the principal can read now, newest first.

    Bounded both in scan and in what is returned; a row whose run is not
    readable is skipped without revealing that it exists. Images and files share
    this list because the rule is identical — the run's audience — and the
    client distinguishes them by ``kind`` rather than by trust in the type.
    """
    rows = store.db.execute(
        "SELECT * FROM resources WHERE kind IN ('chat_image','chat_file','chat_media') "
        "AND project=? AND deleted=0 ORDER BY seq DESC LIMIT ?",
        (project_id, SCREENSHOT_SCAN)).fetchall()
    visible_runs, run_bodies, items = {}, {}, []
    for row in rows:
        try:
            body = json.loads(row["body"])
        except ValueError:
            continue
        target = body.get("attached_to") if isinstance(body, dict) else None
        if not isinstance(target, dict) or target.get("kind") != "run":
            continue
        run_id = target.get("id")
        if not isinstance(run_id, str):
            continue
        if run_id not in visible_runs:
            try:
                row_run = store.raw(run_id)
                visible_runs[run_id] = row_run["deleted"] == 0 and store.visible(row_run, principal)
                run_bodies[run_id] = json.loads(row_run["body"])
            except Problem:
                visible_runs[run_id] = False
        if not visible_runs[run_id]:
            continue
        run_body = run_bodies[run_id]
        body_kind = row["kind"]
        items.append({
            "kind": body_kind,
            "image_id": body.get("id") if body_kind == "chat_image" else None,
            "file_id": body.get("id") if body_kind == "chat_file" else None,
            "media_id": body.get("id") if body_kind == "chat_media" else None,
            "run_id": run_id,
            "agent_id": run_body.get("agent_id"),
            "alt_text": _clip(body.get("alt_text"), 200),
            "width": body.get("width") if isinstance(body.get("width"), int) else None,
            "height": body.get("height") if isinstance(body.get("height"), int) else None,
            "media_type": body.get("media_type"),
            "filename": _clip(body.get("filename"), 128),
            "size_bytes": body.get("size_bytes") if isinstance(body.get("size_bytes"), int) else None,
            "at": body.get("created_at"),
        })
        if len(items) >= SCREENSHOT_LIMIT:
            break
    return items, len(rows) >= SCREENSHOT_SCAN


def _capture_counts(entries):
    """Fleet capture tally over agents that actually have a run.

    The strip renders a capture indicator only for a running agent, so the tally must
    count the same set or an idle agent would add "capture unmeasured" with no chip to
    explain it. Agents with no run are reported separately as ``no_run`` — named, never
    silently dropped.
    """
    counts = {state: 0 for state in CAPTURE_STATES}
    counts["no_run"] = 0
    for agent in entries:
        if not agent.get("run_id"):
            counts["no_run"] += 1
            continue
        state = agent["capture_health"]["state"]
        counts[state if state in counts else "unknown"] += 1
    return counts


def _assignments(store, principal, project_id):
    """Bounded, redacted non-terminal tasks plus their reported assignment."""
    rows = store.db.execute(
        "SELECT * FROM resources WHERE project=? AND kind='task' AND deleted=0 "
        "ORDER BY seq DESC LIMIT ?", (project_id, TASK_LIMIT + 1)).fetchall()
    assignments, truncated = [], False
    for row in rows:
        if not store.visible(row, principal):
            continue
        body = store.task_view(json.loads(row["body"]), principal)
        if body.get("status") in TERMINAL:
            continue
        scheduling = body.get("scheduling") if isinstance(body.get("scheduling"), dict) else {}
        execution = body.get("execution") if isinstance(body.get("execution"), dict) else {}
        checkpoint = execution.get("checkpoint") if isinstance(execution.get("checkpoint"), dict) else {}
        agent_id = scheduling.get("assigned_agent_id") or execution.get("agent_id")
        progress = execution.get("progress")
        assignments.append({
            "task_id": body["id"],
            "title": _clip(body.get("title"), 160) or body["id"],
            "status": body.get("status", "queued"),
            "agent_id": agent_id if isinstance(agent_id, str) else None,
            "progress": progress if isinstance(progress, int) else None,
            "progress_basis": "agent_self_report",
            "summary": None if checkpoint.get("evidence_unavailable") else _clip(checkpoint.get("summary")),
            "updated_at": body.get("updated_at"),
        })
        if len(assignments) >= TASK_LIMIT:
            truncated = True
            break
    return assignments, truncated


def _recent_events(store, principal, project_id):
    """Newest bounded events whose owning run is currently readable."""
    rows = store.db.execute(
        "SELECT * FROM events WHERE project=? ORDER BY seq DESC LIMIT ?",
        (project_id, EVENT_SCAN)).fetchall()
    visible_runs, items = {}, []
    for row in rows:
        try:
            event = json.loads(row["body"])
        except ValueError:
            continue
        if not isinstance(event, dict):
            continue
        suffix = str(event.get("type", "")).removeprefix("hivemind.context.")
        if suffix not in ACTIVITY_SUFFIXES:
            continue
        run_id = event.get("run_id")
        if not isinstance(run_id, str):
            continue
        if run_id not in visible_runs:
            try:
                store.get(run_id, principal, "run")
                visible_runs[run_id] = True
            except Problem:
                visible_runs[run_id] = False
        if not visible_runs[run_id]:
            continue
        label = _label(suffix, event.get("data"))
        if not label:
            continue
        source = event.get("source") if isinstance(event.get("source"), dict) else {}
        items.append({
            "agent_id": event.get("agent_id"),
            "run_id": run_id,
            "kind": suffix,
            "label": label,
            "at": event.get("occurred_at"),
            "attribution": source.get("attribution"),
            "event_id": event.get("event_id"),
        })
        if len(items) >= EVENT_LIMIT:
            break
    return items, len(rows) >= EVENT_SCAN


def _run_order(runs):
    """Prefer a task-bearing live run, then another live run, then the newest."""
    live = [run for run in runs if run.get("status") not in TERMINAL]
    return next((run for run in live if run.get("task_id")), None) or \
        (live[0] if live else None) or (runs[0] if runs else None)


def studio_snapshot(app, service, principal, project_id, now=None):
    """One bounded, authorized studio projection for a project."""
    store = service.store
    stamp = time.time() if now is None else now
    roster = activity_roster(service, principal, project_id)
    agents_truncated = len(roster) > AGENT_LIMIT
    roster = roster[:AGENT_LIMIT]
    lease = service.lease(principal, project_id)
    coordinator = lease["agent_id"] if lease else None

    runs = store.list("run", project_id, principal, RUN_LIMIT)
    runs_truncated = len(runs) >= RUN_LIMIT
    by_agent = {}
    for run in runs:
        by_agent.setdefault(run.get("agent_id"), []).append(run)

    assignments, tasks_truncated = _assignments(store, principal, project_id)
    screenshots, screenshots_truncated = _screenshots(store, principal, project_id)
    shots_by_agent = {}
    for shot in screenshots:
        shots_by_agent.setdefault(shot["agent_id"], []).append(shot)
    events, events_truncated = _recent_events(store, principal, project_id)
    event_times = {item["event_id"]: item["at"] for item in events if item.get("event_id")}

    latest_activity = {}
    for item in events:
        latest_activity.setdefault(item["agent_id"], item)

    tasks_by_agent = {}
    for task in assignments:
        if task["agent_id"]:
            tasks_by_agent.setdefault(task["agent_id"], []).append(task)

    entries = []
    for agent in roster:
        agent_id = agent["id"]
        context = agent.get("context") if isinstance(agent.get("context"), dict) else {}
        run = _run_order(by_agent.get(agent_id, []))
        current_task = agent.get("current_task") if isinstance(agent.get("current_task"), dict) else None
        progress = current_task.get("progress") if current_task else None
        tools = _tools(run) if run else []
        entries.append({
            "id": agent_id,
            "display_name": agent.get("display_name"),
            "base_color_token": agent.get("base_color_token"),
            "effective_role": "nexus" if coordinator == agent_id else "worker",
            "zone": agent.get("zone"),
            "description": agent.get("description"),
            # The agent's configured runtime (e.g. "noca" for a computer-use agent) and
            # the safe summary of its selected run's interactive binding when one exists.
            "runtime": agent.get("runtime"),
            "runtime_binding": (context.get("runtime_binding")
                                if isinstance(context.get("runtime_binding"), dict) else None),
            "status": agent.get("status", "idle"),
            "presence": _presence((run or {}).get("last_seen_at"), stamp) if run else
                        ("offline" if context.get("presence") == "offline" else "unknown"),
            "run_id": run.get("id") if run else None,
            "run_status": run.get("status") if run else None,
            # Measured capture health, distinct from presence: a run can be online
            # and still have recorded gaps, and neither proves work happened.
            "capture_health": _capture(run),
            "current_task": None if not current_task else {
                "id": current_task.get("id"),
                "title": _clip(current_task.get("title"), 160),
                "status": current_task.get("status"),
                "progress": progress if isinstance(progress, int) else None,
                "summary": _clip(current_task.get("summary")),
            },
            "tasks": [{key: task[key] for key in ("task_id", "title", "status", "progress")}
                      for task in tasks_by_agent.get(agent_id, [])][:8],
            "summary": _clip(agent.get("summary")),
            "summary_origin": context.get("summary_origin"),
            "tools": tools,
            "current_tool": next((tool for tool in tools if tool["state"] == "active"), None),
            "recent_edits": _edits(run, event_times) if run else [],
            "screenshots": shots_by_agent.get(agent_id, [])[:AGENT_SCREENSHOT_LIMIT],
            "recent_activity": latest_activity.get(agent_id),
        })

    recent_edits = [edit for agent in entries for edit in agent["recent_edits"]]
    recent_edits.sort(key=lambda edit: edit.get("at") or "", reverse=True)
    recent_edits = recent_edits[:EDIT_LIMIT]

    by_status = {}
    for task in assignments:
        by_status[task["status"]] = by_status.get(task["status"], 0) + 1
    live_runs = [run for run in runs if run.get("status") not in TERMINAL]

    return {
        "project_id": project_id,
        "generated_at": stamp,
        "scope": "authorized_principal",
        "authority": "canonical_reported_activity",
        "presence_basis": "last_seen_at_heartbeats",
        "presence_thresholds_seconds": {"online_within": ONLINE_WITHIN_SECONDS,
                                        "stale_within": STALE_WITHIN_SECONDS},
        "limits": {"agents": AGENT_LIMIT, "tasks": TASK_LIMIT, "runs": RUN_LIMIT,
                   "events_scanned": EVENT_SCAN, "events": EVENT_LIMIT,
                   "recent_edits": EDIT_LIMIT, "tools_per_agent": TOOL_LIMIT,
                   "edits_per_agent": AGENT_EDIT_LIMIT,
                   "screenshots_scanned": SCREENSHOT_SCAN, "screenshots": SCREENSHOT_LIMIT,
                   "screenshots_per_agent": AGENT_SCREENSHOT_LIMIT},
        "truncated": {"agents": agents_truncated, "tasks": tasks_truncated,
                      "runs": runs_truncated, "events": events_truncated,
                      "screenshots": screenshots_truncated},
        "counts": {"agents": len(entries),
                   "online_agents": sum(1 for agent in entries if agent["presence"] == "online"),
                   "active_runs": len(live_runs),
                   "assignments": len(assignments),
                   "tasks_by_status": by_status},
        "agents": entries,
        "assignments": assignments,
        "recent_activity": events,
        "recent_edits": recent_edits,
        "recent_screenshots": screenshots,
        "preview": {
            "mode": "operator_configured_client_side",
            "authority": "none",
            "note": "The preview URL is entered by the operator, validated to loopback/HTTPS, "
                    "stored only in this browser, and loaded in a sandboxed frame. It is not "
                    "reported activity, evidence, or an instruction.",
        },
        "capture_counts": _capture_counts(entries),
        "honesty": {"presence_is_attestation": False,
                    "capture_health_is_measured": True,
                    "summary_is_agent_reported": True,
                    "preview_content_is_untrusted": True,
                    "screenshots_are_agent_provided": True},
    }


def install(app, service, principal, command, envelope, **_options):
    """Register the read-only studio aggregate; reinstall replaces only this route."""
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    app.state.agent_studio = {"available": True}

    @app.get("/v1/projects/{project_id}/agent-studio")
    async def agent_studio(request: Request, project_id: str,
                           snapshot_cursor: str | None = Query(None, pattern="^[0-9a-f]{64}$"),
                           p=Depends(principal)):
        """Authorized, bounded, snapshot-fenced live studio projection."""
        with service.store.lock:
            p = app.state.authenticate_request(request)
            service.project_access(p, project_id)
            snapshot = studio_snapshot(app, service, p, project_id)
            cursor = app.state.checked_snapshot(p, project_id, snapshot_cursor)
            return envelope({**snapshot, "snapshot_cursor": cursor})

    return {"endpoints": ["GET /v1/projects/{project_id}/agent-studio"], "models": []}
