"""Workfloor state history, stale-run reaper, and administrator cleanup routes.

Agent workfloor state is derived from canonical reported activity only: the same
inputs as the dashboard workfloor model (assigned status, run liveness, heartbeat
presence). Transitions are appended to ``agent_state_history`` only when the
computed ``(state, reason)`` changes, so the table is a bounded transition log
rather than a per-tick heartbeat stream.

The reaper self-heals runs whose heartbeat went stale past the configured
threshold, cancels them, expires their derived leases, and retires controls.
The two DELETE routes are administrator-only cleanup surfaces. Nothing here
fabricates work or verifies evidence.
"""
from __future__ import annotations

import json
import math
import time

from fastapi import Depends, Query, Response

from . import models as m
from .agent_activity import activity_roster, last_seen_at
from .agent_studio import ONLINE_WITHIN_SECONDS, STALE_WITHIN_SECONDS
from .runtime_bindings import release_binding
from .storage import Problem, now as iso_now, uid

STATES = ("working", "attention", "idle", "offline", "unknown")
TERMINAL_RUN = {"completed", "failed", "cancelled"}
ATTENTION_STATUSES = {"blocked", "waiting_input", "paused", "failed"}
DEFAULT_INTERVAL_SECONDS = 15
DEFAULT_STALE_RUN_SECONDS = 900
DEFAULT_RETENTION_SECONDS = 30 * 86400
PENDING_DELETION_KIND = "agent_deletion"
DELETE_CONTROL_REASON = "Administrator requested agent deletion"
DELETE_CONTROL_TTL_SECONDS = 3600
ACTIVE_CONTROL_STATES = ("queued", "acknowledged", "applying")


def derive_state(*, status, presence, run_id, run_status):
    """Derive ``(state, reason)`` exactly as the dashboard workfloor model does."""
    live = bool(run_id) and (run_status or "") not in TERMINAL_RUN
    if status in ATTENTION_STATUSES:
        return "attention", f"run_status_{status}"
    if live and presence in ("stale", "offline"):
        return "attention", f"run_heartbeat_{presence}"
    if live:
        return "working", "run_running"
    if presence in ("online", "stale"):
        return "idle", f"heartbeat_{presence}"
    if presence == "offline":
        return "offline", "heartbeat_offline"
    return "unknown", "presence_unknown"


def presence_at(last_seen_at, now):
    """Presence from a run heartbeat, matching ``agent_studio._presence``.

    A missing or non-numeric ``last_seen_at`` is ``unknown``, never promoted to
    ``online`` or collapsed to the roster's ``offline`` default.
    """
    if isinstance(last_seen_at, bool) or not isinstance(last_seen_at, (int, float)):
        return "unknown"
    if not math.isfinite(last_seen_at):
        return "unknown"
    gap = now - last_seen_at
    return "offline" if gap >= STALE_WITHIN_SECONDS else \
        "stale" if gap >= ONLINE_WITHIN_SECONDS else "online"


def project_entries(service, principal, project_id, now=None):
    """Project the authorized activity roster into state rows."""
    stamp = time.time() if now is None else now
    entries = []
    for entry in activity_roster(service, principal, project_id):
        context = entry.get("context") if isinstance(entry.get("context"), dict) else {}
        run_id = context.get("run_id")
        run_status = context.get("status")
        if run_id:
            # Same rule as the studio snapshot: the current run's heartbeat,
            # with ``unknown`` when the body carries no usable timestamp.
            presence = presence_at(context.get("last_seen_at"), stamp)
        else:
            presence = "offline" if context.get("presence") == "offline" else "unknown"
        status = entry.get("status") or "idle"
        task = entry.get("current_task") if isinstance(entry.get("current_task"), dict) else {}
        progress = task.get("progress") if isinstance(task.get("progress"), int) else None
        state, reason = derive_state(status=status, presence=presence,
                                     run_id=run_id, run_status=run_status)
        entries.append({
            "agent_id": entry["id"],
            "state": state,
            "reason": reason,
            "run_id": run_id,
            "run_status": run_status,
            "presence": presence,
            "task_id": task.get("id"),
            "progress": progress,
        })
    return entries


def record_states(service, principal, project_id, now=None):
    """Insert one transition row per agent whose ``(state, reason)`` changed."""
    store = service.store
    stamp = time.time() if now is None else now
    entries = project_entries(service, principal, project_id, now=stamp)
    if not entries:
        return []
    inserted = []
    with store.transaction():
        rows = store.db.execute(
            "SELECT agent, state, reason FROM agent_state_history WHERE id IN "
            "(SELECT MAX(id) FROM agent_state_history WHERE project=? GROUP BY agent)",
            (project_id,)).fetchall()
        latest = {row["agent"]: (row["state"], row["reason"]) for row in rows}
        for entry in entries:
            key = (entry["state"], entry["reason"])
            if latest.get(entry["agent_id"]) == key:
                continue
            store.db.execute(
                "INSERT INTO agent_state_history"
                "(project,agent,state,reason,run_id,run_status,presence,task_id,progress,observed_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?)",
                (project_id, entry["agent_id"], entry["state"], entry["reason"],
                 entry["run_id"], entry["run_status"], entry["presence"],
                 entry["task_id"], entry["progress"], stamp))
            latest[entry["agent_id"]] = key
            inserted.append({**entry, "observed_at": stamp})
    return inserted


def prune_history(service, project_id, now=None, retention_seconds=DEFAULT_RETENTION_SECONDS):
    """Delete history rows older than the retention window; return rows removed."""
    stamp = time.time() if now is None else now
    cutoff = stamp - retention_seconds
    with service.store.transaction():
        cursor = service.store.db.execute(
            "DELETE FROM agent_state_history WHERE project=? AND observed_at < ?",
            (project_id, cutoff))
        return cursor.rowcount


def history(service, principal, project_id, *, agent_id=None, since_seconds=None, limit=200, now=None):
    """Bounded, authorized read of recorded transitions, newest first."""
    service.project_access(principal, project_id)
    store = service.store
    visible = [entry["id"] for entry in activity_roster(service, principal, project_id)]
    stamp = time.time() if now is None else now
    if agent_id is not None and agent_id not in visible:
        raise Problem("not_found", 404)
    limit = max(1, min(int(limit), 500))
    if not visible:
        return {"project_id": project_id, "generated_at": stamp, "states": []}
    agents = [agent_id] if agent_id is not None else visible
    query = ("SELECT * FROM agent_state_history WHERE project=? AND agent IN ("
             + ",".join("?" * len(agents)) + ")")
    params = [project_id, *agents]
    if since_seconds is not None:
        query += " AND observed_at >= ?"
        params.append(stamp - since_seconds)
    query += " ORDER BY observed_at DESC, id DESC LIMIT ?"
    params.append(limit)
    rows = store.db.execute(query, tuple(params)).fetchall()
    states = [{
        "agent_id": row["agent"],
        "state": row["state"],
        "reason": row["reason"],
        "run_id": row["run_id"],
        "run_status": row["run_status"],
        "presence": row["presence"],
        "task_id": row["task_id"],
        "progress": row["progress"],
        "observed_at": row["observed_at"],
    } for row in rows]
    return {"project_id": project_id, "generated_at": stamp, "states": states}


def reap_stale_runs(service, principal, project_id, *, now=None,
                    stale_after_seconds=DEFAULT_STALE_RUN_SECONDS):
    """Cancel non-terminal runs whose heartbeat is stale; expire their leases."""
    store = service.store
    stamp = time.time() if now is None else now
    rows = store.db.execute(
        "SELECT * FROM resources WHERE kind='run' AND project=? AND deleted=0",
        (project_id,)).fetchall()
    stale = []
    for row in rows:
        run = json.loads(row["body"])
        if run.get("status") in TERMINAL_RUN:
            continue
        last_seen = last_seen_at(run)
        if last_seen is None:
            continue
        if (stamp - last_seen) < stale_after_seconds:
            continue
        stale.append((dict(row), run, last_seen))
    reaped = []
    expired_any = False
    with store.transaction():
        for row, run, last_seen in stale:
            run_id = run.get("id") or row["id"]
            agent_id = run.get("agent_id")
            run["status"] = "cancelled"
            run["control_revision"] = int(run.get("control_revision") or 0) + 1
            run["stale_reaped"] = {"at": stamp, "reason": "stale_heartbeat",
                                   "last_seen_at": last_seen}
            release_binding(run)
            store.save("run", project_id, row["owner"], run, expected=row["revision"])
            store.db.execute(
                "INSERT INTO audit VALUES(?,?,?,?,?)",
                (uid("aud"), principal["id"], "reap_stale_run", run_id, iso_now()))
            reaped.append({"run_id": run_id, "agent_id": agent_id, "last_seen_at": last_seen})
        reaped_ids = {item["run_id"] for item in reaped}
        leases = store.db.execute(
            "SELECT * FROM resources WHERE kind='nexus_lease' AND project=? AND deleted=0",
            (project_id,)).fetchall()
        for lease_row in leases:
            lease = json.loads(lease_row["body"])
            if lease.get("state") != "active":
                continue
            expires_at = lease.get("expires_at")
            if not (lease.get("run_id") in reaped_ids or (
                    isinstance(expires_at, (int, float)) and not isinstance(expires_at, bool)
                    and expires_at <= stamp)):
                continue
            lease["state"] = "expired"
            store.save("nexus_lease", lease_row["project"], lease_row["owner"], lease)
            expired_any = True
    if reaped or expired_any:
        try:
            service.retire_controls(principal, project_id)
        except Problem:
            pass
    return reaped


def _pending_marker_id(agent_id):
    return "agentdeletion-" + agent_id


def _active_agent_runs(store, project_id, agent_id):
    rows = store.db.execute(
        "SELECT * FROM resources WHERE kind='run' AND project=? AND deleted=0",
        (project_id,)).fetchall()
    active = []
    for run_row in rows:
        run = json.loads(run_row["body"])
        if run.get("agent_id") == agent_id and run.get("status") not in TERMINAL_RUN:
            active.append((dict(run_row), run))
    return active


def _release_agent_leases(store, project_id, agent_id):
    leases = store.db.execute(
        "SELECT * FROM resources WHERE kind='nexus_lease' AND project=? AND deleted=0",
        (project_id,)).fetchall()
    released = False
    for lease_row in leases:
        lease = json.loads(lease_row["body"])
        if lease.get("agent_id") == agent_id and lease.get("state") == "active":
            lease["state"] = "released"
            store.save("nexus_lease", lease_row["project"], lease_row["owner"], lease)
            released = True
    return released


def _remove_agent_principals(store, agent_id):
    principals = store.db.execute(
        "SELECT * FROM principals WHERE agent=?", (agent_id,)).fetchall()
    removed = 0
    for principal_row in principals:
        store.db.execute("DELETE FROM sessions WHERE principal=?", (principal_row["id"],))
        store.db.execute(
            "UPDATE credential_records SET state='revoked', revoked_at=?, revision=revision+1 "
            "WHERE principal=? AND state != 'revoked'", (iso_now(), principal_row["id"]))
        store.db.execute("DELETE FROM principals WHERE id=?", (principal_row["id"],))
        removed += 1
    return removed


def _expires_after(value, stamp):
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and value > stamp)


def _supersede_control(store, project_id, control_row, control, stamp):
    expires = control.get("expires_at")
    control["state"] = ("outcome_unknown" if control.get("state") == "applying" else
                        "expired" if isinstance(expires, (int, float))
                        and not isinstance(expires, bool) and expires <= stamp else "superseded")
    store.save("control", project_id, control_row["owner"], control)
    if control.get("reserved_claim_id") and control["state"] != "outcome_unknown":
        try:
            claim_row = store.raw(control["reserved_claim_id"], "work_claim")
        except Problem:
            return
        claim = json.loads(claim_row["body"])
        if claim.get("state") == "reserved":
            claim["state"] = "released"
            with store.acting_as(None):
                store.save("work_claim", project_id, claim_row["owner"], claim)


def _retire_agent_controls(store, project_id, agent_id, stamp):
    rows = store.db.execute(
        "SELECT * FROM resources WHERE kind='control' AND project=? AND deleted=0",
        (project_id,)).fetchall()
    for row in rows:
        control = json.loads(row["body"])
        if control.get("target_agent_id") != agent_id:
            continue
        if control.get("state") in ACTIVE_CONTROL_STATES:
            _supersede_control(store, project_id, row, control, stamp)


def _delete_agent_locked(store, service, principal, project_id, agent_row, agent_id, stamp):
    """Tombstone one settled agent and revoke its derived authority.

    Caller holds ``store.transaction()`` and has verified no non-terminal run remains.
    """
    released = _release_agent_leases(store, project_id, agent_id)
    store.delete(agent_id, principal, agent_row["revision"])
    removed = _remove_agent_principals(store, agent_id)
    _retire_agent_controls(store, project_id, agent_id, stamp)
    if released:
        try:
            service.retire_controls(principal, project_id)
        except Problem:
            pass
    return {"deleted": True, "agent_id": agent_id, "principals_removed": removed}


def _read_pending_marker(store, agent_id):
    try:
        row = store.raw(_pending_marker_id(agent_id), PENDING_DELETION_KIND)
    except Problem:
        return None, None
    return json.loads(row["body"]), row


def _new_delete_control(principal_id, marker_id, project_id, agent_id, run, stamp):
    return {
        "id": uid("control"),
        "project_id": project_id,
        "target_run_id": run["id"],
        "action": "cancel",
        "replacement_task_id": None,
        "target_run_revision": int(run.get("control_revision") or 1),
        # No coordinator lease/epoch authorizes this control; live_control accepts it
        # only through the explicit admin_delete branch (admin issuer + expiry).
        "coordinator_epoch": None,
        "reason": DELETE_CONTROL_REASON,
        "state": "queued",
        "target_agent_id": agent_id,
        "issuer_agent_id": None,
        "lease_id": None,
        "reserved_claim_id": None,
        "delegation": None,
        "policy_version": 1,
        "admin_delete": True,
        "agent_deletion_id": marker_id,
        "expires_at": stamp + DELETE_CONTROL_TTL_SECONDS,
        "created_at": iso_now(),
    }


def _ensure_deletion_controls(store, principal, project_id, marker, active_runs, stamp):
    """Queue/reuse one admin cancel control per active run for a pending delete."""
    marker_id = marker["id"]
    agent_id = marker["agent_id"]
    rows = store.db.execute(
        "SELECT * FROM resources WHERE kind='control' AND project=? AND deleted=0",
        (project_id,)).fetchall()
    active_by_run = {}
    for row in rows:
        control = json.loads(row["body"])
        run_id = control.get("target_run_id")
        if run_id:
            active_by_run.setdefault(run_id, []).append((row, control))
    control_ids = []
    for _, run in active_runs:
        run_id = run["id"]
        revision = int(run.get("control_revision") or 1)
        keep = None
        for _row, control in active_by_run.get(run_id, []):
            if (control.get("state") in ACTIVE_CONTROL_STATES
                    and control.get("admin_delete") is True
                    and control.get("agent_deletion_id") == marker_id
                    and _expires_after(control.get("expires_at"), stamp)
                    and control.get("target_run_revision") == revision):
                keep = control
                break
        for row, control in active_by_run.get(run_id, []):
            if control.get("state") not in ACTIVE_CONTROL_STATES:
                continue
            if keep is not None and control.get("id") == keep.get("id"):
                continue
            _supersede_control(store, project_id, row, control, stamp)
        if keep is not None:
            control_ids.append(keep["id"])
        else:
            control = _new_delete_control(
                principal["id"], marker_id, project_id, agent_id, run, stamp)
            store.save("control", project_id, principal["id"], control)
            control_ids.append(control["id"])
    return control_ids


def request_agent_delete(service, principal, agent_id, expected_revision):
    """Delete an idle agent now or queue a pending delete for its active runs.

    Returns ``(payload, status_code)``: ``200`` deleted immediately when no run is
    active, otherwise ``202`` with the queued cancel control ids.
    """
    store = service.store
    stamp = time.time()
    with store.transaction():
        agent_row = store.raw(agent_id, "agent")
        project_id = agent_row["project"]
        if agent_row["revision"] != expected_revision:
            raise Problem("revision_conflict", 412)
        marker, marker_row = _read_pending_marker(store, agent_id)
        active = _active_agent_runs(store, project_id, agent_id)
        if not active:
            result = _delete_agent_locked(
                store, service, principal, project_id, agent_row, agent_id, stamp)
            if marker is not None:
                marker.update(state="completed", completed_at=stamp, outcome="deleted",
                              control_ids=[])
                store.save(PENDING_DELETION_KIND, project_id, marker_row["owner"], marker,
                           history=False, index=False)
            result.update(pending=False, status="deleted")
            return result, 200
        if marker is None:
            marker = {
                "id": _pending_marker_id(agent_id),
                "project_id": project_id,
                "agent_id": agent_id,
                "agent_revision": agent_row["revision"],
                "requested_by": principal["id"],
                "requested_at": stamp,
                "state": "pending",
                "control_ids": [],
                "run_ids": [],
            }
            store.save(PENDING_DELETION_KIND, project_id, principal["id"], marker,
                       history=False, index=False)
            store.db.execute(
                "INSERT INTO audit VALUES(?,?,?,?,?)",
                (uid("aud"), principal["id"], "request_delete_agent", agent_id, iso_now()))
        else:
            if marker.get("state") != "pending":
                marker.update(state="pending", requested_by=principal["id"],
                              requested_at=stamp, completed_at=None, outcome=None)
        marker["agent_revision"] = agent_row["revision"]
        control_ids = _ensure_deletion_controls(
            store, principal, project_id, marker, active, stamp)
        run_ids = [run["id"] for _, run in active]
        marker.update(control_ids=control_ids, run_ids=run_ids)
        store.save(PENDING_DELETION_KIND, project_id,
                   marker_row["owner"] if marker_row is not None else principal["id"],
                   marker, history=False, index=False)
        payload = {
            "deleted": False,
            "pending": True,
            "status": "delete_pending",
            "agent_id": agent_id,
            "agent_revision": agent_row["revision"],
            "run_ids": run_ids,
            "control_ids": control_ids,
            "principals_removed": 0,
        }
        return payload, 202


def _deletion_admin_principal(store, project_id, marker):
    requested = marker.get("requested_by")
    if requested:
        row = store.db.execute(
            "SELECT * FROM principals WHERE id=?", (requested,)).fetchone()
        if row is not None and row["role"] == "admin" and row["project"] == project_id:
            return dict(row)
    row = store.db.execute(
        "SELECT * FROM principals WHERE role='admin' AND project=? ORDER BY rowid LIMIT 1",
        (project_id,)).fetchone()
    return dict(row) if row is not None else None


def process_pending_deletions(service, principal, project_id, now=None):
    """Advance pending agent deletions: refresh controls, finalize settled agents.

    Returns a list of ``{"agent_id", "deleted", "principals_removed", ...}`` records
    for agents deleted during this pass. Only runs when the caller is an admin.
    """
    if principal.get("role") != "admin":
        return []
    store = service.store
    stamp = time.time() if now is None else now
    rows = store.db.execute(
        "SELECT * FROM resources WHERE kind=? AND project=? AND deleted=0",
        (PENDING_DELETION_KIND, project_id)).fetchall()
    finalized = []
    for marker_row in rows:
        marker = json.loads(marker_row["body"])
        if marker.get("state") == "completed":
            continue
        agent_id = marker.get("agent_id")
        if not agent_id:
            continue
        with store.transaction():
            try:
                agent_row = store.raw(agent_id, "agent")
            except Problem:
                marker.update(state="completed", completed_at=stamp, outcome="already_deleted")
                store.save(PENDING_DELETION_KIND, project_id, marker_row["owner"], marker,
                           history=False, index=False)
                continue
            active = _active_agent_runs(store, project_id, agent_id)
            if active:
                control_ids = _ensure_deletion_controls(
                    store, principal, project_id, marker, active, stamp)
                marker.update(control_ids=control_ids,
                              run_ids=[run["id"] for _, run in active])
                store.save(PENDING_DELETION_KIND, project_id, marker_row["owner"], marker,
                           history=False, index=False)
                continue
            result = _delete_agent_locked(
                store, service, principal, project_id, agent_row, agent_id, stamp)
            marker.update(state="completed", completed_at=stamp, outcome="deleted",
                          control_ids=[])
            store.save(PENDING_DELETION_KIND, project_id, marker_row["owner"], marker,
                       history=False, index=False)
            finalized.append({"agent_id": agent_id, **result})
    return finalized


def finalize_after_control(service, control):
    """Finalize a pending agent deletion right after its cancel control applies.

    Called after the control-result transaction commits. Any failure leaves the
    pending marker in place for the automation tick to retry; it never raises.
    """
    if not isinstance(control, dict) or control.get("admin_delete") is not True:
        return []
    if control.get("state") != "applied":
        return []
    project_id = control.get("project_id")
    if not project_id:
        return []
    store = service.store
    marker = marker_row = None
    marker_id = control.get("agent_deletion_id")
    if marker_id:
        try:
            marker_row = store.raw(marker_id, PENDING_DELETION_KIND)
            marker = json.loads(marker_row["body"])
        except Problem:
            marker = marker_row = None
    if marker is None:
        agent_id = control.get("target_agent_id")
        if agent_id:
            try:
                marker_row = store.raw(_pending_marker_id(agent_id), PENDING_DELETION_KIND)
                marker = json.loads(marker_row["body"])
            except Problem:
                marker = marker_row = None
    if marker is None or marker.get("state") == "completed":
        return []
    principal = _deletion_admin_principal(store, project_id, marker)
    if principal is None:
        return []
    try:
        return process_pending_deletions(service, principal, project_id)
    except Exception:
        return []


class WorkfloorStateAutomation:
    """Periodic transition recording, retention pruning, and stale-run reaping."""

    def __init__(self, app, service, *, enabled=True, interval_seconds=DEFAULT_INTERVAL_SECONDS,
                 stale_run_after_seconds=DEFAULT_STALE_RUN_SECONDS,
                 retention_seconds=DEFAULT_RETENTION_SECONDS,
                 record_history=True, reap_stale_runs=True):
        for name, value in (("interval_seconds", interval_seconds),
                            ("stale_run_after_seconds", stale_run_after_seconds),
                            ("retention_seconds", retention_seconds)):
            if (isinstance(value, bool) or not isinstance(value, (int, float))
                    or not math.isfinite(value)):
                raise ValueError(f"{name} must be a finite number")
        for name, value in (("enabled", enabled), ("record_history", record_history),
                            ("reap_stale_runs", reap_stale_runs)):
            if type(value) is not bool:
                raise ValueError(f"{name} must be a boolean")
        if not 1 <= interval_seconds <= 3600:
            raise ValueError("interval_seconds must be within 1..3600")
        if stale_run_after_seconds < 60:
            raise ValueError("stale_run_after_seconds must be at least 60")
        if retention_seconds < 3600:
            raise ValueError("retention_seconds must be at least 3600")
        self.app, self.service, self.store = app, service, service.store
        self.enabled = enabled
        self.interval_seconds = interval_seconds
        self.stale_run_after_seconds = stale_run_after_seconds
        self.retention_seconds = retention_seconds
        self.record_history_enabled = record_history
        self.reap_enabled = reap_stale_runs
        self._next_tick = 0
        self.last_error = None
        self.last_run = None

    def scheduled_tick(self):
        if not self.enabled or time.monotonic() < self._next_tick:
            return
        self._next_tick = time.monotonic() + self.interval_seconds
        with self.store.lock:
            projects = [row["id"] for row in
                        self.store.db.execute("SELECT id FROM projects").fetchall()]
        for project_id in projects:
            try:
                with self.store.lock:
                    row = self.store.db.execute(
                        "SELECT * FROM principals WHERE role='admin' AND project=? "
                        "ORDER BY rowid LIMIT 1", (project_id,)).fetchone()
                if not row:
                    continue
                self.tick_project(dict(row), project_id)
            except Exception as error:
                self.last_error = f"{type(error).__name__}: {error}"
                continue

    def tick_project(self, principal, project_id, now=None):
        stamp = time.time() if now is None else now
        reaped = []
        if self.reap_enabled:
            reaped = [item["run_id"] for item in reap_stale_runs(
                self.service, principal, project_id, now=stamp,
                stale_after_seconds=self.stale_run_after_seconds)]
        finalized = [item["agent_id"] for item in process_pending_deletions(
            self.service, principal, project_id, now=stamp)]
        recorded = []
        if self.record_history_enabled:
            recorded = record_states(self.service, principal, project_id, now=stamp)
        pruned = 0
        if self.retention_seconds:
            pruned = prune_history(self.service, project_id, now=stamp,
                                   retention_seconds=self.retention_seconds)
        result = {"project_id": project_id, "at": stamp, "reaped": reaped,
                  "deletions_finalized": finalized, "recorded": recorded, "pruned": pruned}
        self.last_run = result
        return result


def install(app, service, principal, command, envelope, **options):
    """Register state history, manual tick, and administrator cleanup routes."""
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    automation = WorkfloorStateAutomation(app, service, **options)
    app.state.workfloor_state = automation
    store = service.store

    @app.get("/v1/projects/{project_id}/workfloor-state-history")
    async def workfloor_state_history(project_id: str, agent_id: str | None = None,
                                      since_seconds: int | None = Query(default=None, ge=1,
                                                                        le=7_776_000),
                                      limit: int = Query(default=200, ge=1, le=500),
                                      p=Depends(principal)):
        return envelope(history(service, p, project_id, agent_id=agent_id,
                                since_seconds=since_seconds, limit=limit))

    @app.post("/v1/projects/{project_id}/workfloor-state:tick")
    async def workfloor_state_tick(project_id: str, p=Depends(principal)):
        if p["role"] != "admin":
            raise Problem("administrator_required", 403)
        service.project_access(p, project_id)
        return envelope(automation.tick_project(p, project_id))

    @app.delete("/v1/runs/{run_id}")
    async def run_delete(run_id: str, body: m.Revision, p=Depends(principal)):
        if p["role"] != "admin":
            raise Problem("administrator_required", 403)
        with store.transaction():
            row = store.raw(run_id, "run")
            if row["deleted"]:
                raise Problem("not_found", 404)
            leases = store.db.execute(
                "SELECT * FROM resources WHERE kind='nexus_lease' AND project=? AND deleted=0",
                (row["project"],)).fetchall()
            for lease_row in leases:
                lease = json.loads(lease_row["body"])
                if lease.get("state") == "active" and lease.get("run_id") == run_id:
                    lease["state"] = "released"
                    store.save("nexus_lease", lease_row["project"], lease_row["owner"], lease)
            store.delete(run_id, p, body.expected_revision)
            try:
                service.retire_controls(p, row["project"])
            except Problem:
                pass
        return envelope({"deleted": True, "derived_cleanup": "pending"})

    @app.delete("/v1/agents/{agent_id}")
    async def agent_delete(agent_id: str, body: m.Revision, response: Response,
                           p=Depends(principal)):
        if p["role"] != "admin":
            raise Problem("administrator_required", 403)
        payload, status = request_agent_delete(service, p, agent_id, body.expected_revision)
        response.status_code = status
        return envelope(payload)

    return automation
