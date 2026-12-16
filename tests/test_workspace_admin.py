"""Administrator-only workspace deletion: gates, cascade, last-workspace guard."""
import sqlite3
from pathlib import Path

from hivemind.activity_stream import ActivityStreamHub, ActivityStreamPolicy
from hivemind.indexes import vector_blob
from hivemind.message_push import MessagePushHub, MessagePushPolicy
from hivemind.storage import uid

TITLE = "Local project"
SECOND_TITLE = "Second workspace"


def _second_project(world, title=SECOND_TITLE):
    """Insert a second project row plus its admin principal (world.credential)."""
    store = world.app.state.store
    project = uid("project")
    with store.transaction():
        store.db.execute("INSERT INTO projects(id,title) VALUES(?,?)", (project, title))
    token = world.credential(role="admin", project=project)
    return project, token


def _principal_id(world, project):
    row = world.app.state.store.db.execute(
        "SELECT id FROM principals WHERE project=? ORDER BY rowid LIMIT 1", (project,)).fetchone()
    assert row is not None
    return row[0]


def _seed_board(world, project):
    store = world.app.state.store
    owner = _principal_id(world, project)
    return store.save("board", project, owner,
                      {"id": uid("board"), "project_id": project, "title": "Second board"})


def _seed_memory_tables(store):
    """Create the memory mirror/provider tables (as the memory bridge does) and
    return the insert helpers bound to the real column layouts."""
    with store.transaction():
        store.db.execute(
            "CREATE TABLE IF NOT EXISTS memory_mirrors("
            "effect_key TEXT PRIMARY KEY,project TEXT,adapter TEXT,memory TEXT,"
            "state TEXT,receipt TEXT,binding TEXT,snapshot_hash TEXT,"
            "content_hash TEXT,owner TEXT,last_sync_state TEXT)")
        store.db.execute(
            "CREATE TABLE IF NOT EXISTS memory_provider_imports("
            "fingerprint TEXT PRIMARY KEY,memory TEXT NOT NULL)")

    def mirror(project, memory, state="done"):
        with store.transaction():
            store.db.execute(
                "INSERT INTO memory_mirrors(effect_key,project,adapter,memory,state,receipt)"
                " VALUES(?,?,?,?,?,?)", (uid("mirror"), project, "adapter", memory, state, "receipt"))

    def imported(memory):
        with store.transaction():
            store.db.execute(
                "INSERT INTO memory_provider_imports(fingerprint,memory) VALUES(?,?)",
                (uid("fingerprint"), memory))

    return mirror, imported


def _seed_sidecars(world, projects):
    """Populate the activity-stream and message-push sidecar SQLite files using
    the real hubs (their real schemas) for each project; return their paths."""
    directory = Path(world.app.state.store.directory)
    activity_path = directory / "activity-stream.sqlite"
    push_path = directory / "message-push.sqlite"
    activity = ActivityStreamHub(activity_path, ActivityStreamPolicy(enabled=True))
    push = MessagePushHub(push_path, MessagePushPolicy(enabled=True))
    try:
        for index, project in enumerate(projects, start=1):
            agent_id = uid("agent")
            activity.publish(project, "shared", None, "status", source_seq=index)
            activity.publish(project, f"agent:{agent_id}", agent_id, "task", source_seq=index)
            push.publish(project, agent_id, "message", uid("message"), source_seq=index)
    finally:
        activity.close()
        push.close()
    return activity_path, push_path


def test_delete_project_auth_and_validation_gates(world):
    store = world.app.state.store
    world.agent("Alpha")
    worker = world.agent("Worker")
    agent_token = world.credential(worker)

    anonymous = world.client.request("DELETE", f"/v1/projects/{world.project}",
                                     json={"confirm": True, "expected_title": TITLE})
    assert anonymous.status_code == 401

    forbidden = world.call("DELETE", f"projects/{world.project}",
                           {"confirm": True, "expected_title": TITLE}, agent_token, status=403)
    assert forbidden["error"]["code"] == "administrator_required"

    missing = world.call("DELETE", "projects/project_missing", {"confirm": True}, status=404)
    assert missing["error"]["code"] == "not_found"

    unconfirmed = world.call("DELETE", f"projects/{world.project}", {}, status=400)
    assert unconfirmed["error"]["code"] == "project_delete_confirmation_required"

    false_confirm = world.call("DELETE", f"projects/{world.project}",
                               {"confirm": False, "expected_title": TITLE}, status=400)
    assert false_confirm["error"]["code"] == "project_delete_confirmation_required"

    mismatch = world.call("DELETE", f"projects/{world.project}",
                          {"confirm": True, "expected_title": "Wrong title"}, status=409)
    assert mismatch["error"]["code"] == "project_title_mismatch"

    last = world.call("DELETE", f"projects/{world.project}",
                      {"confirm": True, "expected_title": TITLE}, status=409)
    assert last["error"]["code"] == "last_project_requires_reinit"

    # Nothing was deleted by any refused request.
    assert store.db.execute("SELECT count(*) FROM projects").fetchone()[0] == 1
    assert store.db.execute("SELECT count(*) FROM resources WHERE project=?",
                            (world.project,)).fetchone()[0] > 0
    assert store.db.execute("SELECT count(*) FROM principals WHERE project=?",
                            (world.project,)).fetchone()[0] >= 1


def test_delete_project_cascades_and_leaves_other_workspace(world):
    store = world.app.state.store
    agent = world.agent("Alpha")
    world.post("A finding that should be wiped with its workspace")
    admin1 = _principal_id(world, world.project)
    with store.transaction():
        store.db.execute("INSERT INTO sessions(hash, principal, csrf_hash, expires) VALUES(?,?,?,?)",
                         (uid("session"), admin1, "csrf-hash", 9_999_999_999.0))
    assert store.db.execute("SELECT count(*) FROM sessions WHERE principal=?",
                            (admin1,)).fetchone()[0] == 1

    project2, token2 = _second_project(world)
    board2 = _seed_board(world, project2)
    principal2 = _principal_id(world, project2)

    result = world.call("DELETE", f"projects/{world.project}",
                        {"confirm": True, "expected_title": TITLE})
    assert result["deleted"] is True
    assert result["project_id"] == world.project
    assert result["title"] == TITLE
    assert result["graph"] in ("purged", "none")
    # The acting admin belonged to the deleted project.
    assert result["caller_removed"] is True
    assert result["sidecar_errors"] == []

    wiped = result["wiped"]
    for key in ("resources", "versions", "principals", "jobs", "lexical",
                "commands", "sessions", "projects"):
        assert isinstance(wiped[key], int) and wiped[key] > 0, key

    # The project's own rows are gone.
    for table, where, arg in (
            ("resources", "project=?", world.project),
            ("jobs", "project=?", world.project),
            ("lexical", "project=?", world.project),
            ("events", "project=?", world.project),
            ("versions", "id=?", agent["id"]),
            ("sessions", "principal=?", admin1),
            ("commands", "principal=?", admin1),
            ("principals", "project=?", world.project),
            ("projects", "id=?", world.project)):
        assert store.db.execute(f"SELECT count(*) FROM {table} WHERE {where}",
                                (arg,)).fetchone()[0] == 0, table

    # The other workspace is untouched.
    assert store.db.execute("SELECT count(*) FROM projects").fetchone()[0] == 1
    assert store.db.execute("SELECT count(*) FROM resources WHERE project=?",
                            (project2,)).fetchone()[0] >= 1
    assert store.db.execute("SELECT count(*) FROM principals WHERE project=?",
                            (project2,)).fetchone()[0] >= 1
    assert store.db.execute("SELECT count(*) FROM versions WHERE id=?",
                            (board2["id"],)).fetchone()[0] >= 1
    assert store.db.execute("SELECT id, title FROM projects WHERE id=?",
                            (project2,)).fetchone() is not None
    assert principal2 is not None

    # The deleted workspace's admin token is invalid; the surviving one lists one project.
    gone = world.call("GET", "projects", token=world.owner, status=401)
    assert gone["error"]["code"] == "authentication_required"
    listing = world.call("GET", "projects", token=token2)
    assert listing == [{"id": project2, "title": SECOND_TITLE}]

    # Audit trail records the deletion and keeps the surviving principal as actor.
    audit_rows = store.db.execute(
        "SELECT principal, resource FROM audit WHERE operation='delete_project'").fetchall()
    assert len(audit_rows) == 1
    assert audit_rows[0]["principal"] == admin1
    assert audit_rows[0]["resource"] == world.project

    # A second delete of the same project is a plain 404.
    again = world.call("DELETE", f"projects/{world.project}",
                       {"confirm": True, "expected_title": TITLE}, token2, status=404)
    assert again["error"]["code"] == "not_found"

    # The surviving (now last) workspace cannot be deleted either.
    last = world.call("DELETE", f"projects/{project2}",
                      {"confirm": True, "expected_title": SECOND_TITLE}, token2, status=409)
    assert last["error"]["code"] == "last_project_requires_reinit"
    assert store.db.execute("SELECT count(*) FROM projects WHERE id=?",
                            (project2,)).fetchone()[0] == 1


def test_delete_project_removes_vector_rows(world):
    store = world.app.state.store
    agent = world.agent("Embedded")
    project2, token2 = _second_project(world)
    board2 = _seed_board(world, project2)
    embedding = vector_blob([1.0] + [0.0] * 767)
    with store.transaction():
        cursor = store.db.execute(
            "INSERT INTO vector_chunks(resource,revision,project,chunk,text) VALUES(?,?,?,?,?)",
            (agent["id"], 1, world.project, 0, "alpha chunk"))
        chunk = cursor.lastrowid
        store.db.execute("INSERT INTO vectors(chunk_id,embedding,project) VALUES(?,?,?)",
                         (chunk, embedding, world.project))
        other = store.db.execute(
            "INSERT INTO vector_chunks(resource,revision,project,chunk,text) VALUES(?,?,?,?,?)",
            (board2["id"], 1, project2, 0, "second workspace chunk"))
        other_chunk = other.lastrowid
        store.db.execute("INSERT INTO vectors(chunk_id,embedding,project) VALUES(?,?,?)",
                         (other_chunk, embedding, project2))
    assert store.db.execute("SELECT count(*) FROM vectors WHERE chunk_id=?",
                            (chunk,)).fetchone()[0] == 1

    result = world.call("DELETE", f"projects/{world.project}",
                        {"confirm": True, "expected_title": TITLE}, token2)
    # The acting admin belongs to project2, not the deleted workspace.
    assert result["caller_removed"] is False
    assert result["wiped"]["vector_chunks"] == 1
    assert result["wiped"]["vectors"] == 1
    assert store.db.execute("SELECT count(*) FROM vector_chunks WHERE project=?",
                            (world.project,)).fetchone()[0] == 0
    assert store.db.execute("SELECT count(*) FROM vectors WHERE chunk_id=?",
                            (chunk,)).fetchone()[0] == 0
    # The other workspace's vector rows remain intact.
    assert store.db.execute("SELECT count(*) FROM vector_chunks WHERE project=?",
                            (project2,)).fetchone()[0] == 1
    assert store.db.execute("SELECT count(*) FROM vectors WHERE chunk_id=?",
                            (other_chunk,)).fetchone()[0] == 1


def test_delete_project_removes_memory_mirrors_and_provider_imports(world):
    store = world.app.state.store
    agent = world.agent("Mirrored")
    project2, token2 = _second_project(world)
    board2 = _seed_board(world, project2)
    mirror, imported = _seed_memory_tables(store)
    mirror(world.project, agent["id"])
    mirror(project2, board2["id"], state="reserved")
    imported(agent["id"])
    imported(board2["id"])

    result = world.call("DELETE", f"projects/{world.project}",
                        {"confirm": True, "expected_title": TITLE}, token2)
    wiped = result["wiped"]
    assert wiped["memory_mirrors"] == 1
    assert wiped["memory_provider_imports"] == 1

    assert store.db.execute("SELECT count(*) FROM memory_mirrors WHERE project=?",
                            (world.project,)).fetchone()[0] == 0
    assert store.db.execute("SELECT count(*) FROM memory_provider_imports WHERE memory=?",
                            (agent["id"],)).fetchone()[0] == 0
    # The other workspace's mirror and import rows are untouched.
    remaining_mirror = store.db.execute(
        "SELECT project, memory FROM memory_mirrors").fetchall()
    assert [(row["project"], row["memory"]) for row in remaining_mirror] == [(project2, board2["id"])]
    remaining_import = store.db.execute(
        "SELECT memory FROM memory_provider_imports").fetchall()
    assert [row["memory"] for row in remaining_import] == [board2["id"]]


def test_delete_project_purges_sidecar_stores(world):
    world.agent("Alpha")
    project2, token2 = _second_project(world)
    activity_path, push_path = _seed_sidecars(world, (world.project, project2))

    result = world.call("DELETE", f"projects/{world.project}",
                        {"confirm": True, "expected_title": TITLE}, token2)
    assert result["sidecar_errors"] == []
    wiped = result["wiped"]
    assert wiped["activity_stream_events"] == 2
    assert wiped["activity_stream_cursors"] == 2
    assert wiped["activity_stream_log"] == 1
    assert wiped["message_push_events"] == 1
    assert wiped["message_push_cursors"] == 1

    def counts(path, table):
        connection = sqlite3.connect(path)
        try:
            return dict(connection.execute(
                f"SELECT project_id, count(*) FROM {table} GROUP BY project_id").fetchall())
        finally:
            connection.close()

    assert world.project not in counts(activity_path, "activity_events")
    assert world.project not in counts(activity_path, "scope_cursors")
    assert world.project not in counts(activity_path, "project_log")
    assert counts(activity_path, "activity_events")[project2] == 2
    assert counts(activity_path, "scope_cursors")[project2] == 2
    assert counts(activity_path, "project_log")[project2] == 1
    assert world.project not in counts(push_path, "push_events")
    assert world.project not in counts(push_path, "agent_cursors")
    assert counts(push_path, "push_events")[project2] == 1
    assert counts(push_path, "agent_cursors")[project2] == 1


def test_delete_project_reports_caller_removed_true_for_own_admin(world):
    project2, token2 = _second_project(world)
    _seed_board(world, project2)

    # admin2 (whose principal belongs to project2) deletes project2.
    result = world.call("DELETE", f"projects/{project2}",
                        {"confirm": True, "expected_title": SECOND_TITLE}, token2)
    assert result["deleted"] is True
    assert result["caller_removed"] is True
    gone = world.call("GET", "projects", token=token2, status=401)
    assert gone["error"]["code"] == "authentication_required"
    # The surviving project's admin token still works.
    assert len(world.call("GET", "projects")) == 1


def test_delete_project_reports_caller_removed_false_for_foreign_admin(world):
    store = world.app.state.store
    project2, token2 = _second_project(world)
    project3, token3 = _second_project(world, title="Third workspace")
    board3 = _seed_board(world, project3)

    # The project 1 admin deletes project 3.
    result = world.call("DELETE", f"projects/{project3}",
                        {"confirm": True, "expected_title": "Third workspace"})
    assert result["deleted"] is True
    assert result["caller_removed"] is False
    assert store.db.execute("SELECT count(*) FROM projects WHERE id=?",
                            (project3,)).fetchone()[0] == 0
    assert store.db.execute("SELECT count(*) FROM versions WHERE id=?",
                            (board3["id"],)).fetchone()[0] == 0
    # The caller is still authenticated; the deleted project's admin token is not.
    assert len(world.call("GET", "projects")) == 2
    gone = world.call("GET", "projects", token=token3, status=401)
    assert gone["error"]["code"] == "authentication_required"
    assert len(world.call("GET", "projects", token=token2)) == 2


def test_delete_project_failed_cascade_rolls_back_and_reports_error(world):
    store = world.app.state.store
    world.agent("Alpha")
    world.post("A finding that must survive a failed delete")
    admin1 = _principal_id(world, world.project)
    with store.transaction():
        store.db.execute("INSERT INTO sessions(hash, principal, csrf_hash, expires) VALUES(?,?,?,?)",
                         (uid("session"), admin1, "csrf-hash", 9_999_999_999.0))
    project2, token2 = _second_project(world)
    activity_path, push_path = _seed_sidecars(world, (world.project, project2))
    before_resources = store.db.execute(
        "SELECT count(*) FROM resources WHERE project=?", (world.project,)).fetchone()[0]
    before_versions = store.db.execute(
        "SELECT count(*) FROM versions WHERE id IN (SELECT id FROM resources WHERE project=?)",
        (world.project,)).fetchone()[0]
    assert before_resources > 0 and before_versions > 0

    with store.transaction():
        store.db.execute(
            "CREATE TRIGGER block_project_delete BEFORE DELETE ON resources "
            f"WHEN OLD.project = '{world.project}' "
            "BEGIN SELECT RAISE(ABORT, 'blocked for test'); END")
    try:
        failure = world.call("DELETE", f"projects/{world.project}",
                             {"confirm": True, "expected_title": TITLE}, status=500)
        assert failure["error"]["code"] == "project_delete_failed"
    finally:
        with store.transaction():
            store.db.execute("DROP TRIGGER IF EXISTS block_project_delete")

    # Nothing was partially wiped and no audit row was written.
    assert store.db.execute("SELECT count(*) FROM projects WHERE id=?",
                            (world.project,)).fetchone()[0] == 1
    assert store.db.execute("SELECT count(*) FROM resources WHERE project=?",
                            (world.project,)).fetchone()[0] == before_resources
    assert store.db.execute(
        "SELECT count(*) FROM versions WHERE id IN (SELECT id FROM resources WHERE project=?)",
        (world.project,)).fetchone()[0] == before_versions
    assert store.db.execute("SELECT count(*) FROM principals WHERE project=?",
                            (world.project,)).fetchone()[0] >= 1
    assert store.db.execute("SELECT count(*) FROM sessions WHERE principal=?",
                            (admin1,)).fetchone()[0] == 1
    assert store.db.execute(
        "SELECT count(*) FROM audit WHERE operation='delete_project'").fetchone()[0] == 0
    assert store.db.execute("SELECT count(*) FROM projects WHERE id=?",
                            (project2,)).fetchone()[0] == 1
    # Sidecars are only purged after a successful canonical commit.
    connection = sqlite3.connect(activity_path)
    try:
        assert connection.execute("SELECT count(*) FROM activity_events WHERE project_id=?",
                                  (world.project,)).fetchone()[0] == 2
    finally:
        connection.close()
    connection = sqlite3.connect(push_path)
    try:
        assert connection.execute("SELECT count(*) FROM push_events WHERE project_id=?",
                                  (world.project,)).fetchone()[0] == 1
    finally:
        connection.close()

    # The project can still be deleted once the failing condition is removed.
    result = world.call("DELETE", f"projects/{world.project}",
                        {"confirm": True, "expected_title": TITLE}, token2)
    assert result["deleted"] is True
    assert result["wiped"]["projects"] == 1
