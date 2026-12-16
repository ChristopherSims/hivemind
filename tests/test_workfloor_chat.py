"""Workfloor chat capability: merged feed, operator sends and agent quick messages."""
from hivemind import capabilities
from hivemind.storage import uid


def _feed_path(world, query=""):
    return f"projects/{world.project}/workfloor-messages{query}"


def _operator_path(world):
    return f"projects/{world.project}/workfloor-messages"


def _other_project_agent(world):
    """Create a second project row and one agent in it via the admin token."""
    other = uid("project")
    store = world.app.state.store
    with store.transaction():
        store.db.execute("INSERT INTO projects(id, title) VALUES(?, ?)", (other, "Other"))
    agent = world.call("POST", "agents", {"project_id": other, "display_name": "Foreign"})
    return other, agent


def test_operator_post_creates_item_visible_in_get(world):
    ada = world.agent("Ada")
    item = world.call("POST", _operator_path(world), {"to": ada["id"], "text": "Hello Ada"})
    assert set(item) == {"id", "seq", "kind", "from", "to", "text", "created_at", "demo"}
    assert item["id"].startswith("wfmsg_")
    assert item["kind"] == "operator" and item["from"] == "operator"
    assert item["to"] == ada["id"]
    assert item["text"] == "Hello Ada" and item["demo"] is False
    assert isinstance(item["seq"], int) and item["seq"] >= 1
    assert item["created_at"].endswith("Z")

    data = world.call("GET", _feed_path(world))
    assert data["items"] == [item]
    assert data["cursor"] == item["seq"]


def test_operator_post_is_idempotent_by_key(world):
    ada = world.agent("Ada")
    body = {"to": ada["id"], "text": "Only once"}
    first = world.call("POST", _operator_path(world), body, key="wf-key-1")
    second = world.call("POST", _operator_path(world), body, key="wf-key-1")
    assert second == first
    assert world.call("GET", _feed_path(world))["items"] == [first]
    error = world.call("POST", _operator_path(world),
                       {"to": ada["id"], "text": "Different"}, key="wf-key-1", status=409)
    assert error["error"]["code"] == "idempotency_conflict"


def test_operator_text_is_normalized_and_bounded(world):
    ada = world.agent("Ada")
    item = world.call("POST", _operator_path(world),
                      {"to": ada["id"], "text": "  Line one\r\n\tline\ttwo   end  "})
    assert item["text"] == "Line one line two end"

    text = "a" * 280
    assert world.call("POST", _operator_path(world),
                      {"to": ada["id"], "text": text})["text"] == text

    error = world.call("POST", _operator_path(world),
                       {"to": ada["id"], "text": "a" * 281}, status=422)
    assert error["error"]["code"] == "invalid_request"
    for blank in ("", "   ", "\n\r\n", "\t  \n"):
        error = world.call("POST", _operator_path(world),
                           {"to": ada["id"], "text": blank}, status=422)
        assert error["error"]["code"] == "invalid_request"
    # Only the normalized 1-char and 280-char messages were stored.
    assert len(world.call("GET", _feed_path(world))["items"]) == 2


def test_operator_rejects_unknown_and_foreign_targets(world):
    world.agent("Ada")
    error = world.call("POST", _operator_path(world),
                       {"to": uid("agent"), "text": "Hi"}, status=404)
    assert error["error"]["code"] == "not_found"
    _other, foreign = _other_project_agent(world)
    error = world.call("POST", _operator_path(world),
                       {"to": foreign["id"], "text": "Hi"}, status=404)
    assert error["error"]["code"] == "not_found"
    assert world.call("GET", _feed_path(world))["items"] == []


def test_agent_principal_is_refused_on_operator_route_and_feed(world):
    ada = world.agent("Ada")
    bram = world.agent("Bram")
    token = world.credential(ada)
    error = world.call("POST", _operator_path(world),
                       {"to": bram["id"], "text": "Hi"}, token=token, status=403)
    assert error["error"]["code"] == "forbidden"
    error = world.call("GET", _feed_path(world), token=token, status=403)
    assert error["error"]["code"] == "forbidden"
    assert world.call("GET", _feed_path(world))["items"] == []


def test_agent_quick_message_as_self_other_and_admin(world):
    ada = world.agent("Ada")
    bram = world.agent("Bram")
    ada_token = world.credential(ada)
    bram_token = world.credential(bram)
    route = f"agents/{ada['id']}/workfloor-messages"

    item = world.call("POST", route, {"text": "  Quick\r\nupdate "}, token=ada_token)
    assert item["kind"] == "agent_chat" and item["from"] == ada["id"] and item["to"] is None
    assert item["text"] == "Quick update" and item["demo"] is False
    assert item["id"].startswith("wfmsg_")

    error = world.call("POST", route, {"text": "Impersonating"}, token=bram_token, status=403)
    assert error["error"]["code"] == "forbidden"

    admin_item = world.call("POST", route, {"text": "Admin note"}, token=world.owner)
    assert admin_item["from"] == ada["id"] and admin_item["kind"] == "agent_chat"

    error = world.call("POST", f"agents/{uid('agent')}/workfloor-messages",
                       {"text": "x"}, token=world.owner, status=404)
    assert error["error"]["code"] == "not_found"

    texts = {entry["text"] for entry in world.call("GET", _feed_path(world))["items"]}
    assert texts == {"Quick update", "Admin note"}


def test_agent_to_agent_message_and_self_target_rejected(world):
    ada = world.agent("Ada")
    bram = world.agent("Bram")
    ada_token = world.credential(ada)
    route = f"agents/{ada['id']}/workfloor-messages"

    item = world.call("POST", route, {"to": bram["id"], "text": "Courier hello"},
                      token=ada_token)
    assert item["kind"] == "agent_message"
    assert item["from"] == ada["id"] and item["to"] == bram["id"]

    error = world.call("POST", route, {"to": ada["id"], "text": "Self"},
                       token=ada_token, status=422)
    assert error["error"]["code"] == "workfloor_self_message"

    error = world.call("POST", route, {"to": uid("agent"), "text": "Ghost"},
                       token=ada_token, status=404)
    assert error["error"]["code"] == "not_found"

    _other, foreign = _other_project_agent(world)
    error = world.call("POST", route, {"to": foreign["id"], "text": "Foreign"},
                       token=ada_token, status=404)
    assert error["error"]["code"] == "not_found"
    error = world.call("POST", route, {"to": foreign["id"], "text": "Foreign"},
                       token=world.owner, status=404)
    assert error["error"]["code"] == "not_found"

    error = world.call("POST", route, {"text": "a" * 281}, token=ada_token, status=422)
    assert error["error"]["code"] == "invalid_request"


def test_feed_merges_real_message_rows_as_agent_message(world):
    ada = world.agent("Ada")
    bram = world.agent("Bram")
    ada_token = world.credential(ada)
    message_id = uid("message")
    world.call("POST", "messages", {
        "message_id": message_id, "project_id": world.project,
        "from": ada["id"], "to": bram["id"], "type": "inform",
        "thread_id": uid("thread"),
        "content": {"media_type": "text/plain", "text": "Durable hello"},
    }, token=ada_token)
    rich_id = uid("message")
    world.call("POST", "messages", {
        "message_id": rich_id, "project_id": world.project,
        "from": ada["id"], "to": bram["id"], "type": "inform",
        "thread_id": uid("thread2"),
        "content": {"media_type": "application/vnd.hivemind.chat+json",
                    "segments": [{"kind": "text", "text": "Rich hello"}]},
    }, token=ada_token)
    operator_item = world.call("POST", _operator_path(world),
                               {"to": bram["id"], "text": "Operator hello"})

    store = world.app.state.store
    admin_id = store.db.execute(
        "SELECT id FROM principals WHERE role='admin' ORDER BY rowid LIMIT 1").fetchone()[0]
    # A raw message row whose sender is not a live agent in this project is skipped.
    ghost_id = uid("message")
    store.save("message", world.project, admin_id, {
        "id": ghost_id, "project_id": world.project, "from": "ghost", "to": bram["id"],
        "content": {"media_type": "text/plain", "text": "Ghost hello"}})

    data = world.call("GET", _feed_path(world))
    seqs = [item["seq"] for item in data["items"]]
    assert seqs == sorted(seqs)
    merged = [item for item in data["items"]
              if item["kind"] == "agent_message" and item["from"] == ada["id"]]
    assert [item["id"] for item in merged] == [message_id, rich_id]
    assert [item["text"] for item in merged] == ["Durable hello", "Rich hello"]
    for item in merged:
        assert item["to"] == bram["id"] and item["demo"] is False
        assert item["created_at"].endswith("Z")
    assert all(item["id"] != ghost_id for item in data["items"])
    assert any(item["id"] == operator_item["id"] and item["kind"] == "operator"
               for item in data["items"])


def test_after_cursor_pagination_and_limit_bounding(world):
    ada = world.agent("Ada")
    items = [world.call("POST", _operator_path(world),
                        {"to": ada["id"], "text": f"msg {index}"}) for index in range(5)]
    seqs = [item["seq"] for item in items]

    first = world.call("GET", _feed_path(world, "?limit=2"))
    assert [item["text"] for item in first["items"]] == ["msg 3", "msg 4"]
    assert [item["seq"] for item in first["items"]] == seqs[3:]
    assert first["cursor"] == seqs[-1]

    empty = world.call("GET", _feed_path(world, f"?limit=2&after={first['cursor']}"))
    assert empty["items"] == [] and empty["cursor"] == first["cursor"]

    page = world.call("GET", _feed_path(world, f"?limit=2&after={seqs[1]}"))
    assert [item["text"] for item in page["items"]] == ["msg 2", "msg 3"]
    assert [item["seq"] for item in page["items"]] == seqs[2:4]
    assert page["cursor"] == seqs[3]

    walk = world.call("GET", _feed_path(world, "?limit=10&after=0"))
    assert [item["seq"] for item in walk["items"]] == seqs
    assert walk["cursor"] == seqs[-1]

    for query in ("?limit=0", "?limit=201", "?limit=9999", "?after=-1"):
        error = world.call("GET", _feed_path(world, query), status=422)
        assert error["error"]["code"] == "invalid_request"


def test_deleted_rows_are_skipped_in_feed(world):
    ada = world.agent("Ada")
    keep = world.call("POST", _operator_path(world), {"to": ada["id"], "text": "Keep"})
    drop = world.call("POST", _operator_path(world), {"to": ada["id"], "text": "Delete"})
    store = world.app.state.store
    with store.lock:
        admin = dict(store.db.execute(
            "SELECT * FROM principals WHERE role='admin' ORDER BY rowid LIMIT 1").fetchone())
        row = store.raw(drop["id"], "workfloor_message")
    store.delete(drop["id"], admin, row["revision"])
    data = world.call("GET", _feed_path(world))
    assert [item["id"] for item in data["items"]] == [keep["id"]]
    assert data["cursor"] == keep["seq"]


def test_workfloor_chat_is_registered_in_feature_modules(world):
    assert "workfloor_chat" in capabilities.FEATURE_MODULES
    assert "workfloor_chat" in capabilities.INSTALLED_FEATURE_MODULES
    paths = {getattr(route, "path", None) for route in world.app.router.routes}
    assert "/v1/projects/{project_id}/workfloor-messages" in paths
    assert "/v1/agents/{agent_id}/workfloor-messages" in paths
