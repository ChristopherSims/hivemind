"""Whiteboard capability tests: sticky-note CRUD, bounds, revisions and auth."""
from hivemind import whiteboard
from hivemind.storage import uid


def _board(world):
    return world.call("GET", f"projects/{world.project}/whiteboard")


def test_whiteboard_requires_authentication(world):
    response = world.client.get(f"/v1/projects/{world.project}/whiteboard")
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "authentication_required"


def test_whiteboard_create_edit_position_delete(world):
    board = _board(world)
    assert board["notes"] == []
    assert board["counts"] == {"total": 0, "by_color": {
        "yellow": 0, "blue": 0, "pink": 0, "green": 0, "purple": 0, "orange": 0}}
    assert board["truncated"] is False and "snapshot_cursor" in board

    note = world.call("POST", f"projects/{world.project}/whiteboard-notes", {
        "text": "First idea", "color": "blue", "x": 12, "y": 34, "width": 260, "height": 180})
    assert note["id"].startswith("whiteboard_note_")
    assert note["text"] == "First idea" and note["color"] == "blue"
    assert (note["x"], note["y"], note["width"], note["height"]) == (12, 34, 260, 180)
    assert note["created_by"] == {"kind": "operator", "agent_id": None}
    second = world.call("POST", f"projects/{world.project}/whiteboard-notes", {})
    assert second["color"] == "yellow" and second["text"] == ""
    assert (second["x"], second["y"], second["width"], second["height"]) == (40, 40, 240, 170)

    moved = world.call("PATCH", f"whiteboard-notes/{note['id']}", {
        "expected_revision": note["revision"], "x": 500, "y": 420, "color": "pink"})
    assert moved["revision"] == 2
    assert (moved["x"], moved["y"]) == (500, 420) and moved["color"] == "pink"
    assert moved["text"] == "First idea"

    edited = world.call("PATCH", f"whiteboard-notes/{note['id']}", {
        "expected_revision": moved["revision"], "text": "Line one\r\nLine two  "})
    assert edited["revision"] == 3
    assert edited["text"] == "Line one\nLine two"

    board = _board(world)
    assert [item["id"] for item in board["notes"]] == [note["id"], second["id"]] or \
        {item["id"] for item in board["notes"]} == {note["id"], second["id"]}
    assert board["counts"]["total"] == 2 and board["counts"]["by_color"]["pink"] == 1

    removed = world.call("DELETE", f"whiteboard-notes/{note['id']}",
                         {"expected_revision": edited["revision"]})
    assert removed == {"deleted": True, "id": note["id"]}
    assert [item["id"] for item in _board(world)["notes"]] == [second["id"]]
    error = world.call("DELETE", f"whiteboard-notes/{note['id']}",
                       {"expected_revision": edited["revision"]}, status=404)
    assert error["error"]["code"] == "not_found"


def test_whiteboard_validation_revision_and_idempotency(world):
    error = world.call("POST", f"projects/{world.project}/whiteboard-notes",
                       {"color": "rainbow"}, status=422)
    assert error["error"]["code"] == "invalid_request"
    error = world.call("POST", f"projects/{world.project}/whiteboard-notes",
                       {"x": 10001}, status=422)
    assert error["error"]["code"] == "invalid_request"
    error = world.call("POST", f"projects/{world.project}/whiteboard-notes",
                       {"width": 100}, status=422)
    assert error["error"]["code"] == "invalid_request"
    error = world.call("POST", f"projects/{world.project}/whiteboard-notes",
                       {"text": "x" * 2001}, status=422)
    assert error["error"]["code"] == "invalid_request"

    note = world.call("POST", f"projects/{world.project}/whiteboard-notes",
                      {"text": "Sticky"}, key="wb-key-1")
    replay = world.call("POST", f"projects/{world.project}/whiteboard-notes",
                        {"text": "Sticky"}, key="wb-key-1")
    assert replay == note
    error = world.call("POST", f"projects/{world.project}/whiteboard-notes",
                       {"text": "Other"}, key="wb-key-1", status=409)
    assert error["error"]["code"] == "idempotency_conflict"
    error = world.call("PATCH", f"whiteboard-notes/{note['id']}",
                       {"expected_revision": note["revision"] + 1, "x": 1}, status=412)
    assert error["error"]["code"] == "revision_conflict"
    error = world.call("PATCH", f"whiteboard-notes/{note['id']}",
                       {"expected_revision": note["revision"], "color": None}, status=422)
    assert error["error"]["code"] == "invalid_request"


def test_whiteboard_agent_access_and_foreign_project(world):
    ada = world.agent("Ada")
    token = world.credential(ada)
    note = world.call("POST", f"projects/{world.project}/whiteboard-notes",
                      {"text": "Agent note"}, token=token)
    assert note["created_by"] == {"kind": "agent", "agent_id": ada["id"]}
    board = world.call("GET", f"projects/{world.project}/whiteboard", token=token)
    assert any(item["id"] == note["id"] for item in board["notes"])

    other = uid("project")
    store = world.app.state.store
    with store.transaction():
        store.db.execute("INSERT INTO projects(id, title) VALUES(?, ?)", (other, "Other"))
    outsider = world.call("POST", "agents", {"project_id": other, "display_name": "Outsider"})
    outsider_token = world.credential(outsider, project=other)
    error = world.call("GET", f"projects/{world.project}/whiteboard",
                       token=outsider_token, status=404)
    assert error["error"]["code"] == "not_found"


def test_whiteboard_observer_is_read_only(world):
    observer = world.credential(role="observer")
    note = world.call("POST", f"projects/{world.project}/whiteboard-notes", {"text": "Read only"})
    board = world.call("GET", f"projects/{world.project}/whiteboard", token=observer)
    assert [item["id"] for item in board["notes"]] == [note["id"]]
    for method, path, body in (
        ("POST", f"projects/{world.project}/whiteboard-notes", {"text": "Nope"}),
        ("PATCH", f"whiteboard-notes/{note['id']}",
         {"expected_revision": note["revision"], "text": "Nope"}),
        ("DELETE", f"whiteboard-notes/{note['id']}", {"expected_revision": note["revision"]}),
    ):
        error = world.call(method, path, body, token=observer, status=403)
        assert error["error"]["code"] == "forbidden"
    assert _board(world)["notes"][0]["text"] == "Read only"


def test_whiteboard_truncation_is_reported_with_small_bound(world, monkeypatch):
    monkeypatch.setattr(whiteboard, "MAX_NOTES", 1)
    world.call("POST", f"projects/{world.project}/whiteboard-notes", {"text": "One"})
    world.call("POST", f"projects/{world.project}/whiteboard-notes", {"text": "Two"})
    board = _board(world)
    assert board["truncated"] is True
    assert len(board["notes"]) == 1
    assert board["limits"]["notes"] == 1
