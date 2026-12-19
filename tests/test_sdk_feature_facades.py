from hivemind.sdk import Client


def test_search_page_preserves_request_and_opaque_cursor(monkeypatch):
    client = Client("http://127.0.0.1:8766", "fixture-token")
    calls = []
    monkeypatch.setattr(client, "request",
                        lambda method, path, body: calls.append((method, path, body)) or {"results": []})
    request = {"project_id": "fixture-project", "query": "review"}
    try:
        assert client.search_page(request, "opaque-cursor") == {"results": []}
        assert calls == [("POST", "retrieval:search-page", {**request, "cursor": "opaque-cursor"})]
        assert request == {"project_id": "fixture-project", "query": "review"}
    finally:
        client.close()


def recording_client():
    client = Client("http://127.0.0.1:8765", "fixture-token")
    calls = []

    def request(method, path, body=None, key=None):
        calls.append((method, path, body, key))
        return {"ok": True}

    client.request = request
    return client, calls


def test_sdk_timer_standup_and_workfloor_facades():
    client, calls = recording_client()
    try:
        assert client.timers("project-1", limit=10, fire_limit=5) == {"ok": True}
        assert client.create_timer("project-1", {"title": "t"}, "timer-key") == {"ok": True}
        assert client.fire_timer("timer-1", {}, "fire-key") == {"ok": True}
        assert client.standups("project-1", limit=5, agent_id="agent-1") == {"ok": True}
        assert client.post_standup("agent-1", {"markdown": "hi"}, "standup-key") == {"ok": True}
        assert client.workfloor_messages("project-1", limit=10, after=3) == {"ok": True}
        assert client.send_workfloor_message("project-1", {"text": "hi"}, "wf-key") == {"ok": True}
    finally:
        client.close()
    assert calls == [
        ("GET", "projects/project-1/timers?limit=10&fire_limit=5", None, None),
        ("POST", "projects/project-1/timers", {"title": "t"}, "timer-key"),
        ("POST", "timers/timer-1:fire", {}, "fire-key"),
        ("GET", "projects/project-1/standups?limit=5&agent_id=agent-1", None, None),
        ("POST", "agents/agent-1/standups", {"markdown": "hi"}, "standup-key"),
        ("GET", "projects/project-1/workfloor-messages?limit=10&after=3", None, None),
        ("POST", "projects/project-1/workfloor-messages", {"text": "hi"}, "wf-key"),
    ]


def test_sdk_decision_facades_record_routes_and_keys():
    client, calls = recording_client()
    try:
        assert client.decision_status() == {"ok": True}
        assert client.decision_settings("project-1") == {"ok": True}
        assert client.configure_decisions("project-1", {"mode": "shadow"}, "settings-key") == {"ok": True}
        assert client.evaluate_decision("project-1", {"strategy": "complexity"}, "eval-key") == {"ok": True}
        assert client.decision_history("project-1") == {"ok": True}
        assert client.decision_history("project-1", before=14) == {"ok": True}
        assert client.decision_history("project-1", limit=25) == {"ok": True}
        assert client.decision_history("project-1", before=14, limit=25) == {"ok": True}
        assert client.decision("project-1", "decision-1") == {"ok": True}
        assert client.decision_metrics("project-1") == {"ok": True}
    finally:
        client.close()
    assert calls == [
        ("GET", "decision-engine/status", None, None),
        ("GET", "projects/project-1/decision-settings", None, None),
        ("PUT", "projects/project-1/decision-settings", {"mode": "shadow"}, "settings-key"),
        ("POST", "projects/project-1/decisions:evaluate", {"strategy": "complexity"}, "eval-key"),
        ("GET", "projects/project-1/decisions", None, None),
        ("GET", "projects/project-1/decisions?before=14", None, None),
        ("GET", "projects/project-1/decisions?limit=25", None, None),
        ("GET", "projects/project-1/decisions?before=14&limit=25", None, None),
        ("GET", "projects/project-1/decisions/decision-1", None, None),
        ("GET", "projects/project-1/decisions:metrics", None, None),
    ]


def test_sdk_telemetry_mention_and_pipeline_status_facades():
    client, calls = recording_client()
    try:
        assert client.mention_receipts("post-1") == {"ok": True}
        assert client.telemetry_status("project-1") == {"ok": True}
        assert client.export_telemetry("project-1", "export-key") == {"ok": True}
        assert client.memory_pipeline_status("project-1") == {"ok": True}
        assert client.memory_pipeline_suggestions("project-1", kind="duplicate",
                                                  limit=10) == {"ok": True}
    finally:
        client.close()
    assert calls == [
        ("GET", "posts/post-1/mention-receipts", None, None),
        ("GET", "projects/project-1/telemetry", None, None),
        ("POST", "projects/project-1/telemetry:export", {}, "export-key"),
        ("GET", "memory-pipeline:status?project_id=project-1", None, None),
        ("GET", "memory-pipeline:suggestions?project_id=project-1&limit=10&kind=duplicate",
         None, None),
    ]
