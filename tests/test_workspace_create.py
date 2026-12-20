"""Administrator workspace creation: POST /v1/projects gates, default board, idempotency."""
from hivemind.storage import uid

TITLE = "Local project"


def test_admin_creates_workspace_with_main_board_and_audit(world):
    store = world.app.state.store
    result = world.call("POST", "projects", {"title": "  Research lab  "})
    assert result["created"] is True
    assert result["title"] == "Research lab"
    project_id = result["project_id"]
    assert project_id.startswith("project_")
    assert result["board_id"].startswith("board_")

    listed = world.call("GET", "projects")
    assert {row["id"]: row["title"] for row in listed}[project_id] == "Research lab"

    boards = world.call("GET", f"boards?project_id={project_id}")
    assert [(board["id"], board["title"]) for board in boards] == [(result["board_id"], "Main board")]

    snapshot = world.call("GET", f"projects/{project_id}/dashboard-snapshot")
    assert [board["id"] for board in snapshot["boards"]] == [result["board_id"]]
    assert snapshot["agents"] == []
    assert len(snapshot["snapshot_cursor"]) == 64

    audit = store.db.execute(
        "SELECT principal, operation, resource FROM audit WHERE operation='create_project' AND resource=?",
        (project_id,)).fetchone()
    assert audit is not None
    assert audit["principal"]

    # The new workspace participates in the normal delete flow.
    deleted = world.call("DELETE", f"projects/{project_id}",
                         {"confirm": True, "expected_title": "Research lab"})
    assert deleted["deleted"] is True
    assert deleted["project_id"] == project_id
    assert store.db.execute("SELECT count(*) FROM projects WHERE id=?", (project_id,)).fetchone()[0] == 0


def test_create_workspace_is_idempotent_by_key(world):
    store = world.app.state.store
    before = store.db.execute("SELECT count(*) FROM projects").fetchone()[0]
    first = world.call("POST", "projects", {"title": "Second workspace"}, key="create-second")
    second = world.call("POST", "projects", {"title": "Second workspace"}, key="create-second")
    assert second == first
    assert store.db.execute("SELECT count(*) FROM projects").fetchone()[0] == before + 1

    conflict = world.call("POST", "projects", {"title": "Different title"},
                          key="create-second", status=409)
    assert conflict["error"]["code"] == "idempotency_conflict"
    assert store.db.execute("SELECT count(*) FROM projects").fetchone()[0] == before + 1

    missing = world.client.request("POST", "/v1/projects", json={"title": "No key"},
                                   headers={"Authorization": "Bearer " + world.owner})
    assert missing.status_code == 422
    assert missing.json()["error"]["code"] == "idempotency_key_required"


def test_create_workspace_validates_title_and_duplicates(world):
    store = world.app.state.store
    before = store.db.execute("SELECT count(*) FROM projects").fetchone()[0]
    for body in ({"title": "   "}, {"title": ""}, {"title": "x" * 121},
                 {"title": "ok", "extra": True}, {}):
        response = world.client.request(
            "POST", "/v1/projects", json=body,
            headers={"Authorization": "Bearer " + world.owner, "Idempotency-Key": uid("key")})
        assert response.status_code == 422, (body, response.text)

    duplicate = world.call("POST", "projects", {"title": TITLE.lower()}, status=409)
    assert duplicate["error"]["code"] == "project_title_exists"
    assert store.db.execute("SELECT count(*) FROM projects").fetchone()[0] == before


def test_create_workspace_requires_administrator(world):
    store = world.app.state.store
    before = store.db.execute("SELECT count(*) FROM projects").fetchone()[0]
    worker = world.agent("Worker")
    tokens = {
        "agent": world.credential(worker),
        "human": world.credential(role="human"),
        "observer": world.credential(role="observer"),
    }
    for role, token in tokens.items():
        forbidden = world.call("POST", "projects", {"title": f"{role} workspace"},
                               token, status=403)
        assert forbidden["error"]["code"] == "administrator_required", role
        visible = world.call("GET", "projects", token=token)
        assert [row["id"] for row in visible] == [world.project], role

    anonymous = world.client.request("POST", "/v1/projects", json={"title": "Anonymous"})
    assert anonymous.status_code == 401
    assert store.db.execute("SELECT count(*) FROM projects").fetchone()[0] == before

    # A non-admin cannot observe a workspace created by the administrator.
    created = world.call("POST", "projects", {"title": "Admin only"})
    for role, token in tokens.items():
        visible = world.call("GET", "projects", token=token)
        assert [row["id"] for row in visible] == [world.project], role
    denied = world.call("GET", f"projects/{created['project_id']}/dashboard-snapshot",
                        token=tokens["agent"], status=404)
    assert denied["error"]["code"] == "not_found"
