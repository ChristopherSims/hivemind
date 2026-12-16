"""Clearly-labelled example workspace seed and demo heartbeat refresher.

This module seeds a demo roster into the data directory's single project so the
dashboard (Workfloor five states + Live studio) looks alive in dev and in the
Docker image. Every row it writes carries ``"demo": true`` and a text note
saying it is example demo data, never attested activity: nothing here records
events, evidence, or verified work, and no seeded row is a claim that an agent
actually ran. The project title becomes ``Example workspace`` and the board
posts are prefixed ``Example:``. It also seeds 12 demo ``workfloor_message``
rows (agent->agent and agent chat) spread over the previous ~40 minutes.

The seed is idempotent: a marker resource (kind ``example_seed``, ``demo: true``)
or any other demo-marked resource in the project short-circuits the second call
without writing a single row, version, command or project sequence bump. It also
refuses to touch an existing non-fresh store (one that already holds agents or
other real rows) unless called with ``force=True``.

Demo runs would age out of the 15s/30s presence windows within seconds, so
``refresh_demo_heartbeats`` keeps them inside the windows: demo runs with a
numeric ``last_seen_at`` are refreshed to ``now`` (or ``now - 17`` when their
body says ``demo_heartbeat: "stale"``), and active demo nexus leases are extended
only when less than 30 minutes of their hour remain. Refreshes are lightweight
(no versions row, no embedding/graph jobs) and only rows marked ``demo: true``
are ever touched; real runs and leases are left exactly as they are.

``step_demo_roster`` alternates adding and deleting one ephemeral demo agent per
example-seeded project (~8s) so the Workfloor spawn/despawn animations run for
demos. The ephemeral agent carries ``demo_ephemeral: true`` and only a terminal
completed demo run (honest idle/online state), is removed through the real
administrator deletion path, and its superseded rows/history/audit are pruned to
a bounded two-cycle window.
"""
from __future__ import annotations

import json
import math
import time
from datetime import datetime, timezone
from pathlib import Path

from . import models as m
from .service import Service
from .storage import Store, now, uid

PROJECT_TITLE = "Example workspace"
DEMO_NOTE = "Seeded example demo data, not attested activity."
LEASE_TTL_SECONDS = 3600
# The demo lease is only extended when fewer than this many seconds remain, so a
# frequent refresher tick does not rewrite the lease row every time.
LEASE_REFRESH_MARGIN_SECONDS = 1800
# NexusRequest caps requested_ttl_seconds at 120; the lease is extended to
# LEASE_TTL_SECONDS right after acquire and kept there by the refresher.
REQUESTED_LEASE_SECONDS = 120
# With a ~10s tick the online demo runs stay 0..~10.5s old (< 15) and the stale
# run stays 17..~27.5s old (inside [15, 30)).
HEARTBEAT_INTERVAL_SECONDS = 10
STALE_HEARTBEAT_AGE_SECONDS = 17

EXAMPLE_POSTS = (
    "Example: token rotation draft is in review",
    "Example: workfloor tab layout updated",
    "Example: release checklist drafted",
    "Example: this workspace is seeded demo data, not attested activity",
)

# Seeded demo Workfloor chat: (sender_key, recipient_key | None, text, age_seconds).
# A None recipient is an agent chat bubble (to null); otherwise it is agent -> agent.
WORKFLOOR_MESSAGES = (
    ("nexus", "ada", "Example: Ada, how is the token rotation endpoint coming along?", 2340),
    ("ada", None, "Example: Token rotation draft is nearly ready for review.", 2200),
    ("ada", "nexus", "Example: Draft is in review, tests still running.", 2140),
    ("bram", None, "Example: Workfloor tab layout is shaping up.", 1980),
    ("nexus", "bram", "Example: Keep the station grid readable on mobile.", 1860),
    ("cleo", None, "Example: Watching CI on the latest push.", 1680),
    ("cleo", "dax", "Example: Dax, the suite failed on the token rotation branch.", 1560),
    ("dax", "cleo", "Example: Reproducing the failure now.", 1440),
    ("elin", None, "Example: Release checklist drafted for the next cut.", 1200),
    ("gus", None, "Example: Reviewing the rotation change for secret handling.", 960),
    ("bram", "ada", "Example: Can you expose the new endpoint for the tab?", 600),
    ("ada", "bram", "Example: Yes, I will post the shape once the tests pass.", 300),
)

# Bounded script the demo automation cycles through, one line every ~12 seconds.
# Entries are (sender_key, recipient_key | None, text).
CHATTER_SCRIPT = (
    ("nexus", "ada", "Example: Checking in on the token rotation task."),
    ("ada", None, "Example: Still on track, running the final checks."),
    ("bram", "cleo", "Example: CI is green on the layout branch."),
    ("cleo", None, "Example: Nice, kicking off the next build."),
    ("dax", None, "Example: No new test failures in the last run."),
    ("elin", "nexus", "Example: Release notes are ready for review."),
    ("gus", "bram", "Example: Layout looks good from a security pass."),
    ("bram", None, "Example: Thanks, keeping the station grid tidy."),
)
CHATTER_INTERVAL_SECONDS = 12

# Ephemeral demo-agent loop: alternate one add tick and one delete tick so the
# Workfloor spawn/despawn animations run continuously. The 8s hold is long
# enough for a 4s roster snapshot poller to see the agent at least once, and
# the live resource rows in the store are the only loop state.
ROSTER_INTERVAL_SECONDS = 8
ROSTER_PERSONAS = (
    {"name": "Nova", "role": "Demo Scout", "zone": "Build", "color": "blue"},
    {"name": "Tess", "role": "Demo Courier", "zone": "Coordination", "color": "teal"},
    {"name": "Pip", "role": "Demo Intern", "zone": "Review", "color": "violet"},
    {"name": "Wren", "role": "Demo Tester", "zone": "Research", "color": "coral"},
)
# Keep at most this many loop cycles (completed demo run + tombstoned demo agent)
# so a demo running for days cannot grow the store without bound.
MAX_EPHEMERAL_CYCLES = 2

# The 12-agent demo roster. ``state`` is the Workfloor state the plan expects
# the real studio projection to derive from the seeded rows; it is not stored
# anywhere, the seeded run/presence shape produces it. The other 11 agents use
# service.PALETTE tokens because the dashboard resolves those six; Nexus uses
# the dedicated ``nexus`` token (dashboard ``--agent-nexus``) and the lease gives
# it ``effective_role: "nexus"``.
ROSTER = (
    {"key": "nexus", "zone": "Coordination", "name": "Nexus", "role": "Orchestrator", "color": "nexus",
     "state": "working", "heartbeat": "online", "summary": "Coordinating the example workspace"},
    {"key": "ada", "zone": "Build", "name": "Ada", "role": "Backend Engineer", "color": "blue",
     "state": "working", "heartbeat": "online", "task": "Token rotation endpoint", "progress": 40},
    {"key": "bram", "zone": "Build", "name": "Bram", "role": "Frontend Engineer", "color": "teal",
     "state": "working", "heartbeat": "online", "task": "Workfloor tab layout", "progress": 70},
    {"key": "cleo", "zone": "Build", "name": "Cleo", "role": "Platform Engineer", "color": "green",
     "state": "working", "heartbeat": "online", "summary": "Watching CI"},
    {"key": "dax", "zone": "Review", "name": "Dax", "role": "Test Engineer", "color": "coral",
     "state": "attention", "run_status": "failed", "last_seen_offset": 60},
    {"key": "elin", "zone": "Review", "name": "Elin", "role": "Release Manager", "color": "magenta",
     "state": "attention", "heartbeat": "stale", "heartbeat_offset": 17},
    {"key": "fay", "zone": "Coordination", "name": "Fay", "role": "Data Engineer", "color": "blue",
     "state": "idle", "run_status": "completed", "heartbeat": "online"},
    {"key": "gus", "zone": "Review", "name": "Gus", "role": "Security Reviewer", "color": "teal",
     "state": "idle", "run_status": "completed", "heartbeat": "online"},
    {"key": "hana", "zone": "Research", "name": "Hana", "role": "Technical Writer", "color": "violet",
     "state": "offline"},
    {"key": "ivo", "zone": "Research", "name": "Ivo", "role": "Designer", "color": "green",
     "state": "offline"},
    {"key": "jae", "zone": "Research", "name": "Jae", "role": "Researcher", "color": "coral",
     "state": "unknown", "run_status": "completed", "omit_last_seen": True},
    {"key": "kai", "zone": "Research", "name": "Kai", "role": "Ops Analyst", "color": "magenta",
     "state": "unknown", "run_status": "completed", "omit_last_seen": True},
)


ROSTER_NAMES = {entry["key"]: entry["name"] for entry in ROSTER}


def _iso(stamp):
    """Render an epoch timestamp in the store's UTC ``...Z`` created_at format."""
    return datetime.fromtimestamp(stamp, timezone.utc).isoformat().replace("+00:00", "Z")


def _resolve(target):
    """Return ``(store, owned)`` for a directory, Store or Service argument."""
    if isinstance(target, Service):
        return target.store, None
    if isinstance(target, Store):
        return target, None
    path = Path(target)
    if not (path / "owner.json").is_file():
        raise ValueError("Data directory is not initialized; run `hivemind init` first")
    store = Store(path)
    return store, store


def _already_marker(store, project_id):
    return store.db.execute(
        "SELECT 1 FROM resources WHERE project=? AND deleted=0 AND (kind='example_seed' "
        "OR json_extract(body,'$.demo')=1) LIMIT 1", (project_id,)).fetchone() is not None


def is_fresh_store(store):
    """True when ``store`` looks like a just-initialized dev store.

    ``hivemind init`` creates exactly one project row, one admin principal and a
    single ``Main board`` resource. A store is considered fresh when it still
    matches that shape: exactly one project, no ``example_seed`` marker or demo
    row, at most one board resource, and no agent or other non-board resource.
    """
    with store.lock:
        projects = store.db.execute("SELECT id FROM projects ORDER BY rowid").fetchall()
        if len(projects) != 1:
            return False
        project_id = projects[0]["id"]
        if _already_marker(store, project_id):
            return False
        rows = store.db.execute(
            "SELECT kind, COUNT(*) AS count FROM resources WHERE project=? AND deleted=0 "
            "GROUP BY kind", (project_id,)).fetchall()
    kinds = {row["kind"]: row["count"] for row in rows}
    if set(kinds) - {"board"}:
        return False
    return kinds.get("board", 0) <= 1


def seed_example(data_dir_or_store, title=PROJECT_TITLE, *, force=False, now=None):
    """Seed the demo roster into the single project; idempotent and demo-marked.

    Returns a summary dict. A second call returns
    ``{"seeded": False, "already": True, "project_id": ...}`` and writes nothing.
    On a non-fresh store (one that already holds agents or other real rows) the
    seed raises ``ValueError`` unless ``force=True``. ``now`` pins the seed clock
    for deterministic tests instead of ``time.time()``.
    """
    store, owned = _resolve(data_dir_or_store)
    try:
        return _seed(store, title, force=force, stamp=now)
    finally:
        if owned is not None:
            owned.close()


_NON_FRESH_MESSAGE = (
    "Data directory already contains a non-fresh store; pass force=True "
    "(or --force on the CLI) to seed the example workspace anyway")


def _seed(store, title, *, force=False, stamp=None):
    with store.lock:
        project_row = store.db.execute("SELECT id FROM projects ORDER BY rowid LIMIT 1").fetchone()
        if project_row is None:
            raise ValueError("No workspace found in the data directory; run `hivemind init` first")
        project_id = project_row["id"]
        if _already_marker(store, project_id):
            return {"seeded": False, "already": True, "project_id": project_id}
        if not force and not is_fresh_store(store):
            raise ValueError(_NON_FRESH_MESSAGE)
        admin_row = store.db.execute(
            "SELECT * FROM principals WHERE role='admin' ORDER BY rowid LIMIT 1").fetchone()
    if admin_row is None:
        raise ValueError("No administrator principal found; run `hivemind init` first")
    admin = dict(admin_row)
    service = Service(store)
    stamp = time.time() if stamp is None else stamp

    with store.transaction():
        if _already_marker(store, project_id):
            return {"seeded": False, "already": True, "project_id": project_id}
        if not force and not is_fresh_store(store):
            raise ValueError(_NON_FRESH_MESSAGE)
        store.db.execute("UPDATE projects SET title=? WHERE id=?", (title, project_id))

        agents = {}
        for entry in ROSTER:
            created = service.agent(admin, m.AgentCreate(
                project_id=project_id, display_name=entry["name"], zone=entry["zone"],
                description=f"{entry['role']} -- example agent "
                            "(seeded demo data, not attested activity)."))
            row = store.raw(created["id"])
            body = json.loads(row["body"])
            body.update({"demo": True, "demo_note": DEMO_NOTE,
                         "base_color_token": entry["color"]})
            agents[entry["key"]] = store.save(
                "agent", project_id, row["owner"], body, expected=row["revision"])

        messages = []
        for sender, recipient, text, age in WORKFLOOR_MESSAGES:
            body = {
                "id": uid("wfmsg"), "project_id": project_id,
                "from": agents[sender]["id"],
                "to": agents[recipient]["id"] if recipient else None,
                "text": text, "created_at": _iso(stamp - age),
                "demo": True, "note": DEMO_NOTE,
            }
            messages.append(store.save("workfloor_message", project_id, admin["id"], body))

        tasks = {}
        for entry in ROSTER:
            if not entry.get("task"):
                continue
            tasks[entry["key"]] = service.create(admin, "task", {
                "project_id": project_id, "title": entry["task"],
                "description": f"Example task ({DEMO_NOTE})", "scope_ids": [],
                "routing": None, "status": "queued", "execution_history": [],
                "demo": True, "demo_note": DEMO_NOTE,
            })

        runs = {}
        for entry in ROSTER:
            if entry["state"] == "offline":
                continue
            task = tasks.get(entry["key"])
            started = service.start_run(admin, m.RunCreate(
                project_id=project_id, agent_id=agents[entry["key"]]["id"],
                task_id=task["id"] if task else None))
            row = store.raw(started["id"])
            body = json.loads(row["body"])
            body.update({"demo": True, "demo_note": DEMO_NOTE})
            if not entry.get("omit_last_seen"):
                body["last_seen_at"] = stamp
            if entry.get("run_status"):
                body["status"] = entry["run_status"]
                body["control_revision"] = int(body.get("control_revision") or 1) + 1
            if entry.get("summary"):
                body["summary"] = {"text": entry["summary"], "origin": "agent_reported"}
            if entry.get("heartbeat"):
                body["demo_heartbeat"] = entry["heartbeat"]
            if entry.get("heartbeat_offset"):
                body["last_seen_at"] = stamp - entry["heartbeat_offset"]
            if entry.get("last_seen_offset") is not None:
                body["last_seen_at"] = stamp - entry["last_seen_offset"]
            if entry.get("omit_last_seen"):
                body.pop("last_seen_at", None)
            runs[entry["key"]] = store.save(
                "run", project_id, row["owner"], body, expected=row["revision"])
            if task:
                task_row = store.raw(task["id"])
                task_body = json.loads(task_row["body"])
                task_body.update({
                    "status": "running",
                    "execution": {
                        "id": uid("execution"), "run_id": runs[entry["key"]]["id"],
                        "agent_id": runs[entry["key"]]["agent_id"], "started_at": now(),
                        "progress": entry["progress"],
                        "checkpoint": {
                            "id": uid("checkpoint"),
                            "summary": f"In progress: {entry['task']} ({DEMO_NOTE})",
                            "evidence_refs": [], "recorded_at": now(),
                        },
                    },
                })
                store.save("task", project_id, task_row["owner"], task_body,
                           expected=task_row["revision"])

        lease = service.acquire_nexus(admin, project_id, m.NexusRequest(
            agent_id=agents["nexus"]["id"], run_id=runs["nexus"]["id"],
            requested_ttl_seconds=REQUESTED_LEASE_SECONDS))
        lease_row = store.raw(lease["id"])
        lease_body = json.loads(lease_row["body"])
        lease_body.update({"demo": True, "demo_note": DEMO_NOTE,
                           "expires_at": stamp + LEASE_TTL_SECONDS})
        store.save("nexus_lease", project_id, lease_row["owner"], lease_body,
                   expected=lease_row["revision"])

        board_row = store.db.execute(
            "SELECT id FROM resources WHERE kind='board' AND project=? AND deleted=0 "
            "ORDER BY rowid LIMIT 1", (project_id,)).fetchone()
        if board_row is None:
            board_id = service.create(admin, "board", {
                "project_id": project_id, "title": "Main board", "demo": True,
                "demo_note": DEMO_NOTE})["id"]
        else:
            board_id = board_row["id"]
        posts = []
        for text in EXAMPLE_POSTS:
            post = service.board_post(admin, board_id, m.PostCreate(
                client_post_id=uid("client"), kind="status",
                content=m.Content(media_type="text/plain", text=text)))
            row = store.raw(post["id"])
            body = json.loads(row["body"])
            body.update({"demo": True, "demo_note": DEMO_NOTE})
            posts.append(store.save("board_post", project_id, row["owner"], body,
                                    expected=row["revision"]))

        counts = {"agents": len(agents), "runs": len(runs), "tasks": len(tasks),
                  "posts": len(posts), "leases": 1, "workfloor_messages": len(messages)}
        zone_counts = {}
        for entry in ROSTER:
            zone_counts[entry["zone"]] = zone_counts.get(entry["zone"], 0) + 1
        zones = {zone: zone_counts[zone] for zone in sorted(zone_counts)}
        marker = service.create(admin, "example_seed", {
            "project_id": project_id, "title": title, "seeded_at": now(),
            "demo": True, "demo_note": DEMO_NOTE, **counts, "zones": zones,
        })
        return {"seeded": True, "already": False, "project_id": project_id, "title": title,
                "marker_id": marker["id"], "resources": sum(counts.values()) + 1,
                **counts, "zones": zones}


def _store_of(target):
    store = getattr(target, "store", None)
    return target if store is None else store


def refresh_demo_heartbeats(store_or_service, now=None) -> dict:
    """Refresh demo-marked run heartbeats and active demo nexus leases.

    Only resources whose body has ``demo: true`` are ever modified. Runs without
    a numeric ``last_seen_at`` (the unknown presence pair) are skipped, so they
    stay unknown. The demo lease is extended only when fewer than 30 minutes of
    its hour remain. Refreshes are lightweight: no versions row and no
    embedding/graph jobs are created, while revisions and project seq still bump.
    A failure in one project is recorded in ``errors`` and never propagates, so
    the background worker loop keeps running.
    """
    store = _store_of(store_or_service)
    stamp = time.time() if now is None else now
    report = {"at": stamp, "projects": 0, "runs": 0, "leases": 0, "errors": {}}
    with store.lock:
        candidates = [row[0] for row in store.db.execute(
            "SELECT DISTINCT project FROM resources WHERE deleted=0 "
            "AND kind IN ('run','nexus_lease') AND json_valid(body) "
            "AND json_extract(body,'$.demo')=1").fetchall()]
    for project_id in candidates:
        try:
            runs_changed = leases_changed = 0
            with store.transaction():
                rows = store.db.execute(
                    "SELECT * FROM resources WHERE project=? AND deleted=0 "
                    "AND kind IN ('run','nexus_lease') AND json_valid(body) "
                    "AND json_extract(body,'$.demo')=1", (project_id,)).fetchall()
                for row in rows:
                    body = json.loads(row["body"])
                    if body.get("demo") is not True:
                        continue
                    changed = False
                    if row["kind"] == "run":
                        last_seen = body.get("last_seen_at")
                        if (isinstance(last_seen, (int, float))
                                and not isinstance(last_seen, bool) and math.isfinite(last_seen)):
                            target = (stamp - STALE_HEARTBEAT_AGE_SECONDS
                                      if body.get("demo_heartbeat") == "stale" else stamp)
                            if last_seen != target:
                                body["last_seen_at"] = target
                                changed = True
                                runs_changed += 1
                    elif row["kind"] == "nexus_lease" and body.get("state") == "active":
                        expires_at = body.get("expires_at")
                        fresh = (isinstance(expires_at, (int, float))
                                 and not isinstance(expires_at, bool)
                                 and math.isfinite(expires_at)
                                 and expires_at - stamp >= LEASE_REFRESH_MARGIN_SECONDS)
                        if not fresh:
                            desired = stamp + LEASE_TTL_SECONDS
                            if expires_at != desired:
                                body["expires_at"] = desired
                                changed = True
                                leases_changed += 1
                    if changed:
                        store.save(row["kind"], project_id, row["owner"], body,
                                   expected=row["revision"], history=False, index=False)
            report["projects"] += 1
            report["runs"] += runs_changed
            report["leases"] += leases_changed
        except Exception as error:
            report["errors"][project_id] = f"{type(error).__name__}: {error}"
            continue
    return report


def append_demo_chatter(store_or_service, *, script_index=0, now=None) -> dict:
    """Append one scripted demo chat message to each example-seeded project.

    Only projects that carry an ``example_seed`` marker are touched. The row is
    demo-marked, lightweight (no versions row, no embedding/graph jobs), and
    skipped when the scripted roster agents cannot be resolved. A failure in one
    project is recorded in ``errors`` and never propagates.
    """
    store = _store_of(store_or_service)
    stamp = time.time() if now is None else now
    sender_key, recipient_key, text = CHATTER_SCRIPT[script_index % len(CHATTER_SCRIPT)]
    report = {"at": stamp, "projects": 0, "appended": 0, "errors": {}}
    with store.lock:
        projects = [row[0] for row in store.db.execute(
            "SELECT DISTINCT project FROM resources WHERE kind='example_seed' AND deleted=0"
        ).fetchall()]
        admin = store.db.execute(
            "SELECT id FROM principals WHERE role='admin' ORDER BY rowid LIMIT 1").fetchone()
    if admin is None:
        return report
    sender_name = ROSTER_NAMES[sender_key]
    recipient_name = ROSTER_NAMES[recipient_key] if recipient_key else None
    for project_id in projects:
        try:
            with store.transaction():
                agent_ids = {}
                for row in store.db.execute(
                        "SELECT body FROM resources WHERE kind='agent' AND project=? AND deleted=0",
                        (project_id,)).fetchall():
                    body = json.loads(row["body"])
                    agent_ids[body.get("display_name")] = body.get("id")
                sender = agent_ids.get(sender_name)
                recipient = agent_ids.get(recipient_name) if recipient_name else None
                if not sender or (recipient_name and not recipient):
                    continue
                store.save("workfloor_message", project_id, admin["id"], {
                    "id": uid("wfmsg"), "project_id": project_id, "from": sender,
                    "to": recipient, "text": text, "created_at": _iso(stamp),
                    "demo": True, "note": DEMO_NOTE,
                }, history=False, index=False)
            report["projects"] += 1
            report["appended"] += 1
        except Exception as error:
            report["errors"][project_id] = f"{type(error).__name__}: {error}"
    return report


def _admin_principal(store, project_id):
    """Return the example workspace admin principal (project-local, then global)."""
    row = store.db.execute(
        "SELECT * FROM principals WHERE role='admin' AND project=? ORDER BY rowid LIMIT 1",
        (project_id,)).fetchone()
    if row is None:
        row = store.db.execute(
            "SELECT * FROM principals WHERE role='admin' ORDER BY rowid LIMIT 1").fetchone()
    return dict(row) if row is not None else None


def _ephemeral_agents(store, project_id):
    """Live loop-created demo agents in one project, newest first."""
    rows = store.db.execute(
        "SELECT * FROM resources WHERE kind='agent' AND project=? AND deleted=0 "
        "AND json_valid(body) AND json_extract(body,'$.demo')=1 "
        "AND json_extract(body,'$.demo_ephemeral')=1 "
        "ORDER BY seq DESC, id DESC", (project_id,)).fetchall()
    return [dict(row) for row in rows]


def _next_persona_index(store, project_id):
    """Rotate personas from the newest live or tombstoned ephemeral run row."""
    row = store.db.execute(
        "SELECT body FROM resources WHERE kind='run' AND project=? AND deleted=0 "
        "AND json_valid(body) AND json_extract(body,'$.demo')=1 "
        "AND json_extract(body,'$.demo_ephemeral')=1 "
        "ORDER BY seq DESC, rowid DESC LIMIT 1", (project_id,)).fetchone()
    if row is not None:
        try:
            body = json.loads(row["body"])
        except ValueError:
            body = {}
        index = body.get("demo_persona_index")
        if isinstance(index, int) and not isinstance(index, bool) and index >= 0:
            return (index + 1) % len(ROSTER_PERSONAS)
    return 0


def _prune_ephemeral_demo(store, project_id):
    """Remove loop-created rows older than the bounded recent-cycle window.

    Caller holds a store transaction. Only ids reachable from ephemeral demo run
    rows (the run itself and its agent, state history, audit, deletion marker,
    principals/sessions, jobs and versions) are ever touched.
    """
    runs = store.db.execute(
        "SELECT id, body FROM resources WHERE kind='run' AND project=? AND deleted=0 "
        "AND json_valid(body) AND json_extract(body,'$.demo')=1 "
        "AND json_extract(body,'$.demo_ephemeral')=1 "
        "ORDER BY seq DESC, rowid DESC", (project_id,)).fetchall()
    live_ids = {row["id"] for row in _ephemeral_agents(store, project_id)}
    kept = 0
    dropped_runs = []
    agent_ids: set[str] = set()
    for row in runs:
        try:
            body = json.loads(row["body"])
        except ValueError:
            body = {}
        raw_agent_id = body.get("agent_id")
        agent_id = raw_agent_id if isinstance(raw_agent_id, str) else None
        agent_row = store.db.execute(
            "SELECT deleted, body FROM resources WHERE id=? AND kind='agent'",
            (agent_id,)).fetchone() if agent_id else None
        if agent_id in live_ids:
            kept += 1
            continue
        if agent_id is None or agent_row is None:
            # Orphan ephemeral run with no agent row at all: always clean it up.
            dropped_runs.append(row["id"])
            continue
        if kept < MAX_EPHEMERAL_CYCLES:
            kept += 1
            continue
        dropped_runs.append(row["id"])
        if agent_row["deleted"] == 1:
            agent_ids.add(agent_id)
        else:
            try:
                agent_body = json.loads(agent_row["body"])
            except ValueError:
                agent_body = {}
            if (agent_body.get("demo") is True
                    and agent_body.get("demo_ephemeral") is True):
                agent_ids.add(agent_id)
    if not dropped_runs:
        return 0
    run_ids = set(dropped_runs)
    ids = sorted(run_ids | agent_ids)
    if ids:
        marks = ",".join("?" * len(ids))
        params = tuple(ids)
        store.db.execute(f"DELETE FROM versions WHERE id IN ({marks})", params)
        store.db.execute(f"DELETE FROM lexical WHERE id IN ({marks})", params)
        store.db.execute(f"DELETE FROM jobs WHERE resource IN ({marks})", params)
        store.db.execute(f"DELETE FROM audit WHERE resource IN ({marks})", params)
        store.db.execute(
            f"DELETE FROM relations WHERE source IN ({marks}) OR target IN ({marks})",
            params + params)
        store.db.execute(f"DELETE FROM run_task_access WHERE run IN ({marks})", params)
        store.db.execute(f"DELETE FROM conversation_reads WHERE message IN ({marks})", params)
        store.db.execute(f"DELETE FROM resources WHERE id IN ({marks})", params)
    if agent_ids:
        agent_list = sorted(agent_ids)
        marks = ",".join("?" * len(agent_list))
        store.db.execute(
            f"DELETE FROM agent_state_history WHERE project=? AND agent IN ({marks})",
            (project_id, *agent_list))
        marker_ids = sorted({"agentdeletion-" + agent_id for agent_id in agent_list})
        marker_marks = ",".join("?" * len(marker_ids))
        store.db.execute(
            f"DELETE FROM resources WHERE kind='agent_deletion' AND project=? "
            f"AND id IN ({marker_marks})", (project_id, *marker_ids))
        store.db.execute(
            f"DELETE FROM resources WHERE kind='agent_deletion' AND project=? "
            f"AND json_valid(body) AND json_extract(body,'$.agent_id') IN ({marks})",
            (project_id, *agent_list))
        principals = [row["id"] for row in store.db.execute(
            f"SELECT id FROM principals WHERE agent IN ({marks})",
            tuple(agent_list)).fetchall()]
        if principals:
            pmarks = ",".join("?" * len(principals))
            store.db.execute(f"DELETE FROM sessions WHERE principal IN ({pmarks})",
                             tuple(principals))
            has_credentials = store.db.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND "
                "name='credential_records'").fetchone() is not None
            if has_credentials:
                store.db.execute(
                    f"DELETE FROM credential_records WHERE principal IN ({pmarks})",
                    tuple(principals))
            store.db.execute(f"DELETE FROM commands WHERE principal IN ({pmarks})",
                             tuple(principals))
            store.db.execute(f"DELETE FROM principals WHERE id IN ({pmarks})",
                             tuple(principals))
    return len(dropped_runs)


def step_demo_roster(store_or_service, *, now=None) -> dict:
    """Run one add-or-delete roster tick for each example-seeded project.

    The decision is derived from live ephemeral agent rows (``demo_ephemeral``)
    rather than an in-memory counter: any live ephemeral agent is deleted through
    the administrator deletion path, otherwise a new persona is added. Failures
    are recorded per project; nothing raises out of this function.
    """
    from .workfloor_state import request_agent_delete

    store = _store_of(store_or_service)
    service = store_or_service if isinstance(store_or_service, Service) else Service(store)
    stamp = time.time() if now is None else now
    report = {"at": stamp, "projects": 0, "added": 0, "deleted": 0,
              "action": "none", "agent_id": None, "agent_name": None, "errors": {}}
    with store.lock:
        projects = [row[0] for row in store.db.execute(
            "SELECT DISTINCT project FROM resources WHERE kind='example_seed' AND deleted=0"
        ).fetchall()]
    actions = []
    for project_id in projects:
        try:
            with store.lock:
                admin = _admin_principal(store, project_id)
                live = _ephemeral_agents(store, project_id)
            if admin is None:
                raise RuntimeError("no administrator principal found")
            if live:
                last = None
                for row in live:
                    try:
                        body = json.loads(row["body"])
                    except ValueError:
                        body = {}
                    payload, status = request_agent_delete(
                        service, admin, row["id"], row["revision"])
                    if status != 200 or not payload.get("deleted") or payload.get("pending"):
                        raise RuntimeError(
                            "demo agent deletion was not immediate: "
                            f"status={status} result={payload.get('status')}")
                    last = (row["id"], body.get("display_name"))
                with store.transaction():
                    _prune_ephemeral_demo(store, project_id)
                report["deleted"] += len(live)
                report["projects"] += 1
                if last is not None:
                    report["agent_id"], report["agent_name"] = last
                actions.append("deleted")
                continue
            with store.transaction():
                if _ephemeral_agents(store, project_id):
                    continue
                index = _next_persona_index(store, project_id)
                persona = ROSTER_PERSONAS[index % len(ROSTER_PERSONAS)]
                saved = store.save("agent", project_id, admin["id"], {
                    "id": uid("agent"), "project_id": project_id,
                    "display_name": persona["name"],
                    "description": (f"{persona['role']} -- example demo visitor "
                                    "(seeded demo data, not attested activity)"),
                    "runtime": "generic", "capabilities": None,
                    "supported_actions": [], "scope_permit_enforcement": False,
                    "zone": persona["zone"], "base_color_token": persona["color"],
                    "created_at": _iso(stamp),
                    "demo": True, "demo_note": DEMO_NOTE,
                    "demo_ephemeral": True, "demo_persona_index": index,
                }, history=False, index=False)
                store.save("run", project_id, admin["id"], {
                    "id": uid("run"), "project_id": project_id,
                    "agent_id": saved["id"], "workspace_id": None, "task_id": None,
                    "purpose": None, "runtime": None, "status": "completed",
                    "last_seen_at": stamp,
                    "capture_health": {"state": "unknown"}, "tools": {}, "files": {},
                    "summary": None, "source_highwater": {}, "control_revision": 1,
                    "created_at": _iso(stamp),
                    "demo": True, "demo_note": DEMO_NOTE,
                    "demo_ephemeral": True, "demo_persona_index": index,
                }, history=False, index=False)
                _prune_ephemeral_demo(store, project_id)
            report["added"] += 1
            report["projects"] += 1
            report["agent_id"] = saved["id"]
            report["agent_name"] = persona["name"]
            actions.append("added")
        except Exception as error:
            report["errors"][project_id] = f"{type(error).__name__}: {error}"
            continue
    if actions:
        report["action"] = actions[-1]
    return report


class ExampleWorkspaceAutomation:
    """Periodic demo heartbeat refresher (~10s), chat (~12s) and roster loop (~8s)."""

    def __init__(self, app, service, *, enabled=True,
                 interval_seconds=HEARTBEAT_INTERVAL_SECONDS,
                 roster_interval_seconds=ROSTER_INTERVAL_SECONDS):
        for name, value in (("interval_seconds", interval_seconds),
                            ("roster_interval_seconds", roster_interval_seconds)):
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise ValueError(f"{name} must be a finite number")
            if not 1 <= value <= 3600:
                raise ValueError(f"{name} must be within 1..3600")
        self.app, self.service, self.store = app, service, service.store
        self.enabled = bool(enabled)
        self.interval_seconds = interval_seconds
        self.roster_interval_seconds = roster_interval_seconds
        self._next_tick = 0.0
        self._next_chatter = 0.0
        self._next_roster = time.monotonic() + roster_interval_seconds
        self._chatter_index = 0
        self._chatter_total = 0
        self.last_run = None
        self.last_error = None

    def scheduled_tick(self):
        if not self.enabled:
            return None
        moment = time.monotonic()
        heartbeat_due = moment >= self._next_tick
        chatter_due = moment >= self._next_chatter
        roster_due = moment >= self._next_roster
        if not heartbeat_due and not chatter_due and not roster_due:
            return None
        try:
            report = (refresh_demo_heartbeats(self.service) if heartbeat_due else {
                "at": time.time(), "projects": 0, "runs": 0, "leases": 0, "errors": {}})
            report["roster_action"] = "none"
            report["roster_agent_id"] = None
            report["roster_agent_name"] = None
            if heartbeat_due:
                self._next_tick = moment + self.interval_seconds
            if roster_due:
                roster = step_demo_roster(self.service)
                report["errors"].update(roster["errors"])
                report["roster_action"] = roster["action"]
                report["roster_agent_id"] = roster["agent_id"]
                report["roster_agent_name"] = roster["agent_name"]
                report["roster_projects"] = roster["projects"]
                report["roster_added"] = roster["added"]
                report["roster_deleted"] = roster["deleted"]
                self._next_roster = moment + self.roster_interval_seconds
            appended = 0
            if chatter_due:
                chatter = append_demo_chatter(self.service, script_index=self._chatter_index)
                appended = chatter["appended"]
                report["errors"].update(chatter["errors"])
                report["chatter_projects"] = chatter["projects"]
                self._chatter_index += 1
                self._chatter_total += appended
                self._next_chatter = moment + CHATTER_INTERVAL_SECONDS
            report["chatter_appended"] = appended
            report["chatter_total"] = self._chatter_total
            self.last_run = report
            self.last_error = ("; ".join(f"{key}: {value}"
                                         for key, value in report["errors"].items()) or None)
        except Exception as error:
            self.last_error = f"{type(error).__name__}: {error}"
        return self.last_run


def install(app, service, principal, command, envelope, *, enabled=True,
            interval_seconds=HEARTBEAT_INTERVAL_SECONDS, **_options):
    """Install the demo heartbeat refresher as a background automation."""
    automation = ExampleWorkspaceAutomation(
        app, service, enabled=enabled, interval_seconds=interval_seconds)
    app.state.example_workspace = automation
    return {"endpoints": [], "models": []}
