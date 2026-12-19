import asyncio

from hivemind import mcp


def tools():
    return {tool.name: tool for tool in asyncio.run(mcp.server.list_tools())}


def test_high_impact_tools_advertise_destructive_annotations():
    catalog = tools()
    for name in ("hivemind_merge_request_action", "hivemind_git_workspace_action",
                 "hivemind_handoff_task", "hivemind_create_worker"):
        assert catalog[name].annotations.destructive_hint is True, name
    for name in ("hivemind_checkpoint_task", "hivemind_post_board", "hivemind_get_task"):
        assert catalog[name].annotations.destructive_hint is False, name


def test_action_tools_use_enumerated_action_parameters():
    catalog = tools()
    expected = {
        "hivemind_git_workspace_action": ["commit", "push", "reconcile", "fetch"],
        "hivemind_merge_request_action": ["review", "check", "merge", "reconcile"],
        "hivemind_review_verification": ["update", "assign-reviewer", "check", "decide"],
        "hivemind_conversation_action": ["respond", "reconcile", "cancel", "escalate"],
        "hivemind_memory_pipeline": ["enqueue", "process", "tick", "freshness", "retrieve"],
    }
    for name, values in expected.items():
        schema = catalog[name].input_schema
        assert schema["properties"]["action"]["enum"] == values, name


def test_timer_tools_call_canonical_routes(monkeypatch):
    calls = []

    def fake_call(method, path, body=None, key=None):
        calls.append((method, path, body, key))
        return {"ok": True}

    monkeypatch.setattr(mcp, "call", fake_call)
    monkeypatch.setattr(mcp, "configuration",
                        lambda: {"agent_id": "agent_1", "project_id": "project_1"})
    request = {"title": "Sweep", "instructions": "Check the queue", "interval_minutes": 5,
               "target_mode": "all"}
    assert mcp.hivemind_list_timers("project_1", limit=10, fire_limit=5) == {"ok": True}
    assert mcp.hivemind_create_timer(request, "timer-key") == {"ok": True}
    assert mcp.hivemind_fire_timer("timer_1", {}, "fire-key") == {"ok": True}
    assert calls == [
        ("GET", "projects/project_1/timers?limit=10&fire_limit=5", None, None),
        ("POST", "agents/agent_1/timers", request, "timer-key"),
        ("POST", "timers/timer_1:fire", {}, "fire-key"),
    ]
