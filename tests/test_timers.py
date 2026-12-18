"""Scheduled timer capability tests: schedule math, CRUD, auth, manual fire and automation."""
import json

from hivemind import timers
from hivemind.storage import Problem, digest, uid


def test_next_fire_slots_are_strictly_future_and_skip_missed_slots():
    anchor = 1_700_000_000.0  # 2023-11-14T22:13:20Z
    # Before the anchor the first slot is the anchor itself.
    assert timers.next_fire_after(anchor, 15, anchor - 10) == anchor
    # Exactly at a slot returns the NEXT slot, never the current one.
    assert timers.next_fire_after(anchor, 15, anchor) == anchor + 900
    assert timers.next_fire_after(anchor, 15, anchor + 899) == anchor + 900
    assert timers.next_fire_after(anchor, 15, anchor + 900) == anchor + 1800
    # Downtime of three and a half intervals advances to the next future slot, no burst catch-up.
    assert timers.next_fire_after(anchor, 15, anchor + 3150) == anchor + 3600
    assert timers.next_fire_after(anchor, 60, anchor + 0.5) == anchor + 3600
    iso = timers._epoch_iso(timers.next_fire_after(anchor, 15, anchor + 100))
    assert iso.endswith("Z") and iso == "2023-11-14T22:28:20Z"


def test_presets_are_unique_and_bounded():
    ids = [preset["id"] for preset in timers.TIMER_PRESETS]
    assert len(ids) == len(set(ids)) == 4
    assert "standup-nudge" in ids and "status-checkin" in ids
    for preset in timers.TIMER_PRESETS:
        assert set(preset) == {"id", "label", "description", "title", "interval_minutes", "instructions"}
        assert 1 <= preset["interval_minutes"] <= timers.MAX_INTERVAL_MINUTES
        assert 1 <= len(preset["title"]) <= timers.MAX_TITLE
        assert 1 <= len(preset["instructions"]) <= timers.MAX_MARKDOWN


def test_models_validate_targets_interval_and_anchor():
    all_timer = timers.TimerCreate(title="  Pulse  ", instructions="line1\r\nline2\r\n",
                                   target_mode="all", interval_minutes=60)
    assert all_timer.title == "Pulse"
    assert all_timer.instructions == "line1\nline2"
    assert all_timer.agent_ids == [] and all_timer.enabled is True
    targeted = timers.TimerCreate(title="T", instructions="Body", target_mode="agents",
                                  agent_ids=["agent_a", "agent_b"])
    assert targeted.agent_ids == ["agent_a", "agent_b"]
    bad_payloads = [
        {"title": "", "instructions": "x"},
        {"title": "T", "instructions": ""},
        {"title": "T", "instructions": "x", "interval_minutes": 0},
        {"title": "T", "instructions": "x", "interval_minutes": 43201},
        {"title": "T", "instructions": "x", "target_mode": "agents", "agent_ids": []},
        {"title": "T", "instructions": "x", "target_mode": "all", "agent_ids": ["agent_a"]},
        {"title": "T", "instructions": "x", "target_mode": "agents", "agent_ids": ["a", "a"]},
        {"title": "T", "instructions": "x", "anchor_at": "not-a-time"},
        {"title": "T", "instructions": "x", "anchor_at": "2024-13-45T00:00:00Z"},
        {"title": "T", "instructions": "x", "anchor_at": "9999-12-31T23:59:59Z"},
        {"title": "T", "instructions": "x", "anchor_at": "1960-01-01T00:00:00Z"},
        {"title": "T" * 201, "instructions": "x"},
        {"title": "T", "instructions": "x" * 8001},
        {"title": "T", "instructions": "x", "target_mode": "agents",
         "agent_ids": [f"a{i}" for i in range(65)]},
    ]
    for payload in bad_payloads:
        try:
            timers.TimerCreate(**payload)
        except Exception:
            continue
        raise AssertionError(f"accepted invalid TimerCreate: {payload}")
    valid_anchor = timers.TimerCreate(title="T", instructions="x", anchor_at="2026-01-01T00:00:00Z")
    assert valid_anchor.anchor_at == "2026-01-01T00:00:00Z"


def test_fire_view_and_target_resolution_are_honest():
    agents = [
        {"id": "agent_b", "display_name": "Bram", "zone": "Build"},
        {"id": "agent_a", "display_name": "Ada", "zone": "Build"},
        {"id": "agent_e", "display_name": "Nova", "demo_ephemeral": True},
        {"id": "agent_c", "display_name": "Cleo"},
    ]
    all_targets, skipped = timers.resolve_targets(
        {"target_mode": "all", "agent_ids": []}, agents)
    assert [a["id"] for a in all_targets] == ["agent_a", "agent_b", "agent_c"]
    assert skipped == []
    picked, skipped = timers.resolve_targets(
        {"target_mode": "agents", "agent_ids": ["agent_b", "agent_gone", "agent_a"]}, agents)
    assert [a["id"] for a in picked] == ["agent_b", "agent_a"]
    assert skipped == [{"agent_id": "agent_gone", "reason": "unavailable"}]
    assert timers.resolve_targets({"target_mode": "all", "agent_ids": []}, [agents[2]]) == ([], [])


def test_resolve_targets_all_mode_caps_sorted_targets_at_max_targets():
    agents: list[dict] = [{"id": f"agent_{index:03d}", "display_name": f"Agent {index:03d}"}
                          for index in range(timers.MAX_TARGETS + 5)]
    agents.append({"id": "agent_ephemeral", "display_name": "Nova",
                   "demo_ephemeral": True})
    targets, skipped = timers.resolve_targets({"target_mode": "all", "agent_ids": []}, agents)
    assert len(targets) == timers.MAX_TARGETS
    assert [agent["id"] for agent in targets] == [
        f"agent_{index:03d}" for index in range(timers.MAX_TARGETS)]
    assert skipped == []
    # Explicit agents mode stays order-preserving and is bounded by the model, not this helper.
    explicit_ids = [f"agent_{index:03d}" for index in range(timers.MAX_TARGETS + 5)]
    picked, skipped = timers.resolve_targets(
        {"target_mode": "agents", "agent_ids": explicit_ids}, agents)
    assert [agent["id"] for agent in picked] == explicit_ids
    assert skipped == []


def _foreign_project_agent(world):
    other = uid("project")
    store = world.app.state.store
    with store.transaction():
        store.db.execute("INSERT INTO projects(id, title) VALUES(?, ?)", (other, "Other"))
    return world.call("POST", "agents", {"project_id": other, "display_name": "Foreign"})


def test_timers_require_authentication(world):
    response = world.client.get(f"/v1/projects/{world.project}/timers")
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "authentication_required"


def test_timer_create_read_edit_pause_delete_and_replay(world, monkeypatch):
    clock = {"now": 1_700_000_000.0}
    monkeypatch.setattr(timers, "_now", lambda: clock["now"])
    payload = world.call("GET", f"projects/{world.project}/timers")
    assert payload["timers"] == [] and payload["fires"] == []
    assert payload["presets"][0]["id"] == "status-checkin"
    assert payload["limits"]["interval_minutes"] == {"min": 1, "max": 43200}
    assert payload["limits"]["timers"] == 50 and payload["limits"]["fires"] == 20
    assert payload["truncated"] is False and payload["fires_truncated"] is False
    ada = world.agent("Ada")
    body = {
        "title": "Status check-in", "instructions": "Report progress.",
        "interval_minutes": 15, "anchor_at": "2023-11-14T22:13:20Z",
        "target_mode": "agents", "agent_ids": [ada["id"]]}
    created = world.call("POST", f"projects/{world.project}/timers", body, key="timer-create-1")
    assert created["id"].startswith("timer_")
    assert created["revision"] == 1
    assert created["enabled"] is True and created["target_mode"] == "agents"
    assert created["agent_ids"] == [ada["id"]]
    assert created["next_fire_at"] == "2023-11-14T22:28:20Z"  # slot strictly after _now
    assert created["owner"] == {"kind": "operator"}
    assert "owner_principal_id" not in created
    assert created["last_fire"] is None and created["last_fired_at"] is None
    assert created["can_manage"] is True and created["can_delete"] is True
    replay = world.call("POST", f"projects/{world.project}/timers", body, key="timer-create-1")
    assert replay == created
    listed = world.call("GET", f"projects/{world.project}/timers")
    assert [item["id"] for item in listed["timers"]] == [created["id"]]
    assert listed["agents"] == [{"id": ada["id"], "display_name": "Ada", "zone": None}]
    # Omitted fields keep values; interval change recomputes next_fire_at.
    edited = world.call("PATCH", f"timers/{created['id']}", {
        "expected_revision": 1, "title": "Daily status", "interval_minutes": 60})
    assert edited["title"] == "Daily status" and edited["interval_minutes"] == 60
    assert edited["instructions"] == "Report progress."
    assert edited["next_fire_at"] == "2023-11-14T23:13:20Z"
    paused = world.call("PATCH", f"timers/{created['id']}",
                        {"expected_revision": 2, "enabled": False})
    assert paused["enabled"] is False and paused["next_fire_at"] == edited["next_fire_at"]
    clock["now"] = 1_700_003_600.0  # exactly at the next stored slot
    resumed = world.call("PATCH", f"timers/{created['id']}",
                         {"expected_revision": 3, "enabled": True})
    assert resumed["enabled"] is True and resumed["next_fire_at"] > paused["next_fire_at"]
    assert resumed["next_fire_at"] == "2023-11-15T00:13:20Z"
    # Stale revisions 412; explicit null scalars and bad schedules 422.
    stale = world.call("PATCH", f"timers/{created['id']}",
                       {"expected_revision": 1, "title": "x"}, status=412)
    assert stale["error"]["code"] == "revision_conflict"
    world.call("PATCH", f"timers/{created['id']}", {"expected_revision": 4, "title": None},
               status=422)
    world.call("PATCH", f"timers/{created['id']}",
               {"expected_revision": 4, "interval_minutes": 0}, status=422)
    # Switching target modes validates agent_ids.
    world.call("PATCH", f"timers/{created['id']}", {"expected_revision": 4, "target_mode": "all"},
               status=200)
    switched = world.call("PATCH", f"timers/{created['id']}",
                          {"expected_revision": 5, "target_mode": "agents"}, status=422)
    assert switched["error"]["code"] == "invalid_request"
    deleted = world.call("DELETE", f"timers/{created['id']}", {"expected_revision": 5}, status=200)
    assert deleted == {"id": created["id"], "deleted": True}
    world.call("DELETE", f"timers/{created['id']}", {"expected_revision": 5}, status=404)
    listed = world.call("GET", f"projects/{world.project}/timers")
    assert listed["timers"] == []
    # Replaying the create key after deletion is revalidated, never served stale.
    world.call("POST", f"projects/{world.project}/timers", body, key="timer-create-1", status=404)


def test_timer_validation_and_limits(world, monkeypatch):
    monkeypatch.setattr(timers, "_now", lambda: 1_700_000_000.0)
    base = {"title": "T", "instructions": "x"}
    missing = world.call("POST", f"projects/{world.project}/timers", {
        **base, "target_mode": "agents", "agent_ids": ["agent_missing"]}, status=404)
    assert missing["error"]["code"] == "not_found"
    foreign = _foreign_project_agent(world)
    world.call("POST", f"projects/{world.project}/timers", {
        **base, "target_mode": "agents", "agent_ids": [foreign["id"]]}, status=404)
    temp = world.agent("Temporary")
    world.call("DELETE", f"agents/{temp['id']}", {"expected_revision": temp["revision"]}, status=200)
    world.call("POST", f"projects/{world.project}/timers", {
        **base, "target_mode": "agents", "agent_ids": [temp["id"]]}, status=404)
    too_many = world.call("POST", f"projects/{world.project}/timers", {
        **base, "target_mode": "agents", "agent_ids": [f"a{i}" for i in range(65)]}, status=422)
    assert too_many["error"]["code"] == "invalid_request"
    for bad in (
            {**base, "anchor_at": "not-a-time"},
            {**base, "anchor_at": "2024-13-45T00:00:00Z"},
            {**base, "anchor_at": "9999-12-31T23:59:59Z"},
            {**base, "anchor_at": "1960-01-01T00:00:00Z"},
            {**base, "interval_minutes": 0},
            {**base, "interval_minutes": 43201},
            {"title": "T", "instructions": ""},
            {"title": "T", "instructions": "   "},
            {"title": "T" * 201, "instructions": "x"}):
        error = world.call("POST", f"projects/{world.project}/timers", bad, status=422)
        assert error["error"]["code"] == "invalid_request"
    for index in range(timers.MAX_TIMERS):
        world.call("POST", f"projects/{world.project}/timers",
                   {"title": f"Timer {index}", "instructions": "x"},
                   key=f"limit-{index}")
    over = world.call("POST", f"projects/{world.project}/timers",
                      {"title": "Over limit", "instructions": "x"}, key="limit-over", status=422)
    assert over["error"]["code"] == "timer_limit"


def test_timer_authorization_matrix(world, monkeypatch):
    monkeypatch.setattr(timers, "_now", lambda: 1_700_000_000.0)
    ada = world.agent("Ada")
    bram = world.agent("Bram")
    ada_token = world.credential(ada)
    bram_token = world.credential(bram)
    observer = world.credential(role="observer")
    human = world.credential(role="human")
    admin_timer = world.call("POST", f"projects/{world.project}/timers",
                             {"title": "Admin timer", "instructions": "x"})

    read = world.call("GET", f"projects/{world.project}/timers", token=observer)
    assert read["project_id"] == world.project
    error = world.call("POST", f"projects/{world.project}/timers",
                       {"title": "Observer", "instructions": "x"}, token=observer, status=403)
    assert error["error"]["code"] == "forbidden"
    for method, path, body in (
            ("PATCH", f"timers/{admin_timer['id']}", {"expected_revision": 1, "title": "x"}),
            ("POST", f"timers/{admin_timer['id']}:fire", {}),
            ("DELETE", f"timers/{admin_timer['id']}", {"expected_revision": 1})):
        denied = world.call(method, path, body, token=observer, status=403)
        assert denied["error"]["code"] == "forbidden"

    error = world.call("POST", f"projects/{world.project}/timers",
                       {"title": "Agent", "instructions": "x"}, token=ada_token, status=403)
    assert error["error"]["code"] == "forbidden"
    ada_timer = world.call("POST", f"agents/{ada['id']}/timers", {
        "title": "Ada check-in", "instructions": "Report.", "interval_minutes": 30,
        "target_mode": "all"}, token=ada_token, key="ada-timer")
    assert ada_timer["owner"] == {"kind": "agent", "agent_id": ada["id"], "agent_name": "Ada"}
    assert ada_timer["can_manage"] is True and ada_timer["can_delete"] is True
    assert "owner_principal_id" not in ada_timer
    error = world.call("POST", f"agents/{ada['id']}/timers", {
        "title": "Spoof", "instructions": "x"}, token=bram_token, status=403)
    assert error["error"]["code"] == "forbidden"
    bram_timer = world.call("POST", f"agents/{bram['id']}/timers", {
        "title": "Bram check-in", "instructions": "Report.", "target_mode": "all"},
        token=bram_token, key="bram-timer")
    assert bram_timer["owner"] == {"kind": "agent", "agent_id": bram["id"], "agent_name": "Bram"}
    for method, path, body in (
            ("PATCH", f"timers/{bram_timer['id']}", {"expected_revision": 1, "title": "Hijack"}),
            ("POST", f"timers/{bram_timer['id']}:fire", {}),
            ("DELETE", f"timers/{bram_timer['id']}", {"expected_revision": 1})):
        denied = world.call(method, path, body, token=ada_token, status=403)
        assert denied["error"]["code"] == "forbidden"
    own_edit = world.call("PATCH", f"timers/{ada_timer['id']}",
                          {"expected_revision": 1, "title": "Ada edited"}, token=ada_token)
    assert own_edit["title"] == "Ada edited" and own_edit["revision"] == 2
    own_fire = world.call("POST", f"timers/{ada_timer['id']}:fire", {}, token=ada_token,
                          key="ada-fire")
    assert own_fire["fire"]["trigger"] == "manual"
    world.call("DELETE", f"timers/{ada_timer['id']}",
               {"expected_revision": own_fire["timer"]["revision"]}, token=ada_token, status=200)

    admin_edit = world.call("PATCH", f"timers/{bram_timer['id']}",
                            {"expected_revision": 1, "title": "Admin edited"})
    assert admin_edit["revision"] == 2
    admin_fire = world.call("POST", f"timers/{bram_timer['id']}:fire", {}, key="admin-fire")
    assert admin_fire["fire"]["status"] == "fired" and len(admin_fire["tasks"]) == 2

    human_timer = world.call("POST", f"projects/{world.project}/timers",
                             {"title": "Human timer", "instructions": "x"}, token=human)
    assert human_timer["owner"] == {"kind": "operator"}
    assert human_timer["can_manage"] is True and human_timer["can_delete"] is True
    human_pause = world.call("PATCH", f"timers/{bram_timer['id']}",
                             {"expected_revision": admin_fire["timer"]["revision"],
                              "enabled": False}, token=human)
    assert human_pause["enabled"] is False and human_pause["revision"] == 4
    human_view = world.call("GET", f"projects/{world.project}/timers", token=human)
    admin_view = next(item for item in human_view["timers"]
                      if item["id"] == admin_timer["id"])
    assert admin_view["can_manage"] is True and admin_view["can_delete"] is False
    refused = world.call("DELETE", f"timers/{admin_timer['id']}",
                         {"expected_revision": 1}, token=human, status=403)
    assert refused["error"]["code"] == "forbidden"
    world.call("DELETE", f"timers/{admin_timer['id']}", {"expected_revision": 1}, status=200)

    foreign = _foreign_project_agent(world)
    foreign_error = world.call("POST", f"agents/{foreign['id']}/timers", {
        "title": "Foreign", "instructions": "x"}, token=ada_token, status=404)
    assert foreign_error["error"]["code"] == "not_found"


def test_manual_fire_creates_assigned_tasks_and_is_idempotent(world, monkeypatch):
    clock = {"now": 1_700_000_000.0}
    monkeypatch.setattr(timers, "_now", lambda: clock["now"])
    ada = world.agent("Ada")
    bram = world.agent("Bram")
    instructions = "Report progress.\nBe brief."
    timer = world.call("POST", f"projects/{world.project}/timers", {
        "title": "Status check-in", "instructions": instructions, "interval_minutes": 15,
        "anchor_at": "2023-11-14T22:13:20Z", "target_mode": "agents",
        "agent_ids": [ada["id"], bram["id"]]})
    next_before = timer["next_fire_at"]
    fired = world.call("POST", f"timers/{timer['id']}:fire", {}, key="fire-1")
    fire_id = fired["id"]
    assert fire_id.startswith("timer_fire_")
    assert fired["timer_id"] == timer["id"]
    fire = fired["fire"]
    assert fire["id"] == fire_id and fire["timer_id"] == timer["id"]
    assert fire["project_id"] == world.project
    assert fire["trigger"] == "manual" and fire["scheduled_for"] is None
    assert fire["status"] == "fired" and fire["reason"] is None
    assert fire["instructions_sha256"] == digest(instructions)
    assert len(fire["task_ids"]) == 2 and len(fire["targets"]) == 2
    tasks = fired["tasks"]
    assert len(tasks) == 2
    by_agent = {task["scheduling"]["assigned_agent_id"]: task for task in tasks}
    assert set(by_agent) == {ada["id"], bram["id"]}
    for agent in (ada, bram):
        task = by_agent[agent["id"]]
        assert task["id"] in fire["task_ids"]
        assert task["title"] == "Status check-in"
        assert task["description"] == instructions
        assert task["status"] == "queued" and task["scope_ids"] == []
        assert task["required_capabilities"] == []
        assert task["timer"] == {"timer_id": timer["id"], "fire_id": fire_id,
                                 "agent_id": agent["id"], "scheduled_for": None,
                                 "fired_at": fire["fired_at"]}
        target = next(item for item in fire["targets"] if item["agent_id"] == agent["id"])
        assert target == {"task_id": task["id"], "agent_id": agent["id"],
                          "agent_name": agent["display_name"]}
    assert fired["timer"]["next_fire_at"] == next_before
    assert fired["timer"]["last_fire"] == {
        "id": fire_id, "fired_at": fire["fired_at"], "trigger": "manual",
        "status": "fired", "reason": None, "task_count": 2}
    assert fired["timer"]["last_fired_at"] == fire["fired_at"]
    assert fired["timer"]["revision"] == 2
    replay = world.call("POST", f"timers/{timer['id']}:fire", {}, key="fire-1")
    assert replay == fired
    assert len(world.call("GET", f"tasks?project_id={world.project}")) == 2
    # Manual fire works while paused and never shifts next_fire_at.
    paused = world.call("PATCH", f"timers/{timer['id']}",
                        {"expected_revision": 2, "enabled": False})
    assert paused["enabled"] is False and paused["next_fire_at"] == next_before
    clock["now"] = 1_700_000_060.0
    second = world.call("POST", f"timers/{timer['id']}:fire", {}, key="fire-paused")
    assert second["fire"]["trigger"] == "manual" and len(second["tasks"]) == 2
    assert second["timer"]["enabled"] is False
    assert second["timer"]["next_fire_at"] == next_before
    assert second["timer"]["revision"] == 4
    assert len(world.call("GET", f"tasks?project_id={world.project}")) == 4
    listing = world.call("GET", f"projects/{world.project}/timers")
    listed_timer = next(item for item in listing["timers"] if item["id"] == timer["id"])
    assert listed_timer["last_fire"]["task_count"] == 2
    assert listed_timer["last_fire"]["trigger"] == "manual"
    assert listed_timer["last_fire"]["id"] == second["id"]
    assert [item["id"] for item in listing["fires"]] == [second["id"], fire_id]
    assert listing["fires"][0]["status"] == "fired"
    assert listing["fires"][0]["instructions_sha256"] == digest(instructions)


def test_manual_fire_skips_when_no_targets(world, monkeypatch):
    monkeypatch.setattr(timers, "_now", lambda: 1_700_000_000.0)
    ada = world.agent("Ada")
    timer = world.call("POST", f"projects/{world.project}/timers", {
        "title": "Pulse", "instructions": "Report.", "target_mode": "agents",
        "agent_ids": [ada["id"]]})
    deleted = world.call("DELETE", f"agents/{ada['id']}",
                         {"expected_revision": ada["revision"]}, status=200)
    assert deleted["deleted"] is True
    fired = world.call("POST", f"timers/{timer['id']}:fire", {}, key="fire-skip")
    assert fired["id"].startswith("timer_fire_")
    assert fired["tasks"] == []
    fire = fired["fire"]
    assert fire["status"] == "skipped" and fire["reason"] == "no_agents"
    assert fire["task_ids"] == [] and fire["targets"] == []
    assert fire["skipped_agents"] == [{"agent_id": ada["id"], "reason": "unavailable"}]
    assert fired["timer"]["next_fire_at"] == timer["next_fire_at"]
    assert fired["timer"]["last_fire"]["status"] == "skipped"
    assert fired["timer"]["last_fire"]["reason"] == "no_agents"
    assert fired["timer"]["last_fire"]["task_count"] == 0
    listing = world.call("GET", f"projects/{world.project}/timers")
    assert len(listing["fires"]) == 1 and listing["fires"][0]["status"] == "skipped"
    assert world.call("GET", f"tasks?project_id={world.project}") == []


def test_timer_tasks_dispatch_only_to_assigned_agent(world, monkeypatch):
    monkeypatch.setattr(timers, "_now", lambda: 1_700_000_000.0)
    ada = world.agent("Ada")
    bram = world.agent("Bram")
    ada_token = world.credential(ada)
    bram_token = world.credential(bram)
    ada_run = world.run(ada, ada_token)
    bram_run = world.run(bram, bram_token)
    timer = world.call("POST", f"projects/{world.project}/timers", {
        "title": "Ada pulse", "instructions": "Report.", "target_mode": "agents",
        "agent_ids": [ada["id"]]})
    fired = world.call("POST", f"timers/{timer['id']}:fire", {}, key="fire-dispatch")
    task_id = fired["tasks"][0]["id"]
    dispatched = world.call("POST", f"projects/{world.project}/tasks:dispatch", {
        "agent_id": ada["id"], "run_id": ada_run["id"]}, token=ada_token, key="dispatch-ada")
    assert dispatched["task"]["id"] == task_id
    assert dispatched["task"]["scheduling"]["assigned_agent_id"] == ada["id"]
    other = world.call("POST", f"projects/{world.project}/tasks:dispatch", {
        "agent_id": bram["id"], "run_id": bram_run["id"]}, token=bram_token, key="dispatch-bram")
    assert other["task"] is None and other["claim"] is None


def test_expired_owner_fire_skips_cleanly(world, monkeypatch):
    monkeypatch.setattr(timers, "_now", lambda: 1_700_000_000.0)
    ada = world.agent("Ada")
    ada_token = world.credential(ada)
    timer = world.call("POST", f"agents/{ada['id']}/timers", {
        "title": "Ada check-in", "instructions": "Do it.", "interval_minutes": 30,
        "target_mode": "agents", "agent_ids": [ada["id"]]}, token=ada_token, key="ada-timer")
    assert timer["owner"] == {"kind": "agent", "agent_id": ada["id"], "agent_name": "Ada"}
    world.call("DELETE", f"agents/{ada['id']}", {"expected_revision": ada["revision"]}, status=200)
    listing = world.call("GET", f"projects/{world.project}/timers")
    listed = next(item for item in listing["timers"] if item["id"] == timer["id"])
    assert listed["owner"] == {"kind": "agent", "agent_id": ada["id"], "agent_name": ada["id"]}
    assert listed["can_manage"] is True and listed["can_delete"] is True
    response = world.client.get(f"/v1/projects/{world.project}/timers",
                                headers={"Authorization": "Bearer " + ada_token})
    assert response.status_code in (401, 403)
    edited = world.call("PATCH", f"timers/{timer['id']}",
                        {"expected_revision": 1, "title": "Orphaned"})
    assert edited["title"] == "Orphaned"
    assert edited["owner"] == {"kind": "agent", "agent_id": ada["id"], "agent_name": ada["id"]}
    fired = world.call("POST", f"timers/{timer['id']}:fire", {}, key="orphan-fire")
    assert fired["fire"]["status"] == "skipped"
    assert fired["fire"]["reason"] == "no_agents" and fired["tasks"] == []


def _automation(world):
    return world.app.state.timers


def _ephemeral_agent(world, name="Nova"):
    agent = world.agent(name)
    store = world.app.state.store
    row = store.raw(agent["id"])
    body = json.loads(row["body"])
    body["demo_ephemeral"] = True
    with store.transaction():
        store.save("agent", row["project"], row["owner"], body, expected=row["revision"])
    return agent


def test_tick_fires_due_timer_once_and_advances_past_missed_slots(world, monkeypatch):
    clock = {"now": 1_700_000_000.0}
    monkeypatch.setattr(timers, "_now", lambda: clock["now"])
    ada = world.agent("Ada")
    bram = world.agent("Bram")
    created = world.call("POST", f"projects/{world.project}/timers", {
        "title": "Pulse", "instructions": "Report status.",
        "interval_minutes": 15, "anchor_at": "2023-11-14T22:13:20Z",
        "target_mode": "agents", "agent_ids": [ada["id"], bram["id"]]})
    next_at = created["next_fire_at"]
    assert next_at == "2023-11-14T22:28:20Z"
    automation = _automation(world)
    assert callable(automation.tick) and callable(automation.scheduled_tick)
    # Not due yet: no tasks, no fires.
    report = automation.tick(now_epoch=1_700_000_000.0 + 100)
    assert report["fired"] == []
    assert world.call("GET", f"projects/{world.project}/timers")["fires"] == []
    # Due at next_fire_at: one fire, two tasks, next slot advanced.
    due = timers._iso_epoch(next_at)
    report = automation.tick(now_epoch=due)
    assert len(report["fired"]) == 1 and report["fired"][0]["task_count"] == 2
    listing = world.call("GET", f"projects/{world.project}/timers")
    timer = listing["timers"][0]
    assert timer["next_fire_at"] == timers._epoch_iso(due + 900)
    assert timer["last_fire"]["status"] == "fired" and timer["last_fire"]["task_count"] == 2
    assert timer["last_fire"]["trigger"] == "schedule"
    assert len(listing["fires"]) == 1
    assert listing["fires"][0]["trigger"] == "schedule"
    assert listing["fires"][0]["scheduled_for"] == next_at
    tasks = world.call("GET", f"tasks?project_id={world.project}")
    assert len(tasks) == 2
    assert {task["scheduling"]["assigned_agent_id"] for task in tasks} == {ada["id"], bram["id"]}
    # Same instant again: nothing new (next slot is future).
    assert automation.tick(now_epoch=due)["fired"] == []
    assert len(world.call("GET", f"tasks?project_id={world.project}")) == 2
    # Downtime of 4 intervals: one fire total, next slot is in the future, no burst.
    report = automation.tick(now_epoch=due + 4 * 900 + 1)
    assert len(report["fired"]) == 1
    timer = world.call("GET", f"projects/{world.project}/timers")["timers"][0]
    assert timers._iso_epoch(timer["next_fire_at"]) > due + 4 * 900 + 1
    assert len(world.call("GET", f"projects/{world.project}/timers")["fires"]) == 2


def test_tick_skips_disabled_timers_and_respects_enable(world, monkeypatch):
    clock = {"now": 1_700_000_000.0}
    monkeypatch.setattr(timers, "_now", lambda: clock["now"])
    ada = world.agent("Ada")
    created = world.call("POST", f"projects/{world.project}/timers", {
        "title": "Pulse", "instructions": "Report status.", "interval_minutes": 15,
        "anchor_at": "2023-11-14T22:13:20Z", "target_mode": "agents",
        "agent_ids": [ada["id"]]})
    due = timers._iso_epoch(created["next_fire_at"])
    paused = world.call("PATCH", f"timers/{created['id']}",
                        {"expected_revision": 1, "enabled": False})
    assert paused["enabled"] is False and paused["next_fire_at"] == created["next_fire_at"]
    automation = _automation(world)
    report = automation.tick(now_epoch=due)
    assert report["fired"] == [] and report["skipped"] == []
    listing = world.call("GET", f"projects/{world.project}/timers")
    assert listing["fires"] == []
    assert listing["timers"][0]["next_fire_at"] == created["next_fire_at"]
    assert world.call("GET", f"tasks?project_id={world.project}") == []
    clock["now"] = due
    resumed = world.call("PATCH", f"timers/{created['id']}",
                         {"expected_revision": 2, "enabled": True})
    assert resumed["enabled"] is True
    assert timers._iso_epoch(resumed["next_fire_at"]) > due
    # Immediately after resume: not due yet.
    assert automation.tick(now_epoch=due + 1)["fired"] == []
    assert world.call("GET", f"tasks?project_id={world.project}") == []
    report = automation.tick(now_epoch=timers._iso_epoch(resumed["next_fire_at"]))
    assert len(report["fired"]) == 1 and report["fired"][0]["task_count"] == 1
    assert len(world.call("GET", f"tasks?project_id={world.project}")) == 1


def test_tick_all_mode_excludes_ephemeral_and_deleted_agents(world, monkeypatch):
    monkeypatch.setattr(timers, "_now", lambda: 1_700_000_000.0)
    ada = world.agent("Ada")
    bram = world.agent("Bram")
    _ephemeral_agent(world, "Nova")
    created = world.call("POST", f"projects/{world.project}/timers", {
        "title": "Pulse", "instructions": "Report status.", "interval_minutes": 15,
        "anchor_at": "2023-11-14T22:13:20Z", "target_mode": "all"})
    due = timers._iso_epoch(created["next_fire_at"])
    automation = _automation(world)
    report = automation.tick(now_epoch=due)
    assert len(report["fired"]) == 1 and report["fired"][0]["task_count"] == 2
    tasks = world.call("GET", f"tasks?project_id={world.project}")
    assert {task["scheduling"]["assigned_agent_id"] for task in tasks} == {ada["id"], bram["id"]}
    fire = world.call("GET", f"projects/{world.project}/timers")["fires"][0]
    assert fire["skipped_agents"] == []
    assert {target["agent_id"] for target in fire["targets"]} == {ada["id"], bram["id"]}
    world.call("DELETE", f"agents/{bram['id']}", {"expected_revision": bram["revision"]}, status=200)
    timer = world.call("GET", f"projects/{world.project}/timers")["timers"][0]
    report = automation.tick(now_epoch=timers._iso_epoch(timer["next_fire_at"]))
    assert len(report["fired"]) == 1 and report["fired"][0]["task_count"] == 1
    tasks = world.call("GET", f"tasks?project_id={world.project}")
    assert len(tasks) == 3
    fires = world.call("GET", f"projects/{world.project}/timers")["fires"]
    assert len(fires) == 2
    assert fires[0]["skipped_agents"] == []
    assert [target["agent_id"] for target in fires[0]["targets"]] == [ada["id"]]


def test_tick_records_skip_when_no_agents(world, monkeypatch):
    monkeypatch.setattr(timers, "_now", lambda: 1_700_000_000.0)
    _ephemeral_agent(world, "Nova")
    created = world.call("POST", f"projects/{world.project}/timers", {
        "title": "Pulse", "instructions": "Report status.", "interval_minutes": 15,
        "anchor_at": "2023-11-14T22:13:20Z", "target_mode": "all"})
    due = timers._iso_epoch(created["next_fire_at"])
    report = _automation(world).tick(now_epoch=due)
    assert len(report["fired"]) == 1
    assert report["fired"][0]["task_count"] == 0
    assert report["skipped"] == []
    listing = world.call("GET", f"projects/{world.project}/timers")
    timer = listing["timers"][0]
    assert timer["next_fire_at"] == timers._epoch_iso(due + 900)
    assert timer["last_fire"]["status"] == "skipped"
    assert timer["last_fire"]["reason"] == "no_agents"
    assert timer["last_fire"]["task_count"] == 0
    fire = listing["fires"][0]
    assert fire["status"] == "skipped" and fire["reason"] == "no_agents"
    assert fire["task_ids"] == [] and fire["targets"] == []
    assert world.call("GET", f"tasks?project_id={world.project}") == []


def test_tick_handles_deleted_owner_agent_without_crashing(world, monkeypatch):
    clock = {"now": 1_700_000_000.0}
    monkeypatch.setattr(timers, "_now", lambda: clock["now"])
    ada = world.agent("Ada")
    ada_token = world.credential(ada)
    timer = world.call("POST", f"agents/{ada['id']}/timers", {
        "title": "Ada check-in", "instructions": "Report.", "interval_minutes": 15,
        "anchor_at": "2023-11-14T22:13:20Z", "target_mode": "all"},
        token=ada_token, key="ada-timer")
    due = timers._iso_epoch(timer["next_fire_at"])
    world.call("DELETE", f"agents/{ada['id']}", {"expected_revision": ada["revision"]}, status=200)
    report = _automation(world).tick(now_epoch=due)
    assert report["fired"] == []
    assert report["skipped"] == [{"timer_id": timer["id"], "reason": "owner_unavailable"}]
    assert report["errors"] == []
    listing = world.call("GET", f"projects/{world.project}/timers")
    listed = next(item for item in listing["timers"] if item["id"] == timer["id"])
    assert listed["owner"] == {"kind": "agent", "agent_id": ada["id"], "agent_name": ada["id"]}
    assert listed["last_fire"]["status"] == "skipped"
    assert listed["last_fire"]["reason"] == "owner_unavailable"
    assert listed["last_fire"]["task_count"] == 0
    assert timers._iso_epoch(listed["next_fire_at"]) == due + 900
    assert listing["fires"] == []
    assert world.call("GET", f"tasks?project_id={world.project}") == []
    quiet = _automation(world).tick(now_epoch=due)
    assert quiet["fired"] == [] and quiet["skipped"] == [] and quiet["errors"] == []


def test_tick_treats_tombstoned_owner_agent_row_as_owner_unavailable(world, monkeypatch):
    clock = {"now": 1_700_000_000.0}
    monkeypatch.setattr(timers, "_now", lambda: clock["now"])
    ada = world.agent("Ada")
    ada_token = world.credential(ada)
    timer = world.call("POST", f"agents/{ada['id']}/timers", {
        "title": "Ada check-in", "instructions": "Report.", "interval_minutes": 15,
        "anchor_at": "2023-11-14T22:13:20Z", "target_mode": "all"},
        token=ada_token, key="ada-timer")
    due = timers._iso_epoch(timer["next_fire_at"])
    store = world.app.state.store
    admin = dict(store.db.execute(
        "SELECT * FROM principals WHERE role='admin' ORDER BY rowid LIMIT 1").fetchone())
    row = store.raw(ada["id"])
    with store.transaction():
        store.delete(ada["id"], admin, row["revision"])
    report = _automation(world).tick(now_epoch=due)
    assert report["fired"] == []
    assert report["skipped"] == [{"timer_id": timer["id"], "reason": "owner_unavailable"}]
    assert report["errors"] == []
    listed = next(item for item in world.call("GET", f"projects/{world.project}/timers")["timers"]
                  if item["id"] == timer["id"])
    assert listed["last_fire"]["status"] == "skipped"
    assert listed["last_fire"]["reason"] == "owner_unavailable"
    assert world.call("GET", f"tasks?project_id={world.project}") == []


def test_tick_stale_edit_is_retried_next_tick(world, monkeypatch):
    clock = {"now": 1_700_000_000.0}
    monkeypatch.setattr(timers, "_now", lambda: clock["now"])
    ada = world.agent("Ada")
    created = world.call("POST", f"projects/{world.project}/timers", {
        "title": "Pulse", "instructions": "Report status.", "interval_minutes": 15,
        "anchor_at": "2023-11-14T22:13:20Z", "target_mode": "agents",
        "agent_ids": [ada["id"]]})
    due = timers._iso_epoch(created["next_fire_at"])
    original = timers.fire_timer
    calls = {"count": 0}

    def conflict_once(*args, **kwargs):
        if calls["count"] == 0:
            calls["count"] += 1
            raise Problem("revision_conflict", 412)
        return original(*args, **kwargs)

    monkeypatch.setattr(timers, "fire_timer", conflict_once)
    automation = _automation(world)
    first = automation.tick(now_epoch=due)
    assert first["fired"] == []
    assert first["errors"] == [{"timer_id": created["id"], "code": "revision_conflict"}]
    listing = world.call("GET", f"projects/{world.project}/timers")
    assert listing["fires"] == []
    assert listing["timers"][0]["next_fire_at"] == created["next_fire_at"]
    assert listing["timers"][0]["revision"] == 1
    assert world.call("GET", f"tasks?project_id={world.project}") == []
    second = automation.tick(now_epoch=due)
    assert len(second["fired"]) == 1 and second["fired"][0]["task_count"] == 1
    assert second["errors"] == []
    assert len(world.call("GET", f"tasks?project_id={world.project}")) == 1


def test_tick_isolates_single_timer_error(world, monkeypatch):
    monkeypatch.setattr(timers, "_now", lambda: 1_700_000_000.0)
    ada = world.agent("Ada")
    body = {
        "title": "Pulse", "instructions": "Report status.", "interval_minutes": 15,
        "anchor_at": "2023-11-14T22:13:20Z", "target_mode": "agents",
        "agent_ids": [ada["id"]]}
    broken = world.call("POST", f"projects/{world.project}/timers",
                        {**body, "title": "Broken"}, key="broken")
    healthy = world.call("POST", f"projects/{world.project}/timers", body, key="healthy")
    due = timers._iso_epoch(healthy["next_fire_at"])
    original = timers.fire_timer

    def fail_broken(service, principal, timer_row, **kwargs):
        if json.loads(timer_row["body"])["id"] == broken["id"]:
            raise Problem("invalid_request", 422)
        return original(service, principal, timer_row, **kwargs)

    monkeypatch.setattr(timers, "fire_timer", fail_broken)
    report = _automation(world).tick(now_epoch=due)
    assert report["errors"] == [{"timer_id": broken["id"], "code": "invalid_request"}]
    assert [item["timer_id"] for item in report["fired"]] == [healthy["id"]]
    assert report["fired"][0]["task_count"] == 1
    listing = world.call("GET", f"projects/{world.project}/timers")
    broken_timer = next(item for item in listing["timers"] if item["id"] == broken["id"])
    healthy_timer = next(item for item in listing["timers"] if item["id"] == healthy["id"])
    assert broken_timer["next_fire_at"] == broken["next_fire_at"]
    assert healthy_timer["next_fire_at"] == timers._epoch_iso(due + 900)
    assert len(listing["fires"]) == 1 and listing["fires"][0]["timer_id"] == healthy["id"]


def test_tick_caps_fires_per_tick_and_reports_truncation(world, monkeypatch):
    monkeypatch.setattr(timers, "_now", lambda: 1_700_000_000.0)
    ada = world.agent("Ada")
    created_timers = []
    for index in range(3):
        created_timers.append(world.call("POST", f"projects/{world.project}/timers", {
            "title": f"Pulse {index}", "instructions": "Report status.",
            "interval_minutes": 15, "anchor_at": "2023-11-14T22:13:20Z",
            "target_mode": "agents", "agent_ids": [ada["id"]]}, key=f"pulse-{index}"))
    due = timers._iso_epoch(created_timers[0]["next_fire_at"])
    automation = _automation(world)
    first = automation.tick(now_epoch=due, limit=2)
    assert len(first["fired"]) == 2 and first["truncated"] is True
    assert len(world.call("GET", f"tasks?project_id={world.project}")) == 2
    second = automation.tick(now_epoch=due, limit=2)
    assert len(second["fired"]) == 1 and second["truncated"] is False
    assert len(world.call("GET", f"tasks?project_id={world.project}")) == 3
    third = automation.tick(now_epoch=due, limit=2)
    assert third["fired"] == [] and third["truncated"] is False


def test_scheduled_tick_throttles_with_monotonic_clock(world, monkeypatch):
    clock = {"now": 1_700_000_000.0, "mono": 100.0}
    monkeypatch.setattr(timers, "_now", lambda: clock["now"])

    class FakeTime:
        @staticmethod
        def monotonic():
            return clock["mono"]

    monkeypatch.setattr(timers, "time", FakeTime())
    ada = world.agent("Ada")
    created = world.call("POST", f"projects/{world.project}/timers", {
        "title": "Pulse", "instructions": "Report status.", "interval_minutes": 15,
        "anchor_at": "2023-11-14T22:13:20Z", "target_mode": "agents",
        "agent_ids": [ada["id"]]})
    due = timers._iso_epoch(created["next_fire_at"])
    clock["now"] = due
    automation = _automation(world)
    first = automation.scheduled_tick()
    assert first is not None and len(first["fired"]) == 1
    clock["mono"] = 100.5
    assert automation.scheduled_tick() is None
    clock["mono"] = 101.0
    clock["now"] = due + 900
    third = automation.scheduled_tick()
    assert third is not None and len(third["fired"]) == 1
    assert len(world.call("GET", f"tasks?project_id={world.project}")) == 2
