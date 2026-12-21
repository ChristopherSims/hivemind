"""Authorized, bounded live studio aggregate: evidence discipline and no drift."""

import json

from hivemind.storage import now, uid


def _event(world, agent, run, sequence, suffix="tool.started", data=None, source="studio-source"):
    return {"event_id": uid("evt"), "type": "hivemind.context." + suffix,
            "agent_id": agent["id"], "run_id": run["id"], "project_id": world.project,
            "occurred_at": now(),
            "source": {"source_id": source, "kind": "runtime_hook", "sequence": sequence,
                       "attribution": "confirmed"},
            "data": data or {"call_id": "call-1", "name": "apply_patch"}}


def _studio(world, token=None, **params):
    query = "".join(f"&{key}={value}" for key, value in params.items())
    return world.call("GET", f"projects/{world.project}/agent-studio?x=1{query}", token=token)


def test_studio_requires_authentication(world):
    response = world.client.get(f"/v1/projects/{world.project}/agent-studio")
    assert response.status_code == 401


def test_studio_reports_presence_only_from_heartbeats(world):
    agent = world.agent("Studio worker")
    token = world.credential(agent)
    run = world.run(agent, token)
    snapshot = _studio(world)
    entry = next(item for item in snapshot["agents"] if item["id"] == agent["id"])
    assert entry["presence"] == "online"
    assert entry["run_id"] == run["id"]
    assert entry["run_status"] == "running"
    assert snapshot["counts"]["online_agents"] >= 1
    assert snapshot["presence_basis"] == "last_seen_at_heartbeats"
    assert snapshot["honesty"]["presence_is_attestation"] is False

    store = world.app.state.store
    with store.transaction():
        body = store.raw(run["id"], "run")
        body = json.loads(body["body"])
        body["last_seen_at"] = 0
        store.db.execute("UPDATE resources SET body=? WHERE id=?",
                         (json.dumps(body), run["id"]))
    stale = _studio(world)
    entry = next(item for item in stale["agents"] if item["id"] == agent["id"])
    # A stale heartbeat is never promoted to "online" or "working".
    assert entry["presence"] == "offline"


def test_studio_reports_structural_activity_and_observed_edits(world):
    agent = world.agent("Studio editor")
    token = world.credential(agent)
    run = world.run(agent, token)
    accepted = world.call("POST", "events:batch", {"events": [
        _event(world, agent, run, 0, "tool.started", {"call_id": "call-1", "name": "apply_patch"}),
        _event(world, agent, run, 1, "file.changed",
               {"path": "src/studio.ts", "change": "modified"}),
        _event(world, agent, run, 2, "tool.progressed",
               {"call_id": "call-1", "detail": "Patching the studio surface"}),
    ]}, token)
    assert all(item["accepted"] for item in accepted)

    snapshot = _studio(world)
    entry = next(item for item in snapshot["agents"] if item["id"] == agent["id"])
    assert [tool["name"] for tool in entry["tools"]] == ["apply_patch"]
    assert entry["tools"][0]["state"] == "active"
    assert entry["current_tool"]["detail"] == "Patching the studio surface"
    assert entry["recent_edits"][0]["path"] == "src/studio.ts"
    assert entry["recent_edits"][0]["change"] == "modified"
    assert entry["recent_edits"][0]["at"]
    assert any(item["kind"] == "file.changed" for item in snapshot["recent_activity"])
    assert any(item["label"] == "Edited src/studio.ts" for item in snapshot["recent_activity"])
    assert snapshot["recent_edits"][0]["path"] == "src/studio.ts"


def test_studio_hides_private_tasks_and_events_of_unreadable_runs(world):
    author, reader = world.agent("Owner"), world.agent("Reader")
    reader_token = world.credential(reader)
    run = world.run(author)
    world.call("POST", "events:batch", {"events": [
        _event(world, author, run, 0, "agent.status_reported",
               {"text": "PRIVATE STATUS"})]}, world.credential(author))
    task = world.call("POST", "tasks", {"project_id": world.project, "title": "PRIVATE TASK"})

    store = world.app.state.store
    with store.transaction():
        store.db.execute("UPDATE resources SET private_agent=? WHERE id=?",
                         (author["id"], run["id"]))
        store.db.execute("UPDATE resources SET private_agent=? WHERE id=?",
                         (author["id"], task["id"]))

    hidden = _studio(world, token=reader_token)
    payload = json.dumps(hidden)
    assert "PRIVATE STATUS" not in payload
    assert "PRIVATE TASK" not in payload
    assert hidden["agents"] and all(item["run_id"] != run["id"] for item in hidden["agents"])


def test_studio_assignments_are_bounded_and_never_imply_progress(world):
    task = world.call("POST", "tasks", {"project_id": world.project, "title": "Wire the studio"})
    snapshot = _studio(world)
    assignment = next(item for item in snapshot["assignments"] if item["task_id"] == task["id"])
    assert assignment["title"] == "Wire the studio"
    assert assignment["status"] == "queued"
    assert assignment["progress"] is None
    assert assignment["progress_basis"] == "agent_self_report"
    assert assignment["agent_id"] is None or isinstance(assignment["agent_id"], str)
    assert snapshot["limits"]["tasks"] >= 1
    assert snapshot["truncated"]["tasks"] is False


def test_studio_carries_no_preview_location_and_proves_none(world):
    """The preview is operator-side only: the server stores and returns no URL."""
    snapshot = _studio(world)
    assert snapshot["preview"]["mode"] == "operator_configured_client_side"
    assert snapshot["preview"]["authority"] == "none"
    payload = json.dumps(snapshot)
    for marker in ("http://", "https://", "localhost"):
        assert marker not in payload
    assert snapshot["honesty"]["preview_content_is_untrusted"] is True


def test_studio_binds_the_snapshot_cursor_and_is_read_only(world):
    first = _studio(world)
    assert len(first["snapshot_cursor"]) == 64
    same = _studio(world, snapshot_cursor=first["snapshot_cursor"])
    assert same["snapshot_cursor"] == first["snapshot_cursor"]
    world.call("GET", f"projects/{world.project}/agent-studio"
                      f"?snapshot_cursor={'0' * 64}", status=409)
    # Read-only: an authorized read creates no resource, event, or job rows.
    store = world.app.state.store
    before = store.db.execute("SELECT COUNT(*) FROM resources").fetchone()[0]
    events_before = store.db.execute("SELECT COUNT(*) FROM events").fetchone()[0]
    _studio(world)
    assert store.db.execute("SELECT COUNT(*) FROM resources").fetchone()[0] == before
    assert store.db.execute("SELECT COUNT(*) FROM events").fetchone()[0] == events_before


def test_studio_is_discovered_and_mounted_as_an_ui_route(tmp_path):
    from hivemind.api import create_app
    from hivemind.cli import initialize

    initialize(tmp_path)
    app = create_app(tmp_path, workers=False, enable_ui=True)
    capabilities = app.state.agent_studio
    assert capabilities == {"available": True}
    paths = {route.path for route in app.routes if "GET" in getattr(route, "methods", ())}
    assert "/v1/projects/{project_id}/agent-studio" in paths
    assert "/projects/{project_id}/studio" in paths


def test_capture_health_is_measured_and_never_promoted_from_silence(world):
    """Presence and capture are separate measurements; an online run is not healthy."""
    agent = world.agent("Recorder")
    token = world.credential(agent)
    world.run(agent, token)
    studio = world.call("GET", f"projects/{world.project}/agent-studio", token=token)
    row = next(item for item in studio["agents"] if item["id"] == agent["id"])
    # A run that never heartbeated a capture state reads unmeasured, not healthy.
    assert row["capture_health"] == {"state": "unknown", "quarantined_event_count": None,
                                     "missing_sources": 0, "reason": None}
    assert studio["capture_counts"] == {"healthy": 0, "gaps": 0, "unknown": 1, "no_run": 0}
    assert studio["honesty"]["capture_health_is_measured"] is True


def test_recorded_capture_gaps_carry_their_detail(world):
    agent = world.agent("Recorder")
    token = world.credential(agent)
    run = world.run(agent, token)
    world.call("POST", "runs/" + run["id"] + "/heartbeat", {
        "capture_health": {"state": "gaps", "quarantined_event_count": 3,
            "missing_source_sequences": [{"source_id": "s1", "from": 4, "to": 6}]}}, token)
    studio = world.call("GET", f"projects/{world.project}/agent-studio", token=token)
    row = next(item for item in studio["agents"] if item["id"] == agent["id"])
    assert row["capture_health"]["state"] == "gaps"
    assert row["capture_health"]["missing_sources"] == 1
    assert row["capture_health"]["quarantined_event_count"] == 3
    assert row["capture_health"]["reason"] == "missing_source_sequences"
    assert studio["capture_counts"]["gaps"] == 1
    assert studio["capture_counts"]["healthy"] == 0


def test_capture_tally_counts_only_agents_with_a_run(world):
    """The strip renders no capture chip without a run, so the tally must not count one.

    An idle agent would otherwise inflate "capture unmeasured" with nothing on screen
    to explain it. Those agents are reported separately as `no_run`.
    """
    world.agent("Idle")
    worker = world.agent("Worker")
    token = world.credential(worker)
    world.run(worker, token)
    studio = world.call("GET", f"projects/{world.project}/agent-studio", token=token)
    assert studio["capture_counts"]["no_run"] >= 1
    for item in studio["agents"]:
        if not item["run_id"]:
            assert item["capture_health"]["state"] == "unknown"
    with_run = [item for item in studio["agents"] if item["run_id"]]
    unknown_with_run = sum(1 for item in with_run
                           if item["capture_health"]["state"] == "unknown")
    assert studio["capture_counts"]["unknown"] == unknown_with_run


def _zone_of(world, agent_id):
    snapshot = _studio(world)
    return next(item for item in snapshot["agents"] if item["id"] == agent_id)


def test_studio_projects_agent_runtime_for_computer_use_agents(world):
    plain = world.agent("Plain worker")
    plain_entry = _zone_of(world, plain["id"])
    assert plain_entry["runtime"] == "generic"
    assert plain_entry["runtime_binding"] is None
    agent = world.call("POST", "agents", {
        "project_id": world.project, "display_name": "Ada",
        "description": "Backend Engineer · NOCA computer-use agent for the task queue",
        "runtime": "noca", "zone": "NOCA"})
    entry = _zone_of(world, agent["id"])
    assert entry["runtime"] == "noca"
    assert entry["runtime_binding"] is None


def test_studio_reports_agent_zone_and_absent_zone_is_none(world):
    zoned = world.call("POST", "agents", {
        "project_id": world.project, "display_name": "Zoned worker", "zone": "  Build  "})
    plain = world.agent("Plain worker")
    assert _zone_of(world, zoned["id"])["zone"] == "Build"
    assert _zone_of(world, plain["id"])["zone"] is None

    blank = world.call("POST", "agents", {
        "project_id": world.project, "display_name": "Blank zone", "zone": "   "})
    assert _zone_of(world, blank["id"])["zone"] is None


def test_agent_update_preserves_or_changes_zone_only_when_sent(world):
    agent = world.call("POST", "agents", {
        "project_id": world.project, "display_name": "Zoned worker", "zone": "Build"})
    updated = world.call("PATCH", "agents/" + agent["id"], {
        "expected_revision": agent["revision"], "display_name": "Renamed worker",
        "description": "No zone field in body"})
    assert updated["display_name"] == "Renamed worker"
    assert updated["zone"] == "Build"
    assert _zone_of(world, agent["id"])["zone"] == "Build"

    moved = world.call("PATCH", "agents/" + agent["id"], {
        "expected_revision": updated["revision"], "display_name": "Renamed worker",
        "description": "Moved", "zone": " Review "})
    assert moved["zone"] == "Review"
    assert _zone_of(world, agent["id"])["zone"] == "Review"

    cleared = world.call("PATCH", "agents/" + agent["id"], {
        "expected_revision": moved["revision"], "display_name": "Renamed worker",
        "description": "Cleared", "zone": ""})
    assert cleared["zone"] is None
    assert _zone_of(world, agent["id"])["zone"] is None


def test_agent_zone_is_bounded_and_strict(world):
    world.call("POST", "agents", {
        "project_id": world.project, "display_name": "Too long", "zone": "x" * 65}, status=422)
    agent = world.agent("Boundary")
    world.call("PATCH", "agents/" + agent["id"], {
        "expected_revision": agent["revision"], "display_name": "Boundary",
        "description": "", "zone": "x" * 65}, status=422)
