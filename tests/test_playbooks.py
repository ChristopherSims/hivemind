"""Playbooks: draft/approve/archive lifecycle, apply to task, keyword suggest, proposal hook."""
import json

import pytest

from hivemind import playbooks as pb
from hivemind.storage import digest, uid
from tests.capability_harness import admin_principal_id, install_capability, row_count


@pytest.fixture
def books(world):
    install_capability(world, pb, policy=pb.PlaybookPolicy(enabled=True))
    return world


def url(world, suffix=""):
    return f"projects/{world.project}/playbooks{suffix}"


def create(world, *, title="Ship a feature", status=200, token=None, **extra):
    body = {"title": title, "summary": "How we ship.", "instructions": "1. Do the work.\n2. Test it.",
            "acceptance_checks": ["unit tests pass"], "required_capabilities": ["backend"],
            **extra}
    return world.call("POST", url(world), body, token=token, status=status)


def approve(world, playbook, revision=None, token=None, status=200):
    return world.call("POST", f"playbooks/{playbook['id']}:approve",
                      {"expected_revision": playbook["revision"] if revision is None else revision},
                      token=token, status=status)


def test_disabled_by_default_blocks_writes_and_reads_empty(world):
    assert world.call("GET", url(world)) == {"enabled": False, "playbooks": []}
    assert world.call("GET", f"{url(world)}:suggest?q=ship") == {"enabled": False,
                                                                "suggestions": []}
    error = create(world, status=409)
    assert error["error"]["code"] == "playbooks_disabled"


def test_create_is_draft_and_apply_requires_approval(books):
    agent = books.agent("Builder")
    book = create(books)
    assert book["status"] == "draft" and book["revision"] == 1
    denied = books.call("POST", f"playbooks/{book['id']}:apply",
                        {"expected_revision": 1, "assigned_agent_id": agent["id"]}, status=409)
    assert denied["error"]["code"] == "playbook_not_approved"
    approved = approve(books, book)
    assert approved["status"] == "approved" and approved["revision"] == 2
    task = books.call("POST", f"playbooks/{book['id']}:apply",
                      {"expected_revision": 2, "assigned_agent_id": agent["id"]})
    assert task["status"] == "queued"
    assert task["required_capabilities"] == ["backend"]
    assert "## Acceptance checks" in task["description"] and "- unit tests pass" in task["description"]
    assert task["playbook"] == {"playbook_id": book["id"], "revision": 2, "title": "Ship a feature"}
    assert task["scheduling"]["assigned_agent_id"] == agent["id"]
    overridden = books.call("POST", f"playbooks/{book['id']}:apply",
                            {"expected_revision": 2, "title": "Custom follow-up"})
    assert overridden["title"] == "Custom follow-up"
    assert overridden["scheduling"]["assigned_agent_id"] is None
    assert overridden["playbook"]["playbook_id"] == book["id"]
    trimmed = books.call("POST", f"playbooks/{book['id']}:apply",
                         {"expected_revision": 2, "title": "  Padded title  "})
    assert trimmed["title"] == "Padded title"
    for blank in ("   ", "\t\n", ""):
        refused = books.call("POST", f"playbooks/{book['id']}:apply",
                             {"expected_revision": 2, "title": blank}, status=422)
        assert refused["error"]["code"] == "invalid_request"


def test_edit_resets_approved_to_draft_and_archived_is_terminal(books):
    book = approve(books, create(books))
    edited = books.call("PATCH", f"playbooks/{book['id']}",
                        {"expected_revision": 2, "instructions": "New steps."})
    assert edited["status"] == "draft" and edited["revision"] == 3
    assert edited["instructions"] == "New steps."
    archived = books.call("POST", f"playbooks/{book['id']}:archive", {"expected_revision": 3})
    assert archived["status"] == "archived" and archived["revision"] == 4
    refused = books.call("PATCH", f"playbooks/{book['id']}",
                         {"expected_revision": 4, "title": "Nope"}, status=409)
    assert refused["error"]["code"] == "playbook_archived"
    refused_approve = approve(books, archived, status=409)
    assert refused_approve["error"]["code"] == "playbook_archived"
    refused_apply = books.call("POST", f"playbooks/{book['id']}:apply",
                               {"expected_revision": 4}, status=409)
    assert refused_apply["error"]["code"] == "playbook_not_approved"


def test_revision_fencing_rejects_stale_expected_revision(books):
    book = create(books)
    for method, path, body in (
            ("PATCH", f"playbooks/{book['id']}", {"expected_revision": 99, "title": "Stale"}),
            ("POST", f"playbooks/{book['id']}:approve", {"expected_revision": 99}),
            ("POST", f"playbooks/{book['id']}:archive", {"expected_revision": 99}),
            ("POST", f"playbooks/{book['id']}:apply", {"expected_revision": 99})):
        stale = books.call(method, path, body, status=412)
        assert stale["error"]["code"] == "revision_conflict"
    books.call("DELETE", f"playbooks/{book['id']}?expected_revision=99", status=412)
    approve(books, book)
    books.call("PATCH", f"playbooks/{book['id']}",
               {"expected_revision": 1, "title": "Stale after approval"}, status=412)


def test_operator_only_writes_and_strict_models(books):
    agent = books.agent("Builder")
    token = books.credential(agent)
    create(books, token=token, status=403)
    create(books, status=422, instructions="")
    create(books, status=422, acceptance_checks=["x" * 513])
    create(books, status=422, extra_field="nope")
    create(books, status=422, title="   ")
    create(books, status=422, required_capabilities=["backend", "backend"])
    book = approve(books, create(books))
    books.call("PATCH", f"playbooks/{book['id']}",
               {"expected_revision": 2, "title": "Agent edit"}, token=token, status=403)
    books.call("POST", f"playbooks/{book['id']}:approve", {"expected_revision": 2},
               token=token, status=403)
    books.call("POST", f"playbooks/{book['id']}:archive", {"expected_revision": 2},
               token=token, status=403)
    books.call("POST", f"playbooks/{book['id']}:apply", {"expected_revision": 2},
               token=token, status=403)
    books.call("DELETE", f"playbooks/{book['id']}?expected_revision=2", token=token, status=403)
    observer = books.credential(role="observer")
    create(books, token=observer, status=403)
    listed = books.call("GET", url(books), token=observer)
    assert [item["id"] for item in listed["playbooks"]] == [book["id"]]
    assert books.call("GET", f"playbooks/{book['id']}", token=observer)["id"] == book["id"]
    human = books.credential(role="human")
    human_book = create(books, title="Human book", token=human)
    approved = books.call("POST", f"playbooks/{human_book['id']}:approve",
                          {"expected_revision": 1}, token=human)
    assert approved["status"] == "approved"
    applied = books.call("POST", f"playbooks/{human_book['id']}:apply",
                         {"expected_revision": 2}, token=human)
    assert applied["status"] == "queued" and applied["title"] == "Human book"


def test_apply_validates_assigned_agent_is_live_project_agent(books):
    book = approve(books, create(books))
    denied = books.call("POST", f"playbooks/{book['id']}:apply",
                        {"expected_revision": 2, "assigned_agent_id": "agent_missing"}, status=422)
    assert denied["error"]["code"] == "agent_unavailable"
    ephemeral = books.agent("Ephemeral")
    gone = books.agent("Gone")
    store = books.app.state.store
    with store.transaction():
        store.db.execute("INSERT INTO projects(id, title) VALUES(?,?)",
                         ("project_other_agents", "Other"))
    foreign = books.call("POST", "agents", {"project_id": "project_other_agents",
                                            "display_name": "Foreign"})
    with store.transaction():
        store.db.execute(
            "UPDATE resources SET body=json_set(body, '$.demo_ephemeral', 1) WHERE id=?",
            (ephemeral["id"],))
        store.db.execute("UPDATE resources SET deleted=1 WHERE id=?", (gone["id"],))
    for agent_id in (ephemeral["id"], gone["id"], foreign["id"]):
        refused = books.call("POST", f"playbooks/{book['id']}:apply",
                             {"expected_revision": 2, "assigned_agent_id": agent_id}, status=422)
        assert refused["error"]["code"] == "agent_unavailable"
    assert row_count(books, "task") == 0


def test_suggest_ranks_approved_playbooks_by_token_overlap(books):
    database = approve(books, create(books, title="Database migration",
                                     instructions="Run migrations carefully."))
    approve(books, create(books, title="Frontend review", instructions="Review CSS and layout."))
    draft = create(books, title="Draft database notes")
    result = books.call("GET", f"{url(books)}:suggest?q=database+migration")
    assert result["suggestions"][0]["title"] == "Database migration"
    assert [item["id"] for item in result["suggestions"]] == [database["id"]]
    assert all(item["status"] == "approved" for item in result["suggestions"])
    assert books.call("GET", f"{url(books)}:suggest?q=database+migration") == result
    assert books.call("GET", f"{url(books)}:suggest?q=the+and+for")["suggestions"] == []
    assert books.call("GET", f"{url(books)}:suggest?q=")["suggestions"] == []
    drafts = books.call("GET", f"{url(books)}?status=draft")
    assert [item["id"] for item in drafts["playbooks"]] == [draft["id"]]


def test_propose_from_verification_creates_one_draft(books):
    task = books.call("POST", "tasks", {"project_id": books.project, "title": "Fix login",
                                        "description": "Repair the login flow."})
    verification = {"id": "verification_x", "project_id": books.project,
                    "status": "verified", "task_id": task["id"],
                    "revision": 3, "checks": [{"name": "unit", "ok": True},
                                              {"name": "lint", "ok": False}]}
    principal = dict(books.app.state.store.db.execute(
        "SELECT * FROM principals WHERE id=?", (admin_principal_id(books),)).fetchone())
    domain = books.app.state.playbooks
    first = domain.propose_from_verification(principal, books.project, task, verification)
    second = domain.propose_from_verification(principal, books.project, task, verification)
    assert first == second and first is not None
    assert first == digest(["playbook-proposal", task["id"], task["revision"]])
    saved = books.call("GET", f"playbooks/{first}")
    assert saved["status"] == "draft" and saved["acceptance_checks"] == ["unit"]
    assert saved["instructions"] == "Repair the login flow."
    assert saved["proposal"] == {"task_id": task["id"], "task_revision": task["revision"],
                                 "verification_id": "verification_x"}
    assert domain.propose_from_verification(principal, books.project, None, verification) is None
    assert domain.propose_from_verification(principal, books.project, task, None) is None
    assert domain.propose_from_verification(principal, books.project, {"id": "task_x"},
                                            verification) is None
    store = books.app.state.store
    with store.transaction():
        updated = store.save("task", books.project, store.raw(task["id"])["owner"],
                             {**task, "description": "Repair the login flow twice."},
                             expected=task["revision"])
    third = domain.propose_from_verification(principal, books.project, updated, verification)
    assert third is not None and third != first
    assert books.call("GET", f"playbooks/{third}")["status"] == "draft"


def _proposal_fixture(books, *, title="Fix login", description="Repair the login flow."):
    task = books.call("POST", "tasks", {"project_id": books.project, "title": title,
                                        "description": description})
    verification = {"id": "verification_x", "project_id": books.project,
                    "status": "verified", "task_id": task["id"], "revision": 3,
                    "checks": [{"name": "unit", "ok": True}]}
    principal = dict(books.app.state.store.db.execute(
        "SELECT * FROM principals WHERE id=?", (admin_principal_id(books),)).fetchone())
    return principal, task, verification


def test_propose_from_verification_is_total_over_malformed_inputs(books):
    principal, task, verification = _proposal_fixture(books)
    domain = books.app.state.playbooks
    good = domain.propose_from_verification(principal, books.project, task, verification)
    assert good is not None
    without_revision = {key: value for key, value in task.items() if key != "revision"}
    without_task_project = {key: value for key, value in task.items() if key != "project_id"}
    without_verification_project = {key: value for key, value in verification.items()
                                    if key != "project_id"}
    cases = (
        (None, verification),
        (task, None),
        ("task", verification),
        (task, "verification"),
        ([], verification),
        (task, []),
        (without_revision, verification),
        ({**task, "revision": None}, verification),
        ({**task, "revision": True}, verification),
        ({**task, "revision": 0}, verification),
        ({**task, "revision": -1}, verification),
        ({**task, "revision": "4"}, verification),
        ({**task, "description": 123}, verification),
        ({**task, "description": ["bad"]}, verification),
        (without_task_project, verification),
        (task, without_verification_project),
        ({**task, "project_id": "project_other"}, verification),
        (task, {**verification, "project_id": "project_other"}),
        ({**task, "id": ""}, verification),
        ({**task, "id": 7}, verification),
        ({**task, "title": "   "}, verification),
        ({**task, "title": []}, verification),
        ({**task, "required_capabilities": "backend"}, verification),
        ({**task, "required_capabilities": ["backend", 3]}, verification),
        (task, {**verification, "checks": "unit"}),
        (task, {**verification, "id": 5}),
    )
    before = row_count(books, "playbook")
    for bad_task, bad_verification in cases:
        assert domain.propose_from_verification(principal, books.project, bad_task,
                                                bad_verification) is None
    assert row_count(books, "playbook") == before


def test_propose_from_verification_ignores_malformed_checks_and_capabilities(books):
    principal, task, verification = _proposal_fixture(books, title="Second task")
    messy = {**verification, "checks": [
        {"name": "good", "ok": True}, {"name": "bad_ok", "ok": 1},
        {"name": "truthy_ok", "ok": "yes"}, "nope", None, {"name": 5, "ok": True},
        {"name": "", "ok": True}, {"name": "   ", "ok": True},
        {"name": "x" * 513, "ok": True}, {"name": "good", "ok": True},
        {"name": "second", "ok": True}]}
    task_with_capabilities = {**task, "required_capabilities": [
        "backend", "backend", "", "   ", "frontend"]}
    proposed = books.app.state.playbooks.propose_from_verification(
        principal, books.project, task_with_capabilities, messy)
    assert proposed is not None
    saved = books.call("GET", f"playbooks/{proposed}")
    assert saved["acceptance_checks"] == ["good", "second"]
    assert saved["required_capabilities"] == ["backend", "frontend"]


def test_propose_from_verification_returns_none_when_draft_was_deleted(books):
    principal, task, verification = _proposal_fixture(books)
    domain = books.app.state.playbooks
    first = domain.propose_from_verification(principal, books.project, task, verification)
    assert first is not None
    deleted = books.call("DELETE", f"playbooks/{first}?expected_revision=1")
    assert deleted == {"playbook_id": first, "deleted": True}
    before = books.call("GET", url(books))["playbooks"]
    assert domain.propose_from_verification(principal, books.project, task,
                                            verification) is None
    assert books.call("GET", url(books))["playbooks"] == before
    books.call("GET", f"playbooks/{first}", status=404)


def test_patch_rejects_blank_fields_duplicates_and_unbounded_checks(books):
    book = approve(books, create(books))
    for body in ({"expected_revision": 2, "title": "   "},
                 {"expected_revision": 2, "instructions": "   "},
                 {"expected_revision": 2, "instructions": ""},
                 {"expected_revision": 2, "required_capabilities": ["backend", "backend"]},
                 {"expected_revision": 2, "acceptance_checks": ["ok"] * 17},
                 {"expected_revision": 2, "acceptance_checks": [""]}):
        refused = books.call("PATCH", f"playbooks/{book['id']}", body, status=422)
        assert refused["error"]["code"] == "invalid_request"
    unchanged = books.call("GET", f"playbooks/{book['id']}")
    assert unchanged["status"] == "approved" and unchanged["revision"] == 2


def test_delete_is_idempotent_and_omits_top_level_id(books):
    book = create(books)
    key = uid("key")
    first = books.call("DELETE", f"playbooks/{book['id']}?expected_revision=1", key=key)
    assert first == {"playbook_id": book["id"], "deleted": True}
    assert "id" not in first
    replay = books.call("DELETE", f"playbooks/{book['id']}?expected_revision=1", key=key)
    assert replay == first
    books.call("DELETE", f"playbooks/{book['id']}?expected_revision=1", status=404)
    books.call("GET", f"playbooks/{book['id']}", status=404)
    assert books.call("GET", url(books))["playbooks"] == []


def test_non_member_gets_404_even_when_disabled(world):
    install_capability(world, pb, policy=pb.PlaybookPolicy(enabled=True))
    book = approve(world, create(world))
    store = world.app.state.store
    with store.transaction():
        store.db.execute("INSERT INTO projects(id, title) VALUES(?,?)",
                         ("project_other", "Other"))
    outsider = world.credential(role="agent", project="project_other")
    book_id = book["id"]
    by_id = (("GET", f"playbooks/{book_id}", None),
             ("PATCH", f"playbooks/{book_id}", {"expected_revision": 2, "title": "Nope"}),
             ("POST", f"playbooks/{book_id}:approve", {"expected_revision": 2}),
             ("POST", f"playbooks/{book_id}:archive", {"expected_revision": 2}),
             ("POST", f"playbooks/{book_id}:apply", {"expected_revision": 2}),
             ("DELETE", f"playbooks/{book_id}?expected_revision=2", None))
    for method, path, body in by_id:
        world.call(method, path, body, token=outsider, status=404)
    world.call("POST", url(world), {"title": "X", "instructions": "Y"}, token=outsider, status=404)
    world.call("GET", url(world), token=outsider, status=404)
    world.call("GET", f"{url(world)}:suggest?q=ship", token=outsider, status=404)
    install_capability(world, pb, policy=pb.PlaybookPolicy())
    for method, path, body in by_id:
        world.call(method, path, body, token=outsider, status=404)
    world.call("POST", url(world), {"title": "X", "instructions": "Y"}, token=outsider, status=404)
    world.call("GET", url(world), token=outsider, status=404)
    world.call("GET", f"{url(world)}:suggest?q=ship", token=outsider, status=404)
    assert world.call("GET", url(world)) == {"enabled": False, "playbooks": []}
    assert world.call("GET", f"{url(world)}:suggest?q=ship") == {"enabled": False,
                                                                "suggestions": []}
    create(world, status=409)
    for method, path, body in by_id:
        world.call(method, path, body, status=409)


def test_integration_config_parses_strict_policy(tmp_path):
    from hivemind import capabilities
    from hivemind.model_wiring import integration_options
    assert "playbooks" in capabilities.FEATURE_MODULES
    path = tmp_path / "integration.json"
    path.write_text(json.dumps({"playbooks": {"policy": {"enabled": True}}}))
    options = integration_options(path)
    assert options["playbooks"]["policy"] == pb.PlaybookPolicy(enabled=True)
    path.write_text(json.dumps({"playbooks": {}}))
    assert integration_options(path)["playbooks"]["policy"].enabled is False
    path.write_text(json.dumps({"playbooks": {"policy": {}}}))
    assert integration_options(path)["playbooks"]["policy"].enabled is False
    for bad in ({"playbooks": {"policy": {"enabled": "true"}}},
                {"playbooks": {"policy": {"enabled": 1}}},
                {"playbooks": {"policy": {"extra": True}}},
                {"playbooks": {"extra": {}}},
                {"playbooks": {"policy": []}},
                {"playbooks": []},
                {"playbooks": {"policy": {"enabled": True}, "extra": 1}}):
        path.write_text(json.dumps(bad))
        with pytest.raises(ValueError):
            integration_options(path)


def test_policy_rejects_malformed_types():
    for kwargs in ({"enabled": "true"}, {"enabled": 1}):
        with pytest.raises(ValueError):
            pb.PlaybookPolicy(**kwargs)
    assert pb.PlaybookPolicy(enabled=True).enabled is True
