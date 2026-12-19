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


def test_standup_tools_call_canonical_routes(monkeypatch):
    calls = []
    monkeypatch.setattr(mcp, "call",
                        lambda method, path, body=None, key=None:
                        calls.append((method, path, body, key)) or {"ok": True})

    assert mcp.hivemind_list_standups("project_1", limit=10, agent_id="agent_1",
                                      period_start="2026-12-18T00:00:00Z") == {"ok": True}
    assert mcp.hivemind_post_standup("agent_1", {"markdown": "Done: X\nNext: Y"},
                                     "standup-key") == {"ok": True}
    assert calls == [
        ("GET", "projects/project_1/standups?limit=10&agent_id=agent_1"
                "&period_start=2026-12-18T00%3A00%3A00Z", None, None),
        ("POST", "agents/agent_1/standups", {"markdown": "Done: X\nNext: Y"}, "standup-key"),
    ]


def test_goal_tools_call_canonical_routes(monkeypatch):
    calls = []
    monkeypatch.setattr(mcp, "call",
                        lambda method, path, body=None, key=None:
                        calls.append((method, path, body, key)) or {"ok": True})

    assert mcp.hivemind_list_goals("project_1") == {"ok": True}
    assert mcp.hivemind_get_goal("goal_1") == {"ok": True}
    assert mcp.hivemind_tick_goal("goal_1", {}, "tick-key") == {"ok": True}
    assert calls == [
        ("GET", "goals?project_id=project_1", None, None),
        ("GET", "goals/goal_1", None, None),
        ("POST", "goals/goal_1:tick", {}, "tick-key"),
    ]


def test_decision_tools_call_canonical_routes(monkeypatch):
    calls = []
    monkeypatch.setattr(mcp, "call",
                        lambda method, path, body=None, key=None:
                        calls.append((method, path, body, key)) or {"ok": True})
    source = {"kind": "task", "id": "task_1", "revision": 3}

    assert mcp.hivemind_decide(
        "project_1", {"strategy": "complexity", "source": source}, "decide-key") == {"ok": True}
    assert mcp.hivemind_classify_task("project_1", "task_1", 3, "classify-key") == {"ok": True}
    assert mcp.hivemind_recommend_agent("project_1", "task_1", 3, "recommend-key") == {"ok": True}
    assert mcp.hivemind_decision_history("project_1", before=14) == {"ok": True}
    assert mcp.hivemind_decision_history("project_1", before=14, limit=10) == {"ok": True}
    assert mcp.hivemind_decision_history("project_1", limit=20) == {"ok": True}
    assert mcp.hivemind_decision_history("project_1") == {"ok": True}
    assert calls == [
        ("POST", "projects/project_1/decisions:evaluate",
         {"strategy": "complexity", "source": source}, "decide-key"),
        ("POST", "projects/project_1/decisions:evaluate",
         {"strategy": "complexity", "source": source}, "classify-key"),
        ("POST", "projects/project_1/decisions:evaluate",
         {"strategy": "agent_routing", "source": source}, "recommend-key"),
        ("GET", "projects/project_1/decisions?before=14", None, None),
        ("GET", "projects/project_1/decisions?before=14&limit=10", None, None),
        ("GET", "projects/project_1/decisions?limit=20", None, None),
        ("GET", "projects/project_1/decisions", None, None),
    ]


def test_decision_tool_bodies_match_evaluate_model(monkeypatch):
    from hivemind.decision_api import EvaluateDecision

    bodies = []
    monkeypatch.setattr(mcp, "call",
                        lambda method, path, body=None, key=None:
                        bodies.append((path, body)) or {"ok": True})
    mcp.hivemind_decide("project_1", {"strategy": "complexity", "source": {
        "kind": "task", "id": "task_1", "revision": 3}}, "decide-key")
    mcp.hivemind_classify_task("project_1", "task_1", 3, "classify-key")
    mcp.hivemind_recommend_agent("project_1", "task_1", 3, "recommend-key")
    assert [path for path, _ in bodies] == ["projects/project_1/decisions:evaluate"] * 3
    parsed = [EvaluateDecision.model_validate(body) for _, body in bodies]
    assert [(p.strategy, p.source.kind, p.source.id, p.source.revision) for p in parsed] == [
        ("complexity", "task", "task_1", 3),
        ("complexity", "task", "task_1", 3),
        ("agent_routing", "task", "task_1", 3),
    ]


def test_budget_and_workfloor_tools_call_canonical_routes(monkeypatch):
    calls = []
    monkeypatch.setattr(mcp, "call",
                        lambda method, path, body=None, key=None:
                        calls.append((method, path, body, key)) or {"ok": True})

    assert mcp.hivemind_get_budget("project_1", "task_1") == {"ok": True}
    assert mcp.hivemind_list_workfloor_messages("project_1", limit=20, after=7) == {"ok": True}
    assert calls == [
        ("GET", "projects/project_1/budgets/task_1", None, None),
        ("GET", "projects/project_1/workfloor-messages?limit=20&after=7", None, None),
    ]
