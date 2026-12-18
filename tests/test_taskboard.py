"""Taskboard capability tests: canonical cards, ordering, auth and revisions."""
from hivemind import taskboard
from hivemind.storage import uid


def _board(world, **query):
    suffix = "?" + "&".join(f"{key}={value}" for key, value in query.items()) if query else ""
    return world.call("GET", f"projects/{world.project}/taskboard{suffix}")


def test_taskboard_requires_authentication(world):
    response = world.client.get(f"/v1/projects/{world.project}/taskboard")
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "authentication_required"


def test_taskboard_payload_has_canonical_columns_and_empty_state(world):
    board = _board(world)
    assert [column["id"] for column in board["columns"]] == [
        "backlog", "todo", "in_progress", "review", "done"]
    assert board["tasks"] == []
    assert board["counts"] == {"backlog": 0, "todo": 0, "in_progress": 0, "review": 0, "done": 0}
    assert board["truncated"] is False
    assert board["limits"]["tasks"] == 1000
    assert "snapshot_cursor" in board
    assert board["project_id"] == world.project


def test_taskboard_create_list_update_move_delete(world):
    ada = world.agent("Ada")
    first = world.call("POST", f"projects/{world.project}/taskboard-tasks", {
        "title": "  Ship login  ", "description": "wire the form", "column": "todo",
        "priority": "high", "labels": ["frontend", "auth", "frontend"], "assignee_id": ada["id"],
        "due_date": "2026-12-31",
    })
    assert first["id"].startswith("taskboard_task_")
    assert first["title"] == "Ship login"
    assert first["column"] == "todo" and first["position"] == 0
    assert first["priority"] == "high"
    assert first["labels"] == ["frontend", "auth"]
    assert first["assignee_id"] == ada["id"]
    assert first["due_date"] == "2026-12-31"
    assert first["created_by"] == {"kind": "operator", "agent_id": None}
    assert first["revision"] == 1

    second = world.call("POST", f"projects/{world.project}/taskboard-tasks", {
        "title": "Write tests", "column": "todo", "priority": "low"})
    assert second["position"] == 1
    third = world.call("POST", f"projects/{world.project}/taskboard-tasks", {
        "title": "Backlog item"})
    assert third["column"] == "backlog" and third["position"] == 0

    board = _board(world)
    assert [task["id"] for task in board["tasks"]] == [third["id"], first["id"], second["id"]]
    assert board["counts"]["todo"] == 2 and board["counts"]["backlog"] == 1
    assert board["agents"] == [{"id": ada["id"], "display_name": "Ada", "zone": None}]

    updated = world.call("PATCH", f"taskboard-tasks/{first['id']}", {
        "expected_revision": first["revision"], "title": "Ship login v2",
        "description": "updated", "priority": "urgent", "labels": ["auth"],
        "assignee_id": None, "due_date": None,
    })
    assert updated["revision"] == 2
    assert updated["title"] == "Ship login v2"
    assert updated["priority"] == "urgent" and updated["labels"] == ["auth"]
    assert updated["assignee_id"] is None and updated["due_date"] is None
    assert updated["column"] == "todo" and updated["position"] == 0

    # Move first to the top of review; positions renumber in both columns.
    moved = world.call("POST", f"taskboard-tasks/{first['id']}:move", {
        "column": "review", "index": 0, "expected_revision": updated["revision"]})
    assert moved["column"] == "review" and moved["position"] == 0
    board = _board(world)
    todo = [task["id"] for task in board["tasks"] if task["column"] == "todo"]
    assert todo == [second["id"]]
    assert next(task for task in board["tasks"] if task["id"] == second["id"])["position"] == 0

    # Reorder within review by moving second into review at index 0.
    current_second = next(task for task in board["tasks"] if task["id"] == second["id"])
    moved_second = world.call("POST", f"taskboard-tasks/{second['id']}:move", {
        "column": "review", "index": 0, "expected_revision": current_second["revision"]})
    assert moved_second["column"] == "review" and moved_second["position"] == 0
    board = _board(world)
    review = [(task["id"], task["position"]) for task in board["tasks"] if task["column"] == "review"]
    assert review == [(second["id"], 0), (first["id"], 1)]

    deleted = world.call("DELETE", f"taskboard-tasks/{first['id']}", {
        "expected_revision": next(task for task in board["tasks"]
                                   if task["id"] == first["id"])["revision"]})
    assert deleted == {"deleted": True, "id": first["id"]}
    assert all(task["id"] != first["id"] for task in _board(world)["tasks"])


def test_taskboard_validation_foreign_assignee_and_revision_conflict(world):
    error = world.call("POST", f"projects/{world.project}/taskboard-tasks",
                       {"title": "   "}, status=422)
    assert error["error"]["code"] == "invalid_request"
    error = world.call("POST", f"projects/{world.project}/taskboard-tasks",
                       {"title": "Bad date", "due_date": "2026-02-30"}, status=422)
    assert error["error"]["code"] == "invalid_request"
    error = world.call("POST", f"projects/{world.project}/taskboard-tasks",
                       {"title": "Bad column", "column": "blocked"}, status=422)
    assert error["error"]["code"] == "invalid_request"
    error = world.call("POST", f"projects/{world.project}/taskboard-tasks",
                       {"title": "Bad priority", "priority": "critical"}, status=422)
    assert error["error"]["code"] == "invalid_request"
    error = world.call("POST", f"projects/{world.project}/taskboard-tasks",
                       {"title": "Too many labels", "labels": [f"l{i}" for i in range(9)]},
                       status=422)
    assert error["error"]["code"] == "invalid_request"

    # Unknown agent and foreign-project agent are both 404.
    error = world.call("POST", f"projects/{world.project}/taskboard-tasks",
                       {"title": "Ghost", "assignee_id": uid("agent")}, status=404)
    assert error["error"]["code"] == "not_found"
    other = uid("project")
    store = world.app.state.store
    with store.transaction():
        store.db.execute("INSERT INTO projects(id, title) VALUES(?, ?)", (other, "Other"))
    foreign = world.call("POST", "agents", {"project_id": other, "display_name": "Foreign"})
    error = world.call("POST", f"projects/{world.project}/taskboard-tasks",
                       {"title": "Foreign", "assignee_id": foreign["id"]}, status=404)
    assert error["error"]["code"] == "not_found"

    task = world.call("POST", f"projects/{world.project}/taskboard-tasks", {"title": "One"})
    error = world.call("PATCH", f"taskboard-tasks/{task['id']}",
                       {"expected_revision": task["revision"] + 1, "title": "Stale"}, status=412)
    assert error["error"]["code"] == "revision_conflict"
    error = world.call("PATCH", f"taskboard-tasks/{task['id']}",
                       {"expected_revision": task["revision"], "title": None}, status=422)
    assert error["error"]["code"] == "invalid_request"
    error = world.call("POST", f"taskboard-tasks/{task['id']}:move",
                       {"column": "done", "index": 0, "expected_revision": task["revision"] + 1},
                       status=412)
    assert error["error"]["code"] == "revision_conflict"
    error = world.call("DELETE", f"taskboard-tasks/{task['id']}",
                       {"expected_revision": task["revision"] + 1}, status=412)
    assert error["error"]["code"] == "revision_conflict"


def test_taskboard_idempotency_and_agent_principal(world):
    ada = world.agent("Ada")
    token = world.credential(ada)
    body = {"title": "Agent card", "column": "backlog"}
    first = world.call("POST", f"projects/{world.project}/taskboard-tasks", body,
                       token=token, key="tb-key-1")
    second = world.call("POST", f"projects/{world.project}/taskboard-tasks", body,
                        token=token, key="tb-key-1")
    assert first == second
    assert first["created_by"] == {"kind": "agent", "agent_id": ada["id"]}
    error = world.call("POST", f"projects/{world.project}/taskboard-tasks",
                       {"title": "Different"}, token=token, key="tb-key-1", status=409)
    assert error["error"]["code"] == "idempotency_conflict"

    # Agent with project access can read and move its card.
    board = world.call("GET", f"projects/{world.project}/taskboard", token=token)
    assert any(task["id"] == first["id"] for task in board["tasks"])
    moved = world.call("POST", f"taskboard-tasks/{first['id']}:move",
                       {"column": "done", "index": 0, "expected_revision": first["revision"]},
                       token=token)
    assert moved["column"] == "done"

    # A foreign-project principal is refused for reads and writes.
    other = uid("project")
    store = world.app.state.store
    with store.transaction():
        store.db.execute("INSERT INTO projects(id, title) VALUES(?, ?)", (other, "Other"))
    outsider = world.call("POST", "agents", {"project_id": other, "display_name": "Outsider"})
    outsider_token = world.credential(outsider, project=other)
    error = world.call("GET", f"projects/{world.project}/taskboard",
                       token=outsider_token, status=404)
    assert error["error"]["code"] == "not_found"
    # An operator-owned card cannot be deleted by a non-owner agent principal.
    operator_task = world.call("POST", f"projects/{world.project}/taskboard-tasks",
                               {"title": "Owner only"})
    error = world.call("DELETE", f"taskboard-tasks/{operator_task['id']}",
                       {"expected_revision": operator_task["revision"]},
                       token=token, status=403)
    assert error["error"]["code"] == "forbidden"


def test_taskboard_observer_is_read_only(world):
    observer = world.credential(role="observer")
    card = world.call("POST", f"projects/{world.project}/taskboard-tasks", {"title": "Read me"})
    board = world.call("GET", f"projects/{world.project}/taskboard", token=observer)
    assert [task["id"] for task in board["tasks"]] == [card["id"]]
    for method, path, body in (
        ("POST", f"projects/{world.project}/taskboard-tasks", {"title": "Nope"}),
        ("PATCH", f"taskboard-tasks/{card['id']}",
         {"expected_revision": card["revision"], "title": "Nope"}),
        ("POST", f"taskboard-tasks/{card['id']}:move",
         {"column": "done", "index": 0, "expected_revision": card["revision"]}),
        ("DELETE", f"taskboard-tasks/{card['id']}", {"expected_revision": card["revision"]}),
    ):
        error = world.call(method, path, body, token=observer, status=403)
        assert error["error"]["code"] == "forbidden"
    assert _board(world)["tasks"][0]["title"] == "Read me"


def test_taskboard_patch_column_moves_and_renumbers_like_move(world):
    first = world.call("POST", f"projects/{world.project}/taskboard-tasks",
                       {"title": "A", "column": "todo"})
    second = world.call("POST", f"projects/{world.project}/taskboard-tasks",
                        {"title": "B", "column": "done"})
    third = world.call("POST", f"projects/{world.project}/taskboard-tasks",
                       {"title": "C", "column": "todo"})
    moved = world.call("PATCH", f"taskboard-tasks/{first['id']}", {
        "expected_revision": first["revision"], "column": "done", "title": "A moved"})
    assert moved["column"] == "done" and moved["position"] == 1
    assert moved["title"] == "A moved" and moved["revision"] == 2
    board = _board(world)
    todo = [(task["id"], task["position"]) for task in board["tasks"] if task["column"] == "todo"]
    done = [(task["id"], task["position"]) for task in board["tasks"] if task["column"] == "done"]
    assert todo == [(third["id"], 0)]
    assert done == [(second["id"], 0), (first["id"], 1)]


def test_taskboard_explicit_position_normalizes_only_that_column(world):
    first = world.call("POST", f"projects/{world.project}/taskboard-tasks",
                       {"title": "First", "column": "backlog"})
    inserted = world.call("POST", f"projects/{world.project}/taskboard-tasks",
                          {"title": "Inserted", "column": "backlog", "position": 0})
    third = world.call("POST", f"projects/{world.project}/taskboard-tasks",
                       {"title": "Appended", "column": "backlog", "position": 99})
    board = _board(world)
    backlog = [(task["title"], task["position"]) for task in board["tasks"]
               if task["column"] == "backlog"]
    assert backlog == [("Inserted", 0), ("First", 1), ("Appended", 2)]
    assert inserted["position"] == 0 and third["position"] == 2
    assert first["id"] != inserted["id"]


def test_taskboard_move_leaves_unaffected_column_revisions_alone(world):
    first = world.call("POST", f"projects/{world.project}/taskboard-tasks",
                       {"title": "Todo one", "column": "todo"})
    second = world.call("POST", f"projects/{world.project}/taskboard-tasks",
                        {"title": "Todo two", "column": "todo"})
    done_one = world.call("POST", f"projects/{world.project}/taskboard-tasks",
                          {"title": "Done one", "column": "done"})
    done_two = world.call("POST", f"projects/{world.project}/taskboard-tasks",
                          {"title": "Done two", "column": "done"})
    # Create position drift in an unaffected column directly through the store.
    store = world.app.state.store
    row = store.raw(second["id"], "taskboard_task")
    import json
    body = json.loads(row["body"])
    body["position"] = 0
    store.save("taskboard_task", world.project, row["owner"], body, expected=row["revision"])
    before = {task["id"]: task["revision"] for task in _board(world)["tasks"]}
    moved = world.call("POST", f"taskboard-tasks/{done_one['id']}:move", {
        "column": "done", "index": 1, "expected_revision": done_one["revision"]})
    assert moved["position"] == 1
    after = {task["id"]: task["revision"] for task in _board(world)["tasks"]}
    assert after[first["id"]] == before[first["id"]]
    assert after[second["id"]] == before[second["id"]]
    board = _board(world)
    assert [(task["id"], task["position"]) for task in board["tasks"]
            if task["column"] == "done"] == [(done_two["id"], 0), (done_one["id"], 1)]


def test_taskboard_truncation_is_reported_with_small_bound(world, monkeypatch):
    monkeypatch.setattr(taskboard, "MAX_TASKS", 1)
    world.call("POST", f"projects/{world.project}/taskboard-tasks", {"title": "One"})
    world.call("POST", f"projects/{world.project}/taskboard-tasks", {"title": "Two"})
    board = _board(world)
    assert board["truncated"] is True
    assert len(board["tasks"]) == 1
    assert board["limits"]["tasks"] == 1
