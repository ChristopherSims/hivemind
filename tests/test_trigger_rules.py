"""Trigger rules: CRUD authority, event matching, allowlisted actions, dedupe, dry-run, default off."""
import json

import pytest

from hivemind import trigger_rules as tr
from hivemind.storage import digest, uid
from tests.capability_harness import admin_principal_id, install_capability, row_count


def enable(world, **extra):
    policy = tr.TriggerPolicy(enabled=True, operator_principal_id=admin_principal_id(world),
                              project_ids=(world.project,), **extra)
    install_capability(world, tr, policy=policy)
    return world


@pytest.fixture
def rules(world):
    return enable(world, max_rules_per_project=2)


def rules_url(world):
    return f"projects/{world.project}/trigger-rules"


def create_rule(world, *, event="task.status_changed", match=None, action=None, title="Rule",
                enabled=True, token=None, key=None, status=200):
    body = {
        "title": title, "event": event, "enabled": enabled,
        "match": match if match is not None else {"task_status": "completed"},
        "action": action or {"type": "create_task", "title": "Follow up",
                             "description": "Do the follow-up work."},
    }
    return world.call("POST", rules_url(world), body, token=token, key=key, status=status)


def complete(world, task, status="completed"):
    store = world.app.state.store
    with store.transaction():
        body = {**task, "status": status}
        return store.save("task", world.project, store.raw(task["id"])["owner"], body,
                          expected=task["revision"])


def tick(world, **body):
    return world.call("POST", f"{rules_url(world)}:tick", body or {})


def test_disabled_by_default_blocks_writes_and_reads_empty(world):
    data = world.call("GET", rules_url(world))
    assert data == {"enabled": False, "rules": []}
    create_rule(world, status=409)
    world.call("POST", f"{rules_url(world)}:tick", {}, status=409)


def test_create_requires_operator_and_idempotency_key(rules):
    agent = rules.agent("Builder")
    token = rules.credential(agent)
    create_rule(rules, token=token, status=403)
    body = {"title": "Rule", "event": "task.status_changed",
            "match": {"task_status": "completed"},
            "action": {"type": "create_task", "title": "T", "description": "D"}}
    response = rules.client.post("/v1/" + rules_url(rules), json=body,
                                 headers={"Authorization": "Bearer " + rules.owner})
    assert response.status_code == 422, response.text
    saved = create_rule(rules)
    assert saved["event"] == "task.status_changed" and saved["revision"] == 1


def test_models_reject_mismatched_event_match_and_action_fields(rules):
    create_rule(rules, match={}, status=422)
    create_rule(rules, event="verification.decided", match={"task_status": "completed"}, status=422)
    create_rule(rules, event="memory_dispute.created", match={"task_status": "completed"}, status=422)
    create_rule(rules, action={"type": "create_task", "title": "x"}, status=422)
    create_rule(rules, action={"type": "notify_agent", "agent_id": "agt_x", "message": "hi",
                               "title": "nope"}, status=422)
    create_rule(rules, action={"type": "shell", "title": "x", "description": "y"}, status=422)


def test_completed_task_fires_create_task_once_with_assignment_and_trigger_block(rules):
    worker = rules.agent("FollowUp")
    rule = create_rule(rules, action={"type": "create_task", "title": "Follow up",
                                      "description": "Do it.", "assigned_agent_id": worker["id"],
                                      "priority": "high"})
    task = rules.call("POST", "tasks", {"project_id": rules.project, "title": "Original"})
    assert tick(rules)["fired"] == []
    complete(rules, task)
    first = tick(rules)
    assert len(first["fired"]) == 1
    entry = first["fired"][0]
    assert entry["rule_id"] == rule["id"] and entry["outcome"] == "applied"
    assert entry["firing_id"] == digest(["trigger-firing", rule["id"], "task", task["id"], 2])
    created = rules.call("GET", f"tasks/{entry['result_id']}")
    assert created["status"] == "queued"
    assert created["scheduling"]["assigned_agent_id"] == worker["id"]
    assert created["trigger"]["rule_id"] == rule["id"]
    assert created["trigger"]["source_id"] == task["id"]
    second = tick(rules)
    assert second["fired"] == []
    assert row_count(rules, "trigger_firing") == 1
    store = rules.app.state.store
    cursor = store.raw("trigger_cursor_" + rules.project)
    with store.transaction():
        cursor_body = json.loads(cursor["body"])
        cursor_body["cursors"] = {}
        store.save("trigger_cursor", rules.project, cursor["owner"], cursor_body,
                   expected=cursor["revision"], history=False, index=False)
    lagged = tick(rules)
    assert lagged["fired"] == [] and lagged["duplicates"] >= 1
    assert row_count(rules, "trigger_firing") == 1


def test_filters_event_status_and_agent(rules):
    worker = rules.agent("Worker")
    rule = create_rule(rules, match={"task_status": "failed", "agent_id": worker["id"]})
    mine = rules.call("POST", "tasks", {"project_id": rules.project, "title": "Mine"})
    other = rules.call("POST", "tasks", {"project_id": rules.project, "title": "Other"})
    complete(rules, other, "failed")
    assert tick(rules)["fired"] == []
    store = rules.app.state.store
    with store.transaction():
        body = {**mine, "status": "failed",
                "scheduling": {**(mine.get("scheduling") or {}), "assigned_agent_id": worker["id"]}}
        store.save("task", rules.project, store.raw(mine["id"])["owner"], body, expected=mine["revision"])
    result = tick(rules)
    assert [item["rule_id"] for item in result["fired"]] == [rule["id"]]


def test_memory_dispute_fires_private_agent_notification_that_can_be_acked(rules):
    worker = rules.agent("Reporter")
    token = rules.credential(worker)
    create_rule(rules, event="memory_dispute.created", match={},
                action={"type": "notify_agent", "agent_id": worker["id"],
                        "message": "A dispute was filed for review."})
    store = rules.app.state.store
    dispute = {"id": uid("memory_dispute"), "project_id": rules.project, "status": "reported"}
    with store.transaction():
        store.save("memory_dispute", rules.project, "principal_owner", dispute)
    result = tick(rules)
    notice_id = result["fired"][0]["result_id"]
    feed = rules.call("GET", f"agents/{worker['id']}/notifications?project_id={rules.project}",
                      token=token)
    assert [item["id"] for item in feed] == [notice_id]
    assert feed[0]["type"] == "trigger_notice"
    rules.call("POST", f"notifications/{notice_id}:ack", {}, token=token)


def test_dry_run_reports_planned_fire_and_writes_nothing(rules):
    create_rule(rules)
    task = rules.call("POST", "tasks", {"project_id": rules.project, "title": "Original"})
    complete(rules, task)
    planned = rules.call("POST", f"{rules_url(rules)}:dry-run", {})
    assert len(planned["planned"]) == 1
    assert planned["planned"][0]["would_fire"] is True
    assert planned["fired"] == []
    assert row_count(rules, "trigger_firing") == 0
    assert len(tick(rules)["fired"]) == 1


def test_disabled_rule_does_not_fire_and_patch_revision_is_fenced(rules):
    rule = create_rule(rules, enabled=False)
    task = rules.call("POST", "tasks", {"project_id": rules.project, "title": "Original"})
    complete(rules, task)
    assert tick(rules)["fired"] == []
    rules.call("PATCH", f"trigger-rules/{rule['id']}",
               {"expected_revision": 99, "enabled": True}, status=412)
    updated = rules.call("PATCH", f"trigger-rules/{rule['id']}",
                         {"expected_revision": 1, "enabled": True})
    assert updated["enabled"] is True and updated["revision"] == 2
    assert len(tick(rules)["fired"]) == 1


def test_tick_rejects_agents_and_supports_idempotent_replay(rules):
    agent = rules.agent("Plain")
    token = rules.credential(agent)
    rules.call("POST", f"{rules_url(rules)}:tick", {}, token=token, status=403)
    create_rule(rules)
    task = rules.call("POST", "tasks", {"project_id": rules.project, "title": "Original"})
    complete(rules, task)
    key = uid("key")
    first = rules.call("POST", f"{rules_url(rules)}:tick", {}, key=key)
    replay = rules.call("POST", f"{rules_url(rules)}:tick", {}, key=key)
    assert replay == first
    rules.call("POST", f"{rules_url(rules)}:tick", {"limit": 2}, key=key, status=409)
    assert row_count(rules, "trigger_firing") == 1


def test_rule_limit_and_delete_authority(rules):
    first = create_rule(rules, title="Rule 0")
    second = create_rule(rules, title="Rule 1")
    over = create_rule(rules, title="Rule 2", status=422)
    assert over["error"]["code"] == "trigger_rule_limit"
    agent = rules.agent("Deleter")
    token = rules.credential(agent)
    rules.call("DELETE", f"trigger-rules/{second['id']}?expected_revision=1",
               token=token, status=403)
    stale = rules.call("DELETE", f"trigger-rules/{first['id']}?expected_revision=99", status=412)
    assert stale["error"]["code"] == "revision_conflict"
    deleted = rules.call("DELETE", f"trigger-rules/{first['id']}?expected_revision=1")
    assert deleted == {"rule_id": first["id"], "deleted": True}
    remaining = rules.call("GET", rules_url(rules))["rules"]
    assert [item["id"] for item in remaining] == [second["id"]]


def test_firing_list_and_detail_are_authorized(rules):
    create_rule(rules)
    task = rules.call("POST", "tasks", {"project_id": rules.project, "title": "Original"})
    complete(rules, task)
    fired = tick(rules)["fired"][0]
    listing = rules.call("GET", f"projects/{rules.project}/trigger-firings?limit=10")
    assert [item["id"] for item in listing["firings"]] == [fired["firing_id"]]
    detail = rules.call("GET", f"trigger-firings/{fired['firing_id']}")
    assert detail["outcome"] == "applied" and detail["source_id"] == task["id"]


def test_rows_created_before_rule_never_fire(rules):
    task = rules.call("POST", "tasks", {"project_id": rules.project, "title": "Before"})
    complete(rules, task)
    create_rule(rules)
    assert tick(rules)["fired"] == []


def test_missing_target_agent_records_skipped_firing_and_advances_cursor(rules):
    worker = rules.agent("Gone")
    create_rule(rules, action={"type": "notify_agent", "agent_id": worker["id"],
                               "message": "Check the floor."})
    task = rules.call("POST", "tasks", {"project_id": rules.project, "title": "Original"})
    complete(rules, task)
    store = rules.app.state.store
    with store.transaction():
        store.db.execute("UPDATE resources SET deleted=1 WHERE id=?", (worker["id"],))
    result = tick(rules)
    assert result["fired"][0]["outcome"] == "skipped"
    detail = rules.call("GET", f"trigger-firings/{result['fired'][0]['firing_id']}")
    assert detail["error_code"] == "agent_unavailable"
    assert row_count(rules, "notification") == 0
    assert tick(rules)["fired"] == []


def test_cursor_and_firing_rows_skip_history_and_index(rules):
    create_rule(rules)
    task = rules.call("POST", "tasks", {"project_id": rules.project, "title": "Original"})
    complete(rules, task)
    firing_id = tick(rules)["fired"][0]["firing_id"]
    store = rules.app.state.store
    cursor = store.raw("trigger_cursor_" + rules.project)
    assert json.loads(cursor["body"])["cursors"]
    for identity in (cursor["id"], firing_id):
        assert store.db.execute("SELECT count(*) FROM versions WHERE id=?",
                                (identity,)).fetchone()[0] == 0
        assert store.db.execute("SELECT count(*) FROM jobs WHERE resource=?",
                                (identity,)).fetchone()[0] == 0


def test_background_runner_fires_with_configured_operator(world):
    rules = enable(world, interval_seconds=0.0)
    create_rule(rules)
    task = rules.call("POST", "tasks", {"project_id": rules.project, "title": "Original"})
    complete(rules, task)
    runner = rules.app.state.trigger_rules
    runner.scheduled_tick()
    assert row_count(rules, "trigger_firing") == 1


def test_background_runner_fails_closed_without_operator(world):
    install_capability(world, tr, policy=tr.TriggerPolicy(enabled=True, operator_principal_id=None,
                                                          project_ids=(world.project,)))
    with pytest.raises(tr.Problem) as error:
        world.app.state.trigger_rules.scheduled_tick()
    assert error.value.code == "configured_operator_unavailable"


def test_rule_create_task_applies_approved_playbook_and_rejects_draft(rules):
    from hivemind import playbooks as pb
    install_capability(rules, pb, policy=pb.PlaybookPolicy(enabled=True))
    book = rules.call("POST", f"projects/{rules.project}/playbooks", {
        "title": "Follow up", "instructions": "Do the follow-up.",
        "acceptance_checks": ["tests pass"]})
    rejected = create_rule(rules, action={"type": "create_task", "playbook_id": book["id"]},
                           status=422)
    assert rejected["error"]["code"] == "playbook_unavailable"
    rules.call("POST", f"playbooks/{book['id']}:approve", {"expected_revision": 1})
    rule = create_rule(rules, action={"type": "create_task", "playbook_id": book["id"]})
    assert rule["action"]["playbook_id"] == book["id"]
    task = rules.call("POST", "tasks", {"project_id": rules.project, "title": "Done"})
    complete(rules, task)
    fired = tick(rules)["fired"][0]
    assert fired["outcome"] == "applied"
    created = rules.call("GET", f"tasks/{fired['result_id']}")
    assert created["playbook"] == {"playbook_id": book["id"], "revision": 2, "title": "Follow up"}
    assert created["description"].startswith("Do the follow-up.")
    assert "## Acceptance checks" in created["description"]
    assert "- tests pass" in created["description"]
    assert created["trigger"]["rule_id"] == rule["id"]


def test_trigger_action_playbook_id_only_on_create_task(rules):
    missing = create_rule(rules, action={"type": "create_task", "playbook_id": "playbook_missing"},
                          status=422)
    assert missing["error"]["code"] == "playbook_unavailable"
    worker = rules.agent("Worker")
    invalid = create_rule(rules, action={"type": "notify_agent", "agent_id": worker["id"],
                                         "message": "hi", "playbook_id": "playbook_missing"},
                          status=422)
    assert invalid["error"]["code"] == "invalid_request"


def test_rule_rejects_missing_draft_archived_and_cross_project_playbooks(rules):
    from hivemind import playbooks as pb
    install_capability(rules, pb, policy=pb.PlaybookPolicy(enabled=True))
    missing = create_rule(rules, action={"type": "create_task", "playbook_id": "playbook_missing"},
                          status=422)
    assert missing["error"]["code"] == "playbook_unavailable"
    book = rules.call("POST", f"projects/{rules.project}/playbooks", {
        "title": "Follow up", "instructions": "Do the follow-up."})
    draft = create_rule(rules, action={"type": "create_task", "playbook_id": book["id"]},
                        status=422)
    assert draft["error"]["code"] == "playbook_unavailable"
    rules.call("POST", f"playbooks/{book['id']}:approve", {"expected_revision": 1})
    rules.call("POST", f"playbooks/{book['id']}:archive", {"expected_revision": 2})
    archived = create_rule(rules, action={"type": "create_task", "playbook_id": book["id"]},
                           status=422)
    assert archived["error"]["code"] == "playbook_unavailable"
    store = rules.app.state.store
    with store.transaction():
        store.db.execute("INSERT INTO projects(id, title) VALUES(?,?)", ("project_other", "Other"))
    foreign_book = rules.call("POST", "projects/project_other/playbooks", {
        "title": "Foreign", "instructions": "Elsewhere."})
    rules.call("POST", f"playbooks/{foreign_book['id']}:approve", {"expected_revision": 1})
    foreign = create_rule(rules, action={"type": "create_task",
                                         "playbook_id": foreign_book["id"]}, status=422)
    assert foreign["error"]["code"] == "playbook_unavailable"


def test_rule_update_rejects_unapproved_playbook(rules):
    from hivemind import playbooks as pb
    install_capability(rules, pb, policy=pb.PlaybookPolicy(enabled=True))
    book = rules.call("POST", f"projects/{rules.project}/playbooks", {
        "title": "Follow up", "instructions": "Do the follow-up."})
    rule = create_rule(rules)
    refused = rules.call("PATCH", f"trigger-rules/{rule['id']}",
                         {"expected_revision": 1,
                          "action": {"type": "create_task", "playbook_id": book["id"]}},
                         status=422)
    assert refused["error"]["code"] == "playbook_unavailable"
    rules.call("POST", f"playbooks/{book['id']}:approve", {"expected_revision": 1})
    updated = rules.call("PATCH", f"trigger-rules/{rule['id']}",
                         {"expected_revision": 1,
                          "action": {"type": "create_task", "playbook_id": book["id"]}})
    assert updated["action"]["playbook_id"] == book["id"]


def test_firing_archived_playbook_records_failed_firing(rules):
    from hivemind import playbooks as pb
    install_capability(rules, pb, policy=pb.PlaybookPolicy(enabled=True))
    book = rules.call("POST", f"projects/{rules.project}/playbooks", {
        "title": "Follow up", "instructions": "Do the follow-up."})
    rules.call("POST", f"playbooks/{book['id']}:approve", {"expected_revision": 1})
    create_rule(rules, action={"type": "create_task", "playbook_id": book["id"]})
    rules.call("POST", f"playbooks/{book['id']}:archive", {"expected_revision": 2})
    task = rules.call("POST", "tasks", {"project_id": rules.project, "title": "Done"})
    complete(rules, task)
    result = tick(rules)
    assert result["fired"][0]["outcome"] == "failed"
    detail = rules.call("GET", f"trigger-firings/{result['fired'][0]['firing_id']}")
    assert detail["error_code"] == "playbook_unavailable"
    assert row_count(rules, "task") == 1


def test_firing_playbook_rule_respects_overrides(world):
    from hivemind import playbooks as pb
    enable(world)
    install_capability(world, pb, policy=pb.PlaybookPolicy(enabled=True))
    book = world.call("POST", f"projects/{world.project}/playbooks", {
        "title": "Follow up", "instructions": "Do the follow-up.",
        "acceptance_checks": ["tests pass"], "required_capabilities": ["backend"]})
    world.call("POST", f"playbooks/{book['id']}:approve", {"expected_revision": 1})
    worker = world.agent("FollowUp")
    create_rule(world, action={"type": "create_task", "playbook_id": book["id"],
                               "title": "Custom title", "description": "Custom body.",
                               "assigned_agent_id": worker["id"], "priority": "high"})
    task = world.call("POST", "tasks", {"project_id": world.project, "title": "Done"})
    complete(world, task)
    fired = tick(world)["fired"][0]
    created = world.call("GET", f"tasks/{fired['result_id']}")
    assert created["title"] == "Custom title"
    assert created["description"].startswith("Custom body.")
    assert "## Acceptance checks" in created["description"]
    assert created["required_capabilities"] == ["backend"]
    assert created["scheduling"]["assigned_agent_id"] == worker["id"]
    assert created["playbook"] == {"playbook_id": book["id"], "revision": 2,
                                   "title": "Follow up"}


def test_integration_config_parses_strict_policy(tmp_path):
    from hivemind.model_wiring import integration_options
    path = tmp_path / "integration.json"
    path.write_text(json.dumps({"trigger_rules": {"policy": {
        "enabled": True, "operator_principal_id": "p1", "project_ids": ["proj"],
        "interval_seconds": 5, "max_rules_per_project": 4, "max_firings_per_tick": 8}}}))
    options = integration_options(path)
    assert options["trigger_rules"]["policy"].project_ids == ("proj",)
    path.write_text(json.dumps({"trigger_rules": {"policy": {"enabled": True, "extra": 1}}}))
    with pytest.raises(ValueError):
        integration_options(path)


def test_delete_idempotency_replay_returns_cached_receipt(rules):
    rule = create_rule(rules)
    key = uid("key")
    first = rules.call("DELETE", f"trigger-rules/{rule['id']}?expected_revision=1", key=key)
    assert first == {"rule_id": rule["id"], "deleted": True}
    replay = rules.call("DELETE", f"trigger-rules/{rule['id']}?expected_revision=1", key=key)
    assert replay == first
    rules.call("DELETE", f"trigger-rules/{rule['id']}?expected_revision=1", status=404)


def test_non_member_gets_404_when_enabled_and_disabled(world):
    rules = enable(world, max_rules_per_project=2)
    rule = create_rule(rules)
    store = rules.app.state.store
    with store.transaction():
        store.db.execute("INSERT INTO projects(id, title) VALUES(?,?)",
                         ("project_other", "Other"))
    outsider = rules.credential(role="agent", project="project_other")
    create_rule(rules, token=outsider, status=404)
    rules.call("POST", f"{rules_url(rules)}:tick", {}, token=outsider, status=404)
    rules.call("POST", f"{rules_url(rules)}:dry-run", {}, token=outsider, status=404)
    rules.call("GET", rules_url(rules), token=outsider, status=404)
    rules.call("PATCH", f"trigger-rules/{rule['id']}",
               {"expected_revision": 1, "title": "Nope"}, token=outsider, status=404)
    rules.call("DELETE", f"trigger-rules/{rule['id']}?expected_revision=1",
               token=outsider, status=404)
    install_capability(rules, tr, policy=tr.TriggerPolicy())
    create_rule(rules, token=outsider, status=404)
    rules.call("POST", f"{rules_url(rules)}:tick", {}, token=outsider, status=404)
    rules.call("POST", f"{rules_url(rules)}:dry-run", {}, token=outsider, status=404)
    rules.call("GET", rules_url(rules), token=outsider, status=404)
    rules.call("PATCH", f"trigger-rules/{rule['id']}",
               {"expected_revision": 1, "title": "Nope"}, token=outsider, status=404)
    rules.call("DELETE", f"trigger-rules/{rule['id']}?expected_revision=1",
               token=outsider, status=404)
    create_rule(rules, status=409)
    rules.call("POST", f"{rules_url(rules)}:tick", {}, status=409)
    rules.call("POST", f"{rules_url(rules)}:dry-run", {}, status=409)
    rules.call("PATCH", f"trigger-rules/{rule['id']}",
               {"expected_revision": 1, "title": "Member"}, status=409)
    rules.call("DELETE", f"trigger-rules/{rule['id']}?expected_revision=1", status=409)
    assert rules.call("GET", rules_url(rules)) == {"enabled": False, "rules": []}


def test_observer_and_agent_denials(rules):
    rule = create_rule(rules)
    observer = rules.credential(role="observer")
    create_rule(rules, token=observer, status=403)
    rules.call("POST", f"{rules_url(rules)}:tick", {}, token=observer, status=403)
    rules.call("POST", f"{rules_url(rules)}:dry-run", {}, token=observer, status=403)
    # Observer is a member read role: listing rules is allowed, like other project reads.
    listed = rules.call("GET", rules_url(rules), token=observer)
    assert [item["id"] for item in listed["rules"]] == [rule["id"]]
    agent = rules.agent("Worker")
    token = rules.credential(agent)
    rules.call("PATCH", f"trigger-rules/{rule['id']}",
               {"expected_revision": 1, "title": "Nope"}, token=token, status=403)
    rules.call("POST", f"{rules_url(rules)}:dry-run", {}, token=token, status=403)
    rules.call("POST", f"{rules_url(rules)}:tick", {}, token=token, status=403)


def test_private_source_firing_is_hidden_from_other_agents(rules):
    owner = rules.agent("SourceOwner")
    other = rules.agent("Other")
    other_token = rules.credential(other)
    create_rule(rules, event="memory_dispute.created", match={},
                action={"type": "notify_agent", "agent_id": owner["id"],
                        "message": "A private dispute was filed."})
    store = rules.app.state.store
    dispute = {"id": uid("memory_dispute"), "project_id": rules.project, "status": "reported"}
    with store.transaction():
        store.save("memory_dispute", rules.project, "principal_owner", dispute,
                   private=owner["id"])
    result = tick(rules)
    assert len(result["fired"]) == 1
    firing_id = result["fired"][0]["firing_id"]
    assert store.raw(firing_id)["private_agent"] == owner["id"]
    admin_listing = rules.call("GET", f"projects/{rules.project}/trigger-firings?limit=10")
    assert [item["id"] for item in admin_listing["firings"]] == [firing_id]
    rules.call("GET", f"trigger-firings/{firing_id}")
    other_listing = rules.call("GET", f"projects/{rules.project}/trigger-firings?limit=10",
                               token=other_token)
    assert other_listing["firings"] == []
    rules.call("GET", f"trigger-firings/{firing_id}", token=other_token, status=404)


def test_scan_skips_private_sources_not_visible_to_operator(world):
    operator_agent = world.agent("Operator")
    operator_token = world.credential(operator_agent)
    store = world.app.state.store
    principal_id = store.db.execute(
        "SELECT id FROM principals WHERE agent=? ORDER BY rowid DESC LIMIT 1",
        (operator_agent["id"],)).fetchone()["id"]
    policy = tr.TriggerPolicy(enabled=True, operator_principal_id=principal_id,
                              project_ids=(world.project,))
    install_capability(world, tr, policy=policy)
    create_rule(world)
    private_owner = world.agent("Secret")
    hidden = world.call("POST", "tasks", {"project_id": world.project, "title": "Hidden"})
    visible = world.call("POST", "tasks", {"project_id": world.project, "title": "Visible"})
    complete(world, hidden)
    complete(world, visible)
    with store.transaction():
        store.db.execute("UPDATE resources SET private_agent=? WHERE id=?",
                         (private_owner["id"], hidden["id"]))
    result = world.call("POST", f"{rules_url(world)}:tick", {}, token=operator_token)
    assert [item["source_id"] for item in result["fired"]] == [visible["id"]]


def test_firing_hidden_after_source_becomes_private(rules):
    owner = rules.agent("Owner")
    plain = rules.agent("Plain")
    plain_token = rules.credential(plain)
    create_rule(rules)
    task = rules.call("POST", "tasks", {"project_id": rules.project, "title": "Original"})
    complete(rules, task)
    fired = tick(rules)["fired"][0]
    listing = rules.call("GET", f"projects/{rules.project}/trigger-firings?limit=10",
                         token=plain_token)
    assert [item["id"] for item in listing["firings"]] == [fired["firing_id"]]
    rules.call("GET", f"trigger-firings/{fired['firing_id']}", token=plain_token)
    store = rules.app.state.store
    with store.transaction():
        store.db.execute("UPDATE resources SET private_agent=? WHERE id=?",
                         (owner["id"], task["id"]))
    listing = rules.call("GET", f"projects/{rules.project}/trigger-firings?limit=10",
                         token=plain_token)
    assert listing["firings"] == []
    rules.call("GET", f"trigger-firings/{fired['firing_id']}", token=plain_token, status=404)
    admin_listing = rules.call("GET", f"projects/{rules.project}/trigger-firings?limit=10")
    assert [item["id"] for item in admin_listing["firings"]] == [fired["firing_id"]]


def test_background_runner_contains_project_errors(world):
    rules = enable(world, interval_seconds=0.0)
    create_rule(rules)
    task = rules.call("POST", "tasks", {"project_id": rules.project, "title": "Original"})
    complete(rules, task)
    policy = tr.TriggerPolicy(enabled=True,
                              operator_principal_id=admin_principal_id(world),
                              project_ids=("project_missing", world.project),
                              interval_seconds=0.0)
    install_capability(world, tr, policy=policy)
    report = world.app.state.trigger_rules.scheduled_tick()
    assert row_count(world, "trigger_firing") == 1
    errors = [item for item in report if item.get("project_id") == "project_missing"]
    assert len(errors) == 1 and errors[0]["error"] == "not_found"
    successes = [item for item in report if item.get("project_id") == world.project]
    assert len(successes) == 1 and len(successes[0]["fired"]) == 1


def test_background_runner_missing_operator_principal_raises(world):
    install_capability(world, tr, policy=tr.TriggerPolicy(
        enabled=True, operator_principal_id="principal_missing",
        project_ids=(world.project,)))
    with pytest.raises(tr.Problem) as error:
        world.app.state.trigger_rules.scheduled_tick()
    assert error.value.code == "configured_operator_unavailable"


def test_policy_rejects_malformed_types():
    for kwargs in ({"enabled": "true"}, {"enabled": 1},
                   {"operator_principal_id": 123}, {"operator_principal_id": ""},
                   {"operator_principal_id": "x" * 129},
                   {"project_ids": ["proj"]}, {"project_ids": ("ok", 1)},
                   {"project_ids": ("",)}, {"max_rules_per_project": True},
                   {"max_firings_per_tick": False}):
        with pytest.raises(ValueError):
            tr.TriggerPolicy(**kwargs)
    policy = tr.TriggerPolicy(enabled=True, operator_principal_id=None, project_ids=("proj",))
    assert policy.enabled is True


def test_integration_config_rejects_malformed_policy(tmp_path):
    from hivemind.model_wiring import integration_options
    path = tmp_path / "integration.json"
    bad_policies = [
        {"enabled": "false"},
        {"enabled": 1},
        {"enabled": True, "operator_principal_id": ""},
        {"enabled": True, "operator_principal_id": 12},
        {"enabled": True, "operator_principal_id": "x" * 129},
        {"enabled": True, "project_ids": ["ok", 2]},
        {"enabled": True, "project_ids": "proj"},
    ]
    for policy in bad_policies:
        path.write_text(json.dumps({"trigger_rules": {"policy": policy}}))
        with pytest.raises(ValueError):
            integration_options(path)
    path.write_text(json.dumps({"trigger_rules": {"policy": {
        "enabled": True, "operator_principal_id": None, "project_ids": ["proj"]}}}))
    assert integration_options(path)["trigger_rules"]["policy"].operator_principal_id is None
