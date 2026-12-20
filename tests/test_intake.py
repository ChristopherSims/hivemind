"""Intake triage: deterministic draft from visible text, explicit create-task with source pin."""
import json

import pytest

from hivemind import intake
from hivemind.storage import uid
from tests.capability_harness import admin_principal_id, install_capability, row_count


@pytest.fixture
def triage(world):
    install_capability(world, intake, policy=intake.IntakePolicy(enabled=True))
    return world


def draft_route(world):
    return f"projects/{world.project}/intake:draft"


def create_route(world):
    return f"projects/{world.project}/intake:create-task"


def draft(world, kind, source, status=200, token=None):
    return world.call(
        "POST", draft_route(world),
        {"source": {"kind": kind, "id": source["id"], "revision": source["revision"]}},
        token=token, status=status)


def create_task(world, body, *, key=None, token=None, status=200):
    return world.call("POST", create_route(world), body, token=token, key=key, status=status)


def task_body(source, *, kind="board_post", **overrides):
    body = {
        "source": {"kind": kind, "id": source["id"], "revision": source["revision"]},
        "expected_source_revision": source["revision"],
        "title": "Extract header styles",
        "description": "Move styles to a shared module.",
        "priority": "high",
        "scope_ids": [],
        "required_capabilities": ["frontend"],
    }
    body.update(overrides)
    return body


def table_count(world, table):
    return world.app.state.store.db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]


def other_project(world, name="project_other"):
    store = world.app.state.store
    with store.transaction():
        store.db.execute("INSERT OR IGNORE INTO projects(id, title) VALUES(?,?)", (name, "Other"))
    return name


def save_row(world, kind, project_id, body, private=None):
    store = world.app.state.store
    with store.transaction():
        return store.save(kind, project_id, admin_principal_id(world), body, private=private)


def test_disabled_by_default_blocks_draft_and_create(world):
    assert getattr(world.app.state, "intake", None) is None
    post = world.post("The header uses navigation links")
    error = world.call(
        "POST", draft_route(world),
        {"source": {"kind": "board_post", "id": post["id"], "revision": post["revision"]}},
        status=409)
    assert error["error"]["code"] == "intake_disabled"
    body = task_body(post)
    error = world.call("POST", create_route(world), body, status=409)
    assert error["error"]["code"] == "intake_disabled"


def test_disabled_members_see_intake_disabled_before_role_check(world):
    post = world.post("Some finding")
    human = world.credential(role="human")
    agent = world.agent("Worker")
    agent_token = world.credential(agent)
    for token in (human, agent_token):
        refused = draft(world, "board_post", post, token=token, status=409)
        assert refused["error"]["code"] == "intake_disabled"
        refused = create_task(world, task_body(post), token=token, status=409)
        assert refused["error"]["code"] == "intake_disabled"


def test_non_member_gets_404_even_when_disabled(world):
    post = world.post("Some finding")
    other = other_project(world, "project_intake_outsider")
    outsider_human = world.credential(role="human", project=other)
    outsider_agent = world.credential(role="agent", project=other)
    for token in (outsider_human, outsider_agent):
        world.call(
            "POST", draft_route(world),
            {"source": {"kind": "board_post", "id": post["id"], "revision": post["revision"]}},
            token=token, status=404)
        world.call("POST", create_route(world), task_body(post), token=token, status=404)
    install_capability(world, intake, policy=intake.IntakePolicy(enabled=True))
    for token in (outsider_human, outsider_agent):
        world.call(
            "POST", draft_route(world),
            {"source": {"kind": "board_post", "id": post["id"], "revision": post["revision"]}},
            token=token, status=404)
        world.call("POST", create_route(world), task_body(post), token=token, status=404)
    assert row_count(world, "task") == 0


def test_draft_extracts_title_and_description_and_writes_nothing(triage):
    post = triage.post("# Fix the header\n\nThe header overflows on mobile.\n")
    before_task = row_count(triage, "task")
    before = {name: table_count(triage, name)
              for name in ("resources", "versions", "commands", "audit")}
    seq = triage.app.state.store.project(triage.project)["seq"]
    result = draft(triage, "board_post", post)
    assert result["source"] == {"kind": "board_post", "id": post["id"],
                                "revision": post["revision"]}
    assert result["draft"]["title"] == "Fix the header"
    assert "overflows on mobile" in result["draft"]["description"]
    assert result["draft"]["suggested_priority"] == "medium"
    assert result["draft"]["required_capabilities"] == []
    assert result["draft"]["note"] == "Draft only. No task was created."
    assert row_count(triage, "task") == before_task
    for name, count in before.items():
        assert table_count(triage, name) == count, name
    assert triage.app.state.store.project(triage.project)["seq"] == seq


def test_draft_extracts_titles_from_markers_and_bounds_length(triage):
    cases = (("# Fixed", "Fixed"), ("- Bullet item", "Bullet item"),
             ("* Star item", "Star item"), ("> Quoted item", "Quoted item"),
             ("   \n   \nPlain text", "Plain text"))
    for text, expected in cases:
        post = triage.post(text)
        assert draft(triage, "board_post", post)["draft"]["title"] == expected
    long_post = triage.post("x" * 200)
    assert len(draft(triage, "board_post", long_post)["draft"]["title"]) == 120
    empty_post = triage.post("   \n  ")
    assert draft(triage, "board_post", empty_post)["draft"]["title"] == "Untitled intake"


def test_draft_from_standup_and_taskboard_sources(triage):
    agent = triage.agent("Writer")
    token = triage.credential(agent)
    brief = triage.call("POST", f"agents/{agent['id']}/standups",
                        {"markdown": "## Done\n- shipped intake"}, token=token)
    standup = draft(triage, "standup_update", brief)
    assert standup["draft"]["title"] == "Done"
    assert "shipped intake" in standup["draft"]["description"]
    card = triage.call("POST", f"projects/{triage.project}/taskboard-tasks",
                       {"title": "Investigate flake", "description": "CI flake on windows."})
    taskboard = draft(triage, "taskboard_task", card)
    assert taskboard["draft"]["title"] == "Investigate flake"
    assert "Investigate flake" in taskboard["draft"]["description"]
    assert "CI flake on windows." in taskboard["draft"]["description"]


def test_draft_reads_segmented_board_post_text_and_mentions(triage):
    agent = triage.agent("Mentioned")
    post = triage.post(segments=[
        {"kind": "text", "text": "Segmented finding\n"},
        {"kind": "agent_mention", "agent_id": agent["id"]},
    ])
    result = draft(triage, "board_post", post)
    assert result["draft"]["title"] == "Segmented finding"
    assert "@" + agent["id"] in result["draft"]["description"]


def test_draft_rejects_stale_missing_foreign_private_and_mismatched_sources(triage):
    post = triage.post("Some finding")
    stale = draft(triage, "board_post",
                  {"id": post["id"], "revision": post["revision"] + 1}, status=409)
    assert stale["error"]["code"] == "stale_source"
    missing = draft(triage, "board_post", {"id": "missing", "revision": 1}, status=404)
    assert missing["error"]["code"] == "not_found"
    unknown = draft(triage, "unknown_kind", post, status=422)
    assert unknown["error"]["code"] == "invalid_request"
    mismatched = draft(triage, "standup_update", post, status=404)
    assert mismatched["error"]["code"] == "not_found"
    other = other_project(triage, "project_intake_foreign")
    foreign = save_row(triage, "board_post", other, {
        "id": uid("board_post"), "project_id": other, "kind": "finding",
        "content": {"media_type": "text/plain", "text": "Foreign finding"}})
    assert draft(triage, "board_post", foreign, status=404)["error"]["code"] == "not_found"
    private = save_row(triage, "board_post", triage.project, {
        "id": uid("board_post"), "project_id": triage.project, "kind": "finding",
        "content": {"media_type": "text/plain", "text": "Private finding"}},
        private=triage.agent("Owner")["id"])
    human = triage.credential(role="human")
    refused = draft(triage, "board_post", private, token=human, status=404)
    assert refused["error"]["code"] == "not_found"
    assert draft(triage, "board_post", private)["draft"]["title"] == "Private finding"


def test_create_task_pins_source_and_validates_scopes_and_assignee(triage):
    agent = triage.agent("Builder")
    scope = triage.scope()
    post = triage.post("Extract header styles into shared component")
    body = {**task_body(post), "scope_ids": [scope["id"]], "assigned_agent_id": agent["id"]}
    task = create_task(triage, body)
    assert task["status"] == "queued" and task["priority"] == "high"
    assert task["title"] == "Extract header styles"
    assert task["description"] == "Move styles to a shared module."
    assert task["intake"] == {"source_kind": "board_post", "source_id": post["id"],
                              "source_revision": post["revision"]}
    assert task["scheduling"]["assigned_agent_id"] == agent["id"]
    assert task["scope_ids"] == [scope["id"]]
    assert task["required_capabilities"] == ["frontend"]
    assert row_count(triage, "task") == 1
    fetched = triage.call("GET", f"tasks/{task['id']}")
    assert fetched["intake"] == task["intake"]
    stale = create_task(triage, {**body, "expected_source_revision": post["revision"] + 1},
                        status=409)
    assert stale["error"]["code"] == "stale_source"
    unknown_agent = create_task(triage, {**body, "assigned_agent_id": "agt_missing"}, status=422)
    assert unknown_agent["error"]["code"] == "agent_unavailable"
    missing_scope = create_task(triage, {**body, "scope_ids": ["scope_missing"]}, status=404)
    assert missing_scope["error"]["code"] == "not_found"
    wrong_kind = create_task(triage, {**body, "scope_ids": [agent["id"]]}, status=404)
    assert wrong_kind["error"]["code"] == "not_found"
    other = other_project(triage, "project_intake_scope")
    foreign_scope = save_row(triage, "scope", other, {
        "id": uid("scope"), "project_id": other, "canonical_key": "other/path",
        "display_name": "other/path", "allowed_paths": []})
    foreign = create_task(triage, {**body, "scope_ids": [foreign_scope["id"]]}, status=404)
    assert foreign["error"]["code"] == "not_found"
    assert row_count(triage, "task") == 1


def test_create_task_validates_assignee_is_live_project_agent(triage):
    agent = triage.agent("Live")
    post = triage.post("Some finding")
    body = task_body(post)
    accepted = create_task(triage, {**body, "assigned_agent_id": agent["id"]})
    assert accepted["scheduling"]["assigned_agent_id"] == agent["id"]
    ephemeral = triage.agent("Ephemeral")
    gone = triage.agent("Gone")
    store = triage.app.state.store
    with store.transaction():
        store.db.execute(
            "UPDATE resources SET body=json_set(body, '$.demo_ephemeral', 1) WHERE id=?",
            (ephemeral["id"],))
        store.db.execute("UPDATE resources SET deleted=1 WHERE id=?", (gone["id"],))
    other = other_project(triage, "project_intake_agents")
    foreign = triage.call("POST", "agents", {"project_id": other, "display_name": "Foreign"})
    for agent_id in (ephemeral["id"], gone["id"], foreign["id"]):
        refused = create_task(triage, {**body, "assigned_agent_id": agent_id}, status=422)
        assert refused["error"]["code"] == "agent_unavailable"
    assert row_count(triage, "task") == 1


def test_create_task_rejects_stale_source_after_source_update(triage):
    post = triage.post("Original finding")
    body = task_body(post)
    triage.call("PATCH", f"posts/{post['id']}", {
        "expected_revision": post["revision"],
        "content": {"media_type": "text/plain", "text": "Updated finding"}})
    stale = create_task(triage, body, status=409)
    assert stale["error"]["code"] == "stale_source"
    assert row_count(triage, "task") == 0


def test_create_task_defaults_and_idempotent_replay(triage):
    post = triage.post("Minimal intake finding")
    body = {"source": {"kind": "board_post", "id": post["id"], "revision": post["revision"]},
            "expected_source_revision": post["revision"], "title": "Minimal task"}
    key = uid("key")
    first = create_task(triage, body, key=key)
    assert first["status"] == "queued" and first["priority"] == "medium"
    assert first["description"] == "" and first["scope_ids"] == []
    assert first["required_capabilities"] == []
    assert first["scheduling"]["assigned_agent_id"] is None
    replay = create_task(triage, body, key=key)
    assert replay == first
    assert row_count(triage, "task") == 1
    conflict = create_task(triage, {**body, "title": "Different title"}, key=key, status=409)
    assert conflict["error"]["code"] == "idempotency_conflict"
    assert row_count(triage, "task") == 1


def test_agents_and_observers_cannot_draft_or_create(triage):
    worker = triage.agent("Worker")
    post = triage.post("Some finding")
    body = task_body(post)
    for token in (triage.credential(worker), triage.credential(role="observer")):
        refused = draft(triage, "board_post", post, token=token, status=403)
        assert refused["error"]["code"] == "forbidden"
        refused = create_task(triage, body, token=token, status=403)
        assert refused["error"]["code"] == "forbidden"
    human = triage.credential(role="human")
    assert draft(triage, "board_post", post, token=human)["draft"]["title"] == "Some finding"
    task = create_task(triage, body, token=human)
    assert task["status"] == "queued"
    assert row_count(triage, "task") == 1


def test_strict_models_reject_extra_fields_unknown_kind_and_bounds(triage):
    post = triage.post("Strict source")
    source = {"kind": "board_post", "id": post["id"], "revision": post["revision"]}
    bad_drafts = (
        {"source": source, "extra": True},
        {"source": {**source, "extra": True}},
        {"source": {**source, "kind": "unknown_kind"}},
        {"source": {**source, "revision": 0}},
        {"source": {**source, "revision": "1"}},
        {"source": {**source, "revision": True}},
        {"source": {**source, "id": ""}},
        {"source": []},
        {},
    )
    before_tasks = row_count(triage, "task")
    for body in bad_drafts:
        refused = triage.call("POST", draft_route(triage), body, status=422)
        assert refused["error"]["code"] == "invalid_request"
    base = task_body(post)
    bad_creates = (
        {**base, "extra": True},
        {**base, "title": ""},
        {**base, "title": "   "},
        {**base, "title": "x" * 513},
        {**base, "description": "x" * 65537},
        {**base, "priority": "critical"},
        {**base, "scope_ids": [f"scope_{index}" for index in range(33)]},
        {**base, "required_capabilities": ["cap"] * 33},
        {**base, "expected_source_revision": 0},
        {**base, "expected_source_revision": True},
        {**base, "expected_source_revision": "1"},
        {**base, "assigned_agent_id": ""},
        {**base, "source": {**base["source"], "kind": "unknown_kind"}},
        {**base, "source": {**base["source"], "extra": 1}},
    )
    for body in bad_creates:
        refused = create_task(triage, body, status=422)
        assert refused["error"]["code"] == "invalid_request"
    assert row_count(triage, "task") == before_tasks
    urgent = create_task(triage, {**base, "priority": "urgent"})
    assert urgent["priority"] == "urgent"


def test_policy_rejects_malformed_types():
    for kwargs in ({"enabled": "true"}, {"enabled": 1}, {"enabled": None}):
        with pytest.raises(ValueError):
            intake.IntakePolicy(**kwargs)
    assert intake.IntakePolicy(enabled=True).enabled is True


def test_integration_config_parses_strict_policy(tmp_path):
    from hivemind import capabilities
    from hivemind.model_wiring import integration_options
    assert "intake" in capabilities.FEATURE_MODULES
    path = tmp_path / "integration.json"
    path.write_text(json.dumps({"intake": {"policy": {"enabled": True}}}))
    options = integration_options(path)
    assert options["intake"]["policy"] == intake.IntakePolicy(enabled=True)
    path.write_text(json.dumps({"intake": {}}))
    assert integration_options(path)["intake"]["policy"].enabled is False
    path.write_text(json.dumps({"intake": {"policy": {}}}))
    assert integration_options(path)["intake"]["policy"].enabled is False
    for bad in ({"intake": {"policy": {"enabled": "true"}}},
                {"intake": {"policy": {"enabled": 1}}},
                {"intake": {"policy": {"extra": True}}},
                {"intake": {"extra": {}}},
                {"intake": {"policy": []}},
                {"intake": []},
                {"intake": {"policy": {"enabled": True}, "extra": 1}}):
        path.write_text(json.dumps(bad))
        with pytest.raises(ValueError):
            integration_options(path)
