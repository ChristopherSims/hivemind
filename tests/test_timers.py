"""Scheduled timer capability tests: schedule math, CRUD, auth, manual fire and automation."""
from hivemind import timers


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
