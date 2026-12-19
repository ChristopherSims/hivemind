"""Operator relation command tests: authority, ref pinning, idempotency and independence."""
import json

import pytest
from fastapi import Request

from hivemind import models as m
from hivemind import relations
from hivemind.api import envelope
from hivemind.storage import digest, uid


def _install(app):
    """Stand-in for the integration layer's capabilities registration."""
    async def principal(request: Request):
        return app.state.authenticate_request(request)

    def command(p, operation, key, request, function):
        payload = request.model_dump(by_alias=True, exclude_none=True) if isinstance(request, m.Model) \
            else request
        return envelope(app.state.service.mutate(p, operation, key, payload, function))

    return relations.install(app, app.state.service, principal, command, envelope)


@pytest.fixture
def rel(world):
    world.installed = _install(world.app)
    world.store = world.app.state.store
    return world


def url(world):
    return f"projects/{world.project}/relations"


def make_task(world, title="Task"):
    return world.call("POST", "tasks", {"project_id": world.project, "title": title})


def make_memory(world, text="Claim", token=None, **fields):
    post = world.post(text, token)
    return world.call("POST", "memories", {
        "project_id": world.project, "title": "Memory",
        "content": {"media_type": "text/plain", "text": text},
        "scope_kind": "project", "scope_owner_id": world.project,
        "evidence_refs": [{"kind": "board_post", "id": post["id"], "revision": post["revision"]}],
        **fields}, token)


def ref(kind, resource, revision=None):
    return {"kind": kind, "id": resource["id"],
            "revision": resource["revision"] if revision is None else revision}


def payload(kind, source, target):
    return {"kind": kind, "source": source, "target": target}


def edges(world, source_id, target_id=None):
    query = "SELECT project, source, target, kind FROM relations WHERE source=?"
    args = [source_id]
    if target_id is not None:
        query += " AND target=?"
        args.append(target_id)
    return [tuple(row) for row in world.store.db.execute(query, args).fetchall()]


def test_relation_requires_authentication_and_operator_role(rel):
    first, second = make_task(rel, "First"), make_task(rel, "Second")
    body = payload("RELATED_TO", ref("task", first), ref("task", second))
    anonymous = rel.client.post("/v1/" + url(rel), json=body)
    assert anonymous.status_code == 401
    agent = rel.agent("Worker")
    agent_token = rel.credential(agent)
    denied = rel.call("POST", url(rel), body, agent_token, status=403)
    assert denied["error"]["code"] == "forbidden"
    observer = rel.credential(role="observer")
    denied = rel.call("POST", url(rel), body, observer, status=403)
    assert denied["error"]["code"] == "forbidden"
    assert edges(rel, first["id"], second["id"]) == []
    human = rel.credential(role="human")
    created = rel.call("POST", url(rel), body, human)
    assert created["created"] is True
    assert edges(rel, first["id"], second["id"]) == [
        (rel.project, first["id"], second["id"], "RELATED_TO")]
    foreign = uid("project")
    with rel.store.transaction():
        rel.store.db.execute("INSERT INTO projects(id,title) VALUES(?,?)", (foreign, "Foreign"))
    outsider = rel.credential(role="human", project=foreign)
    rel.call("POST", url(rel), payload("RELATED_TO", ref("task", first), ref("task", second)),
             outsider, status=404)


def test_relation_admin_and_human_create_allowed_kinds(rel):
    task, post = make_task(rel, "Admin task"), rel.post("Evidence post")
    first = rel.call("POST", url(rel), payload("RELATED_TO", ref("task", task), ref("board_post", post)))
    assert first == {
        "id": digest(["relation", rel.project, "task", task["id"], "board_post", post["id"], "RELATED_TO"]),
        "project_id": rel.project, "kind": "RELATED_TO",
        "source": {"kind": "task", "id": task["id"], "revision": task["revision"]},
        "target": {"kind": "board_post", "id": post["id"], "revision": post["revision"]},
        "created": True, "note": "Association only. Records remain independent and unchanged.",
    }
    human = rel.credential(role="human")
    first_card = rel.call("POST", f"projects/{rel.project}/taskboard-tasks", {"title": "Card"})
    second_card = rel.call("POST", f"projects/{rel.project}/taskboard-tasks", {"title": "Card 2"})
    duplicate = rel.call("POST", url(rel), payload(
        "DUPLICATE_OF", ref("taskboard_task", first_card), ref("taskboard_task", second_card)), human)
    assert duplicate["created"] is True and duplicate["kind"] == "DUPLICATE_OF"
    assert edges(rel, first_card["id"], second_card["id"]) == [
        (rel.project, first_card["id"], second_card["id"], "DUPLICATE_OF")]
    memory, other = make_memory(rel, "Human memory"), make_memory(rel, "Second memory")
    linked = rel.call("POST", url(rel), payload(
        "RELATED_TO", ref("memory", memory), ref("memory", other)), human)
    assert linked["created"] is True
    assert edges(rel, memory["id"], other["id"]) == [
        (rel.project, memory["id"], other["id"], "RELATED_TO")]


def test_relation_rejects_unsupported_kinds_and_bad_payloads(rel):
    first, second = make_task(rel, "First"), make_task(rel, "Second")
    worker = rel.agent("Agent row")
    for kind in ("agent", "run", "event", "decision", "widget"):
        denied = rel.call("POST", url(rel), payload(
            "RELATED_TO", {"kind": kind, "id": worker["id"], "revision": 1}, ref("task", second)), status=422)
        assert denied["error"]["code"] == "invalid_relation"
        denied = rel.call("POST", url(rel), payload(
            "RELATED_TO", ref("task", first), {"kind": kind, "id": worker["id"], "revision": 1}), status=422)
        assert denied["error"]["code"] == "invalid_relation"
    denied = rel.call("POST", url(rel), payload("RELATED_TO", ref("task", first), ref("task", first)),
                      status=422)
    assert denied["error"]["code"] == "invalid_relation"
    memory = make_memory(rel, "Cross kind")
    denied = rel.call("POST", url(rel), payload(
        "DUPLICATE_OF", ref("task", first), ref("memory", memory)), status=422)
    assert denied["error"]["code"] == "invalid_relation"
    rel.call("POST", url(rel), payload("SUPPORTED_BY", ref("task", first), ref("task", second)),
             status=422)
    rel.call("POST", url(rel), payload(
        "RELATED_TO", {"kind": "task", "id": first["id"], "revision": 0}, ref("task", second)), status=422)
    rel.call("POST", url(rel), payload(
        "RELATED_TO", {"kind": "task", "id": first["id"], "revision": "1"}, ref("task", second)), status=422)
    rel.call("POST", url(rel), payload(
        "RELATED_TO", {"kind": "task", "id": first["id"]}, ref("task", second)), status=422)
    rel.call("POST", url(rel), payload(
        "RELATED_TO", {**ref("task", first), "extra": True}, ref("task", second)), status=422)
    rel.call("POST", url(rel), {"kind": "RELATED_TO", "source": ref("task", first),
                                "target": ref("task", second), "note": "extra"}, status=422)
    assert edges(rel, first["id"]) == []


def test_relation_rejects_bad_references(rel):
    first, second = make_task(rel, "First"), make_task(rel, "Second")
    missing = rel.call("POST", url(rel), payload(
        "RELATED_TO", ref("task", first), {"kind": "task", "id": "task_missing", "revision": 1}), status=404)
    assert missing["error"]["code"] == "not_found"
    wrong = rel.call("POST", url(rel), payload(
        "RELATED_TO", ref("task", first), {"kind": "memory", "id": second["id"], "revision": 1}), status=404)
    assert wrong["error"]["code"] == "not_found"
    stale = rel.call("POST", url(rel), payload(
        "RELATED_TO", ref("task", first), ref("task", second, revision=2)), status=412)
    assert stale["error"]["code"] == "revision_conflict"
    stale_source = rel.call("POST", url(rel), payload(
        "RELATED_TO", ref("task", first, revision=7), ref("task", second)), status=412)
    assert stale_source["error"]["code"] == "revision_conflict"
    foreign = uid("project")
    with rel.store.transaction():
        rel.store.db.execute("INSERT INTO projects(id,title) VALUES(?,?)", (foreign, "Foreign"))
    foreign_task = rel.call("POST", "tasks", {"project_id": foreign, "title": "Foreign"})
    cross = rel.call("POST", url(rel), payload(
        "RELATED_TO", ref("task", first), ref("task", foreign_task)), status=404)
    assert cross["error"]["code"] == "not_found"
    gone = make_memory(rel, "Gone")
    rel.call("DELETE", f"memories/{gone['id']}", {"expected_revision": gone["revision"]})
    deleted = rel.call("POST", url(rel), payload(
        "RELATED_TO", ref("task", first), ref("memory", gone)), status=404)
    assert deleted["error"]["code"] == "not_found"
    assert edges(rel, first["id"]) == []


def test_relation_rejects_invalid_or_invisible_memory(rel):
    task = make_task(rel, "Operator task")
    expired = make_memory(rel, "Expired", expires_at="2000-01-01T00:00:00Z")
    rejected = rel.call("POST", url(rel), payload(
        "RELATED_TO", ref("task", task), ref("memory", expired)), status=404)
    assert rejected["error"]["code"] == "not_found"
    invalidated = make_memory(rel, "Invalidated")
    rel.call("DELETE", f"posts/{invalidated['evidence_refs'][0]['id']}", {"expected_revision": 1})
    assert rel.store.raw(invalidated["id"])["revision"] == 2
    rejected = rel.call("POST", url(rel), payload(
        "RELATED_TO", ref("task", task), ref("memory", invalidated, revision=2)), status=404)
    assert rejected["error"]["code"] == "not_found"
    worker = rel.agent("Private worker")
    token = rel.credential(worker)
    private = make_memory(rel, "Private claim", token=token, private=True,
                          scope_kind="agent", scope_owner_id=worker["id"])
    human = rel.credential(role="human")
    hidden = rel.call("POST", url(rel), payload(
        "RELATED_TO", ref("task", task), ref("memory", private)), human, status=404)
    assert hidden["error"]["code"] == "not_found"
    linked = rel.call("POST", url(rel), payload(
        "RELATED_TO", ref("task", task), ref("memory", private)))
    assert linked["created"] is True
    assert edges(rel, task["id"], private["id"]) == [
        (rel.project, task["id"], private["id"], "RELATED_TO")]


def test_relation_duplicate_edge_idempotency_and_replay(rel):
    first, second = make_task(rel, "First"), make_task(rel, "Second")
    body = payload("RELATED_TO", ref("task", first), ref("task", second))
    created = rel.call("POST", url(rel), body, key="relation-once")
    assert created["created"] is True
    duplicate = rel.call("POST", url(rel), body, key="relation-twice")
    assert duplicate == {**created, "created": False}
    assert edges(rel, first["id"], second["id"]) == [
        (rel.project, first["id"], second["id"], "RELATED_TO")]
    conflict = rel.call("POST", url(rel), payload(
        "DUPLICATE_OF", ref("task", first), ref("task", second)), key="relation-once", status=409)
    assert conflict["error"]["code"] == "idempotency_conflict"
    # A same-key replay re-authorizes both current endpoints and the existing edge,
    # then returns the original cached receipt without creating a second edge.
    replay = rel.call("POST", url(rel), body, key="relation-once")
    assert replay == created
    assert edges(rel, first["id"], second["id"]) == [
        (rel.project, first["id"], second["id"], "RELATED_TO")]
    assert rel.call("POST", url(rel), body, rel.credential(role="observer"),
                    key="relation-once", status=403)["error"]["code"] == "forbidden"
    reverse = rel.call("POST", url(rel), payload("RELATED_TO", ref("task", second), ref("task", first)))
    assert reverse["created"] is True and reverse["id"] != created["id"]
    assert edges(rel, second["id"], first["id"]) == [
        (rel.project, second["id"], first["id"], "RELATED_TO")]


def test_relation_replay_revalidates_endpoint_revision(rel):
    task, target = make_task(rel, "Revision task"), make_task(rel, "Revision target")
    body = payload("RELATED_TO", ref("task", task), ref("task", target))
    created = rel.call("POST", url(rel), body, key="revision-replay")
    assert created["created"] is True
    row = rel.store.raw(task["id"], "task")
    changed = json.loads(row["body"])
    changed["title"] = "Changed after relation"
    with rel.store.transaction():
        rel.store.save("task", rel.project, row["owner"], changed, expected=row["revision"])
    replay = rel.call("POST", url(rel), body, key="revision-replay", status=412)
    assert replay["error"]["code"] == "revision_conflict"
    assert edges(rel, task["id"], target["id"]) == [
        (rel.project, task["id"], target["id"], "RELATED_TO")]


def test_relation_replay_refused_after_source_removed(rel):
    memory, target = make_memory(rel, "Source claim"), make_task(rel, "Target")
    body = payload("RELATED_TO", ref("memory", memory), ref("task", target))
    created = rel.call("POST", url(rel), body, key="relation-replay")
    assert created["created"] is True
    rel.call("DELETE", f"memories/{memory['id']}", {"expected_revision": memory["revision"]})
    assert edges(rel, memory["id"], target["id"]) == []
    replay = rel.call("POST", url(rel), body, key="relation-replay", status=404)
    assert replay["error"]["code"] == "not_found"
    fresh = rel.call("POST", url(rel), body, key="relation-replay-again", status=404)
    assert fresh["error"]["code"] == "not_found"
    assert edges(rel, memory["id"], target["id"]) == []


def test_relation_leaves_both_resources_independent_and_unchanged(rel):
    task, memory = make_task(rel, "Stable task"), make_memory(rel, "Stable memory")
    task_before, memory_before = dict(rel.store.raw(task["id"])), dict(rel.store.raw(memory["id"]))
    versions_before = rel.store.db.execute(
        "SELECT count(*) FROM versions WHERE id IN (?,?)", (task["id"], memory["id"])).fetchone()[0]
    task_view_before = rel.call("GET", f"tasks/{task['id']}")
    created = rel.call("POST", url(rel), payload("RELATED_TO", ref("task", task), ref("memory", memory)))
    assert created["created"] is True
    assert dict(rel.store.raw(task["id"])) == task_before
    assert dict(rel.store.raw(memory["id"])) == memory_before
    assert rel.store.db.execute(
        "SELECT count(*) FROM versions WHERE id IN (?,?)", (task["id"], memory["id"])).fetchone()[0] == versions_before
    assert json.loads(task_before["body"])["status"] == "queued"
    assert rel.call("GET", f"tasks/{task['id']}") == task_view_before
    assert rel.store.memory_state(json.loads(memory_before["body"])) == "proposed"
    current = rel.call("GET", f"memories/{memory['id']}")
    assert current["status"] == "proposed" and current["revision"] == memory["revision"]
    assert edges(rel, task["id"], memory["id"]) == [
        (rel.project, task["id"], memory["id"], "RELATED_TO")]
    graph_jobs = rel.store.db.execute(
        "SELECT count(*) FROM jobs WHERE resource=? AND kind='graph'", (task["id"],)).fetchone()[0]
    assert graph_jobs >= 1
