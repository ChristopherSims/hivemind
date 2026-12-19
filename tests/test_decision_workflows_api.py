import json
import time
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from conftest import World
from hivemind import decision_api
from hivemind.api import create_app
from hivemind.blocked_tasks import BlockedTasksPolicy
from hivemind.capability_routing import RoutingPolicy
from hivemind.cli import initialize
from hivemind.decision_api import DecisionSource
from hivemind.decision_engine import STRATEGIES, DecisionPolicy, Engine, Limit, Profile
from hivemind.storage import Problem, digest, uid


@pytest.fixture
def pilot(tmp_path):
    config = json.loads(initialize(tmp_path).read_text())
    profiles = {"laya-local": Profile(port=8000, revision="fixture"), "second": Profile(port=8001, revision="2")}
    policy = DecisionPolicy(enabled=True, allow_model_calls=True, timeout_ms=10000,
                            profiles=profiles, strategies={s: Limit(enabled=True, max_mode="automatic")
                                                          for s in STRATEGIES})
    engine = Engine(policy, lambda *args: {"choice": "routine", "confidence": .9})
    app = create_app(tmp_path, workers=False, capability_options={
        "decision_api": {"engine": engine},
        "capability_routing": {"policy": RoutingPolicy(enabled=True)},
        "blocked_tasks": {"policy": BlockedTasksPolicy(explain_enabled=True)}})
    with TestClient(app) as client:
        yield World(app, client, config), engine


def enable(w, strategies, mode="advisory", background=False):
    path = f"projects/{w.project}/decision-settings"
    settings = {"profile": "laya-local", "strategies": dict.fromkeys(strategies, ""),
                "mode": mode, "background": background}
    for revision in (0, 1):
        saved = w.call("PUT", path, dict(settings, expected_revision=revision))
    assert saved["mode"] == mode


def admin_principal(w):
    store = w.app.state.store
    return dict(store.db.execute("SELECT * FROM principals WHERE role='admin'").fetchone())


def make_memory(w, title, text, evidence="Supporting observation"):
    post = w.post(evidence)
    return w.call("POST", "memories", {
        "project_id": w.project, "title": title,
        "content": {"media_type": "text/plain", "text": text},
        "scope_kind": "project", "scope_owner_id": w.project,
        "validity": {"valid_from": "2020-01-01T00:00:00Z", "valid_until": "2999-01-01T00:00:00Z"},
        "evidence_refs": [{"kind": "board_post", "id": post["id"], "revision": post["revision"]}]})


def mutate_settings(w, mutate):
    current = w.call("GET", f"projects/{w.project}/decision-settings")
    store = w.app.state.store
    row = store.raw(current["id"], "decision_settings")
    body = json.loads(row["body"])
    mutate(body)
    with store.transaction():
        store.save("decision_settings", w.project, row["owner"], body,
                   expected=row["revision"], index=False)


def test_priority_preview_groups_floor_replay_and_exclusions(pilot):
    w, engine = pilot
    url = f"projects/{w.project}/decisions:priority"
    before = w.call("POST", url, {"limit": 8}, status=403)
    assert before["error"]["code"] == "strategy_disabled"
    enable(w, ["priority"], "advisory")
    empty = w.call("POST", url, {"limit": 8}, status=409)
    assert empty["error"]["code"] == "insufficient_candidates"

    urgent = w.call("POST", "tasks", {"project_id": w.project, "title": "Tie model urgent"})
    routine = w.call("POST", "tasks", {"project_id": w.project, "title": "Tie model routine"})
    fallback = w.call("POST", "tasks", {"project_id": w.project, "title": "Tie model fallback"})
    dispatched = w.call("POST", "tasks", {"project_id": w.project, "title": "Dispatched task"})
    demo = w.call("POST", "tasks", {"project_id": w.project, "title": "Demo task"})
    store = w.app.state.store
    for task, changes in ((dispatched, {"scheduling": {"state": "dispatched", "attempts": 0, "escalated": False}}),
                          (demo, {"demo": True})):
        row = store.raw(task["id"], "task")
        body = json.loads(row["body"])
        body.update(changes)
        with store.transaction():
            store.save("task", w.project, row["owner"], body, expected=row["revision"])
    plan = w.call("POST", "task-plans", {"project_id": w.project, "title": "Planned", "tasks": [
        {"key": "floor", "title": "Floor high", "priority": 2},
        {"key": "oponly", "title": "Operator only", "priority": 7},
        {"key": "blocked", "title": "Blocked task", "priority": 9, "depends_on": ["floor"]}]})
    planned = {task["plan_key"]: task for task in plan["tasks"]}
    floor, oponly, blocked = planned["floor"], planned["oponly"], planned["blocked"]
    included = [urgent, routine, fallback, floor, oponly]

    calls = []
    labels = {"Tie model urgent": "urgent", "Tie model routine": "routine",
              "Tie model fallback": "bogus", "Floor high": "routine", "Operator only": "abstain"}

    def provider(profile, state, question, choices, timeout):
        title = json.loads(state)[0]["title"]
        calls.append(title)
        return {"choice": labels.get(title, "routine"), "confidence": .8}

    engine.provider = provider
    result = w.call("POST", url, {"limit": 8})
    assert result["advisory_only"] is True
    assert result["note"] == ("Advisory queue order only. No task was moved, prioritized, dispatched or modified.")
    assert result["baseline"] == [oponly["id"], floor["id"], urgent["id"], routine["id"], fallback["id"]]
    assert sorted(calls) == sorted(["Tie model urgent", "Tie model routine", "Tie model fallback",
                                    "Floor high", "Operator only"])
    assert "Blocked task" not in calls and "Dispatched task" not in calls and "Demo task" not in calls
    for excluded in (blocked["id"], dispatched["id"], demo["id"]):
        assert excluded not in result["baseline"]

    groups = {entry["group"]: entry["tasks"] for entry in result["groups"]}
    assert [entry["group"] for entry in result["groups"]] == ["urgent", "high", "routine", "unranked"]
    assert [entry["task_id"] for entry in groups["urgent"]] == [oponly["id"], urgent["id"]]
    assert [entry["task_id"] for entry in groups["high"]] == [floor["id"]]
    assert [entry["task_id"] for entry in groups["routine"]] == [routine["id"]]
    assert [entry["task_id"] for entry in groups["unranked"]] == [fallback["id"]]
    by_id = {entry["task_id"]: entry for entry in result["baseline"]
             and [item for group in result["groups"] for item in group["tasks"]]}
    assert by_id[oponly["id"]]["operator_priority"] == 7
    assert by_id[oponly["id"]]["model_recommendation"] is None
    assert by_id[oponly["id"]]["model_status"] == "abstained"
    assert by_id[oponly["id"]]["confidence"] is None
    assert by_id[oponly["id"]]["decision_id"]
    assert by_id[floor["id"]]["operator_priority"] == 2
    assert by_id[floor["id"]]["model_recommendation"] == "routine"
    assert by_id[floor["id"]]["group"] == "high"
    assert by_id[urgent["id"]]["operator_priority"] == 0
    assert by_id[urgent["id"]]["model_recommendation"] == "urgent"
    assert by_id[fallback["id"]]["model_status"] == "fallback"
    assert result["evaluations"][fallback["id"]]["status"] == "fallback"
    assert result["evaluations"][fallback["id"]]["reason"] == "invalid_or_unavailable"
    assert result["evaluations"][fallback["id"]]["recommendation"] is None
    assert result["evaluations"][oponly["id"]]["status"] == "abstained"
    assert result["evaluations"][oponly["id"]]["reason"] == "insufficient_evidence"
    assert result["evaluations"][urgent["id"]]["recommendation"] == "urgent"
    assert result["evaluations"][urgent["id"]]["confidence"] == .8

    for task in included:
        fetched = w.call("GET", f"tasks/{task['id']}")
        assert fetched["revision"] == task["revision"] and fetched["status"] == "queued"
    decision_count = len(w.call("GET", f"projects/{w.project}/decisions"))
    assert decision_count == 5
    assert len(calls) == 5
    repeated = w.call("POST", url, {"limit": 8})
    assert repeated == result
    assert len(calls) == 5
    assert len(w.call("GET", f"projects/{w.project}/decisions")) == decision_count
    w.call("POST", url, {"limit": 8}, token=w.credential(role="observer"), status=403)


def test_duplicates_scope_replay_and_no_mutation(pilot):
    w, engine = pilot
    enable(w, ["duplicate"], "advisory")
    source = w.call("POST", "tasks", {"project_id": w.project, "title": "Build onboarding docs"})
    other = w.call("POST", "tasks", {"project_id": w.project, "title": "Build onboarding docs v2"})
    store = w.app.state.store
    foreign = uid("project")
    with store.transaction():
        store.db.execute("INSERT INTO projects(id,title) VALUES(?,?)", (foreign, "Other"))
    foreign_task = w.call("POST", "tasks", {"project_id": foreign, "title": "Build onboarding docs foreign"})
    engine.provider = lambda *args: {"choice": "duplicate", "confidence": .9}
    url = f"projects/{w.project}/decisions:duplicates"
    body = {"source": {"kind": "task", "id": source["id"], "revision": source["revision"]}, "limit": 4}
    relations_before = store.db.execute("SELECT COUNT(*) AS c FROM relations").fetchone()["c"]
    first = w.call("POST", url, body)
    assert first["advisory_only"] is True and first["strategy"] == "duplicate"
    assert first["source"] == body["source"]
    assert first["note"] == "Advisory suggestions only. No record was linked, merged, verified, closed or changed."
    ids = [entry["candidate"]["id"] for entry in first["candidates"]]
    assert ids == [other["id"]]
    assert source["id"] not in ids and foreign_task["id"] not in ids
    candidate = first["candidates"][0]["candidate"]
    assert candidate["kind"] == "task" and candidate["revision"] == other["revision"]
    assert candidate["title"] == "Build onboarding docs v2"
    decision = first["candidates"][0]["decision"]
    assert decision["strategy"] == "duplicate" and decision["status"] == "recommended"
    assert decision["recommendation"] == "duplicate"
    row_count = len(w.call("GET", f"projects/{w.project}/decisions"))
    assert row_count == 1
    second = w.call("POST", url, body)
    assert [entry["decision"]["id"] for entry in second["candidates"]] == [decision["id"]]
    assert len(w.call("GET", f"projects/{w.project}/decisions")) == row_count
    assert store.db.execute("SELECT COUNT(*) AS c FROM relations").fetchone()["c"] == relations_before
    assert store.raw(source["id"], "task")["revision"] == source["revision"]
    assert store.raw(other["id"], "task")["revision"] == other["revision"]
    w.call("POST", url, body, token=w.credential(role="observer"), status=403)
    invalid = w.call("POST", url, {"source": {"kind": "artifact", "id": source["id"], "revision": 1}}, status=422)
    assert invalid["error"]["code"] == "invalid_decision_source"
    lonely = w.call("POST", "tasks", {"project_id": w.project, "title": "zzzqqq unique"})
    none = w.call("POST", url, {"source": {"kind": "task", "id": lonely["id"], "revision": lonely["revision"]}})
    assert none["candidates"] == []


def test_pair_suggestions_skips_stale_missing_and_inaccessible_candidates(pilot):
    w, engine = pilot
    enable(w, ["duplicate"], "advisory")
    source = w.call("POST", "tasks", {"project_id": w.project, "title": "Find similar"})
    valid = w.call("POST", "tasks", {"project_id": w.project, "title": "Find similar valid"})
    stale = w.call("POST", "tasks", {"project_id": w.project, "title": "Find similar stale"})
    store = w.app.state.store
    row = store.raw(stale["id"], "task")
    body = json.loads(row["body"])
    body["title"] = "Find similar stale edited"
    with store.transaction():
        store.save("task", w.project, row["owner"], body, expected=row["revision"])
    decisions = w.app.state.service.decisions
    original = decisions._pair_candidates

    def fake(p, project, source_ref, query, limit):
        return [DecisionSource(kind="task", id=stale["id"], revision=stale["revision"]),
                DecisionSource(kind="task", id="task_missing", revision=1),
                DecisionSource(kind="task", id=valid["id"], revision=valid["revision"])]

    decisions._pair_candidates = fake
    try:
        engine.provider = lambda *args: {"choice": "duplicate", "confidence": .9}
        result = w.call("POST", f"projects/{w.project}/decisions:duplicates",
                        {"source": {"kind": "task", "id": source["id"], "revision": source["revision"]}})
    finally:
        decisions._pair_candidates = original
    assert [entry["candidate"]["id"] for entry in result["candidates"]] == [valid["id"]]


def test_conflicts_metadata_exclusions_and_no_disputes(pilot):
    w, engine = pilot
    enable(w, ["conflict"], "advisory")
    source = make_memory(w, "Indent style tabs", "Use tabs for indentation in this repository")
    candidate = make_memory(w, "Indent style spaces", "Use spaces for indentation in this repository")
    store = w.app.state.store
    foreign = uid("project")
    with store.transaction():
        store.db.execute("INSERT INTO projects(id,title) VALUES(?,?)", (foreign, "Other"))
    foreign_memory = {
        "id": uid("memory"), "project_id": foreign, "title": "Indent style foreign",
        "content": {"media_type": "text/plain", "text": "Use tabs for indentation elsewhere"},
        "status": "proposed", "evidence_refs": [], "created_at": "2020-01-01T00:00:00Z"}
    with store.transaction():
        store.save("memory", foreign, admin_principal(w)["id"], foreign_memory, index=False)
    engine.provider = lambda *args: {"choice": "conflicting", "confidence": .85}
    url = f"projects/{w.project}/decisions:conflicts"
    body = {"source": {"kind": "memory", "id": source["id"], "revision": source["revision"]}, "limit": 4}
    disputes_before = store.db.execute(
        "SELECT COUNT(*) AS c FROM resources WHERE kind='memory_dispute' AND deleted=0").fetchone()["c"]
    result = w.call("POST", url, body)
    assert result["advisory_only"] is True and result["strategy"] == "conflict"
    assert result["note"] == "Advisory suggestions only. No record was linked, merged, verified, closed or changed."
    entries = {entry["candidate"]["id"]: entry for entry in result["candidates"]}
    assert source["id"] not in entries
    assert foreign_memory["id"] not in entries
    assert candidate["id"] in entries
    meta = entries[candidate["id"]]["candidate"]
    assert meta["kind"] == "memory" and meta["title"] == candidate["title"]
    assert meta["created_at"] and meta["updated_at"]
    assert meta["scope_kind"] == "project" and meta["scope_owner_id"] == w.project
    assert meta["validity"] == {"valid_from": "2020-01-01T00:00:00Z", "valid_until": "2999-01-01T00:00:00Z"}
    decision = entries[candidate["id"]]["decision"]
    assert decision["strategy"] == "conflict" and decision["status"] == "recommended"
    assert decision["recommendation"] == "conflicting"
    assert store.db.execute(
        "SELECT COUNT(*) AS c FROM resources WHERE kind='memory_dispute' AND deleted=0").fetchone()["c"] == disputes_before == 0
    assert store.raw(source["id"], "memory")["revision"] == source["revision"]
    assert store.raw(candidate["id"], "memory")["revision"] == candidate["revision"]
    invalid = w.call("POST", url, {"source": {"kind": "task", "id": source["id"], "revision": 1}}, status=422)
    assert invalid["error"]["code"] == "invalid_decision_source"
    decisions = w.app.state.service.decisions
    original = decisions._pair_candidates
    decisions._pair_candidates = lambda p, project, source_ref, query, limit: [
        DecisionSource(kind="memory", id=foreign_memory["id"], revision=1),
        DecisionSource(kind="memory", id="memory_missing", revision=1),
        DecisionSource(kind="memory", id=candidate["id"], revision=candidate["revision"])]
    try:
        filtered = w.call("POST", url, body)
    finally:
        decisions._pair_candidates = original
    assert [entry["candidate"]["id"] for entry in filtered["candidates"]] == [candidate["id"]]


def test_projection_blocker_escalation_and_stale_omission(pilot):
    w, engine = pilot
    enable(w, ["blocker", "complexity"], "advisory")
    plan = w.call("POST", "task-plans", {"project_id": w.project, "title": "Blocked plan", "tasks": [
        {"key": "upstream", "title": "Upstream"},
        {"key": "downstream", "title": "Downstream", "depends_on": ["upstream"]}]})
    target = {task["plan_key"]: task for task in plan["tasks"]}["downstream"]
    url = f"projects/{w.project}/decisions:evaluate"
    body = {"strategy": "blocker", "source": {"kind": "task", "id": target["id"], "revision": target["revision"]}}
    mapping = {"dependency": ("dependency_owner", "dependency_review"),
               "permission": ("authorized_administrator", "permission_review"),
               "technical": ("specialist", "operator_attention"),
               "clarification": ("nexus", "operator_attention")}
    first_id = None
    for label, (owner, action) in mapping.items():
        engine.provider = lambda *args, label=label: {"choice": label, "confidence": .9}
        result = w.call("POST", url, body)
        assert result["status"] == "recommended" and result["recommendation"] == label
        assert result["escalation"] == {
            "label": label, "owner": owner, "request_action": action,
            "note": "Advisory draft only: an operator must choose an owner and submit a request."}
        first_id = first_id or result["id"]
    engine.provider = lambda *args: {"choice": "abstain"}
    abstained = w.call("POST", url, body)
    assert abstained["status"] == "abstained" and "escalation" not in abstained
    engine.provider = lambda *args: {"choice": "routine", "confidence": .9}
    complexity = w.call("POST", url, {"strategy": "complexity", "source": body["source"]})
    assert complexity["status"] == "recommended"
    assert "escalation" not in complexity and "handoff" not in complexity
    store = w.app.state.store
    row = store.raw(target["id"], "task")
    changed = json.loads(row["body"])
    changed["description"] = "Updated downstream"
    with store.transaction():
        store.save("task", w.project, row["owner"], changed, expected=row["revision"])
    fetched = w.call("GET", f"projects/{w.project}/decisions/{first_id}")
    assert fetched["status"] == "recommended" and "escalation" not in fetched


def test_projection_handoff_owner_kinds_and_visibility(pilot):
    w, engine = pilot
    enable(w, ["handoff", "priority"], "advisory")
    agent = w.agent("Owner")
    task = w.call("POST", "tasks", {"project_id": w.project, "title": "Handoff task"})
    store = w.app.state.store
    row = store.raw(task["id"], "task")
    body = json.loads(row["body"])
    body["execution"] = {"id": uid("execution"), "run_id": uid("run"), "agent_id": agent["id"],
                         "progress": 42, "checkpoint": {"id": uid("checkpoint")}}
    with store.transaction():
        saved = store.save("task", w.project, row["owner"], body, expected=row["revision"])
    url = f"projects/{w.project}/decisions:evaluate"
    source = {"kind": "task", "id": task["id"], "revision": saved["revision"]}
    mapping = {"continue": "current_owner", "defer": "current_owner", "delegate": "eligible_specialist",
               "nexus": "nexus", "human": "human_review"}
    for action, owner_kind in mapping.items():
        engine.provider = lambda *args, action=action: {"choice": action, "confidence": .9}
        result = w.call("POST", url, {"strategy": "handoff", "source": source})
        assert result["status"] == "recommended" and result["recommendation"] == action
        assert result["handoff"] == {
            "action": action, "owner_kind": owner_kind, "current_owner_agent_id": agent["id"],
            "progress_known": True, "checkpoint_available": True,
            "note": ("Advisory only. Ownership changes require the canonical task handoff command "
                     "and current lease/epoch/revision.")}
    engine.provider = lambda *args: {"choice": "normal", "confidence": .9}
    priority = w.call("POST", url, {"strategy": "priority", "source": source})
    assert priority["status"] == "recommended"
    assert "handoff" not in priority and "escalation" not in priority

    second = w.call("POST", "tasks", {"project_id": w.project, "title": "Handoff unknown"})
    row2 = store.raw(second["id"], "task")
    body2 = json.loads(row2["body"])
    body2["execution"] = {"id": uid("execution"), "agent_id": "agent_missing", "progress": "half"}
    with store.transaction():
        saved2 = store.save("task", w.project, row2["owner"], body2, expected=row2["revision"])
    engine.provider = lambda *args: {"choice": "delegate", "confidence": .9}
    unknown = w.call("POST", url, {"strategy": "handoff", "source": {
        "kind": "task", "id": second["id"], "revision": saved2["revision"]}})
    hint = unknown["handoff"]
    assert hint["owner_kind"] == "eligible_specialist"
    assert hint["current_owner_agent_id"] is None
    assert hint["progress_known"] is False and hint["checkpoint_available"] is False
    row2 = store.raw(second["id"], "task")
    changed = json.loads(row2["body"])
    changed["title"] = "Handoff unknown updated"
    with store.transaction():
        store.save("task", w.project, row2["owner"], changed, expected=row2["revision"])
    fetched = w.call("GET", f"projects/{w.project}/decisions/{unknown['id']}")
    assert fetched["status"] == "recommended" and "handoff" not in fetched


def test_triage_review_is_advisory_and_does_not_persist(pilot):
    w, engine = pilot
    enable(w, ["review"], "advisory")
    decisions = w.app.state.service.decisions
    owner = admin_principal(w)
    verification = {
        "id": "verification_x", "task_id": "task_x", "title": "Verification for " + "T" * 600,
        "status": "pending", "reported": {"summary": "All tests pass " * 300},
        "content": {"media_type": "text/plain", "text": "fallback content"},
        "test_evidence": [{"name": f"test_{i}", "outcome": "pass", "detail": "secret detail"}
                          for i in range(20)],
        "evidence_refs": [{"kind": "artifact", "id": "a1", "revision": 1},
                          {"kind": "board_post", "id": "p1", "revision": 1}],
        "reviewer_agent_id": "reviewer_secret", "review": {"reason": "hidden reviewer secret"},
    }
    snapshot = json.dumps(verification, sort_keys=True)
    captured = []

    def provider(profile, state, question, choices, timeout):
        captured.append(json.loads(state))
        return {"choice": "specialist", "confidence": .8}

    engine.provider = provider
    result = decisions.triage_review(owner, w.project, verification)
    assert result["profile"] == "laya-local" and result["mode"] == "advisory"
    assert result["status"] == "recommended" and result["recommendation"] == "specialist"
    assert "choice" not in result and result["confidence"] == .8
    document = captured[0][0]
    assert len(document["title"]) == 500 and len(document["summary"]) <= 1500
    assert len(document["test_evidence"]) == 16
    assert document["test_evidence"][0] == {"name": "test_0", "outcome": "pass"}
    assert document["evidence_kinds"] == ["artifact", "board_post"]
    assert document["task_id"] == "task_x"
    serialized = json.dumps(document)
    assert "secret detail" not in serialized and "reviewer_secret" not in serialized
    assert json.dumps(verification, sort_keys=True) == snapshot
    assert w.call("GET", f"projects/{w.project}/decisions") == []
    engine.provider = lambda *args: {"choice": "abstain"}
    abstained = decisions.triage_review(owner, w.project, verification)
    assert abstained["status"] == "abstained" and abstained["recommendation"] is None
    with pytest.raises(Problem) as failure:
        decisions.triage_review({"role": "agent", "project": w.project, "id": "principal_x"},
                                w.project, verification)
    assert failure.value.status == 403


def context_candidates():
    return [
        {"id": "c1", "kind": "board_post", "revision": 1, "category": "board_post",
         "body": {"title": "Irrelevant post", "text": "delta"}},
        {"id": "c2", "kind": "artifact", "revision": 1, "category": "artifact",
         "body": {"title": "Fallback artifact", "summary": "gamma"}},
        {"id": "c3", "kind": "task", "revision": 1, "category": "task",
         "body": {"title": "Relevant task", "description": "alpha"}},
        {"id": "c4", "kind": "memory", "revision": 1, "category": "memory",
         "body": {"title": "Uncertain memory", "content": {"media_type": "text/plain", "text": "beta"},
                  "scope_kind": "project", "scope_owner_id": "p" * 100,
                  "created_at": "2020-01-01T00:00:00Z", "updated_at": "2021-01-01T00:00:00Z",
                  "validity": {"valid_from": "2020-01-01T00:00:00Z", "valid_until": "2999-01-01T00:00:00Z"}}},
        {"id": "c5", "kind": "task", "revision": 2, "category": "task",
         "body": {"title": "Relevant second", "description": "epsilon"}},
    ]


def rerank_provider(captured, labels):
    def provider(profile, state, question, choices, timeout):
        captured.append(json.loads(state))
        doc = json.loads(state)[1]
        return {"choice": labels.get(doc.get("title"), "relevant")}
    return provider


def test_context_rerank_orders_reasons_bounds_and_no_recommendations(pilot, monkeypatch):
    w, engine = pilot
    decisions = w.app.state.service.decisions
    task = {"title": "Requester task", "description": "Needs context", "status": "queued"}
    candidates = context_candidates()
    assert decisions.context_rerank(w.project, task, candidates, time.monotonic() + 5) is None
    enable(w, ["context"], "advisory")
    labels = {"Relevant task": "relevant", "Uncertain memory": "uncertain",
              "Fallback artifact": "bogus", "Irrelevant post": "irrelevant",
              "Relevant second": "relevant"}
    captured = []
    engine.provider = rerank_provider(captured, labels)
    deadline = time.monotonic() + 5
    result = decisions.context_rerank(w.project, task, candidates, deadline)
    assert result["applied"] is True
    assert result["mode"] == "advisory" and result["profile"] == "laya-local" and result["skipped"] is None
    assert result["evaluated"] == 5
    assert result["reasons"] == {"c1": "model_irrelevant", "c2": "model_fallback",
                                "c3": "model_relevant", "c4": "model_uncertain",
                                "c5": "model_relevant"}
    assert result["order"] == ["c3", "c5", "c2", "c4", "c1"]
    memory_doc = captured[3][1]
    assert memory_doc["title"] == "Uncertain memory"
    assert memory_doc["text"] == "beta"
    assert len(memory_doc["scope_owner_id"]) == 64
    assert memory_doc["valid_from"] == "2020-01-01T00:00:00Z"
    assert all(len(memory_doc[key]) <= 64 for key in
               ("scope_kind", "scope_owner_id", "created_at", "updated_at", "valid_from", "valid_until"))
    assert w.call("GET", f"projects/{w.project}/decisions") == []

    engine.provider = lambda *args: {"choice": "abstain"}
    none = decisions.context_rerank(w.project, task, candidates, time.monotonic() + 5)
    assert none["applied"] is False and none["skipped"] == "no_recommendations"
    assert none["order"] == ["c1", "c2", "c3", "c4", "c5"]
    assert set(none["reasons"].values()) == {"model_fallback"}
    assert none["evaluated"] == 5

    many = [{"id": f"m{i}", "kind": "task", "revision": 1, "category": "task",
             "body": {"title": "Relevant task"}} for i in range(10)]
    engine.provider = lambda *args: {"choice": "relevant"}
    monkeypatch.setattr(decision_api, "time", SimpleNamespace(monotonic=lambda: 0.0))
    capped = decisions.context_rerank(w.project, task, many, 100.0)
    assert capped["evaluated"] == 8
    assert capped["reasons"]["m8"] == "baseline_deadline"
    assert capped["reasons"]["m9"] == "baseline_deadline"
    assert capped["order"] == [f"m{i}" for i in range(10)]

    ticks = iter([0.0, 5.0, 9.96, 20.0])
    monkeypatch.setattr(decision_api, "time", SimpleNamespace(monotonic=lambda: next(ticks)))
    engine.provider = rerank_provider([], labels)
    partial = decisions.context_rerank(w.project, task, candidates, 10.0)
    assert partial["evaluated"] == 2
    assert partial["applied"] is True
    assert partial["reasons"]["c1"] == "model_irrelevant"
    assert partial["reasons"]["c2"] == "model_fallback"
    assert partial["reasons"]["c3"] == "baseline_deadline"
    assert partial["order"] == ["c2", "c3", "c4", "c5", "c1"]


def test_context_rerank_policy_settings_skips(pilot):
    w, engine = pilot
    decisions = w.app.state.service.decisions
    task = {"title": "Requester task", "statement": "Needs context"}
    candidates = context_candidates()
    future = time.monotonic() + 5
    assert decisions.context_rerank(w.project, task, candidates, future) is None
    enable(w, ["context"], "advisory")
    engine.provider = lambda *args: {"choice": "relevant"}
    assert decisions.context_rerank(w.project, task, [], future) is None
    assert decisions.context_rerank(w.project, None, candidates, future) == {
        "applied": False, "skipped": "no_requester_task"}
    assert decisions.context_rerank(w.project, {"description": ""}, candidates, future) == {
        "applied": False, "skipped": "no_requester_task"}

    mutate_settings(w, lambda body: body.update(mode="shadow"))
    assert decisions.context_rerank(w.project, task, candidates, future) == {
        "applied": False, "mode": "shadow", "skipped": "shadow_only"}

    mutate_settings(w, lambda body: body.update(mode="off"))
    assert decisions.context_rerank(w.project, task, candidates, future) is None

    mutate_settings(w, lambda body: body.update(mode="advisory", policy_digest="stale"))
    assert decisions.context_rerank(w.project, task, candidates, future) == {
        "applied": False, "skipped": "policy_changed"}

    mutate_settings(w, lambda body: body.update(
        policy_digest=digest(engine.policy.model_dump()), strategies={"context": "missing"}))
    assert decisions.context_rerank(w.project, task, candidates, future) == {
        "applied": False, "skipped": "profile_unavailable"}

    mutate_settings(w, lambda body: body.update(strategies={"priority": ""}))
    assert decisions.context_rerank(w.project, task, candidates, future) is None

    engine.policy.strategies.pop("context")
    mutate_settings(w, lambda body: body.update(
        strategies={"context": ""}, policy_digest=digest(engine.policy.model_dump())))
    assert decisions.context_rerank(w.project, task, candidates, future) is None


def test_context_rerank_requires_admin_owner(pilot):
    w, engine = pilot
    decisions = w.app.state.service.decisions
    enable(w, ["context"], "advisory")
    engine.provider = lambda *args: {"choice": "relevant"}
    observer = w.credential(role="observer")
    assert observer
    store = w.app.state.store
    owner_id = store.db.execute(
        "SELECT id FROM principals WHERE role='observer' ORDER BY rowid DESC LIMIT 1").fetchone()["id"]
    current = w.call("GET", f"projects/{w.project}/decision-settings")
    with store.transaction():
        store.db.execute("UPDATE resources SET owner=? WHERE id=?", (owner_id, current["id"]))
    assert decisions.context_rerank(
        w.project, {"title": "Requester"}, context_candidates(), time.monotonic() + 5) is None


def test_recipient_intent_classification_and_no_persistence(pilot):
    w, engine = pilot
    agent = w.agent()
    enable(w, ["chat"])
    base = f"projects/{w.project}/decisions"

    def provider(profile, state, question, choices, timeout):
        if question == "Choose the best recipient":
            return {"choice": "recipient0", "confidence": .9}
        return {"choice": "question", "confidence": .8}

    engine.provider = provider
    message = {"text": "synthetic-intent-draft can you review this?"}
    result = w.call("POST", base + ":recipient", message)
    assert result["agent_id"] == agent["id"]
    assert result["intent"] == "question"
    assert result["intent_status"] == {"status": "recommended", "reason": None}
    assert not w.call("GET", base)
    assert not w.app.state.store.db.execute(
        "SELECT 1 FROM resources WHERE body LIKE '%synthetic-intent-draft%'").fetchone()


def test_recipient_fallback_still_returns_recipient_without_intent(pilot):
    w, engine = pilot
    agent = w.agent()
    enable(w, ["chat"])
    engine.provider = lambda *args: {"choice": "recipient0"}
    base = f"projects/{w.project}/decisions"
    message = {"text": "synthetic-fallback-draft"}
    result = w.call("POST", base + ":recipient", message)
    assert result["agent_id"] == agent["id"]
    assert result["intent"] is None
    assert result["intent_status"] == {"status": "fallback", "reason": "invalid_or_unavailable"}
    assert not w.call("GET", base)
    assert not w.app.state.store.db.execute(
        "SELECT 1 FROM resources WHERE body LIKE '%synthetic-fallback-draft%'").fetchone()


def test_pair_replay_ignores_limit_and_rebuilds_after_pruning(pilot):
    w, engine = pilot
    enable(w, ["duplicate"], "advisory")
    source = w.call("POST", "tasks", {"project_id": w.project, "title": "Pair replay source"})
    other = w.call("POST", "tasks", {"project_id": w.project, "title": "Pair replay source v2"})
    calls = []

    def provider(profile, state, question, choices, timeout):
        calls.append(1)
        return {"choice": "duplicate", "confidence": .9}

    engine.provider = provider
    url = f"projects/{w.project}/decisions:duplicates"
    body = {"source": {"kind": "task", "id": source["id"], "revision": source["revision"]}}
    first = w.call("POST", url, {**body, "limit": 4})
    second = w.call("POST", url, {**body, "limit": 2})
    assert len(calls) == 1
    assert first["candidates"] == second["candidates"]
    assert len(w.call("GET", f"projects/{w.project}/decisions")) == 1
    decision_id = first["candidates"][0]["decision"]["id"]
    assert other["id"]
    store = w.app.state.store
    row = store.raw(decision_id, "decision_evaluation")
    with store.transaction():
        store.delete(decision_id, admin_principal(w), row["revision"])
    third = w.call("POST", url, {**body, "limit": 2})
    assert len(calls) == 2
    new_id = third["candidates"][0]["decision"]["id"]
    assert new_id and new_id != decision_id


def test_priority_preview_re_evaluates_after_retention_pruning(pilot):
    w, engine = pilot
    enable(w, ["priority"], "advisory")
    task = w.call("POST", "tasks", {"project_id": w.project, "title": "Pruned priority task"})
    calls = []

    def provider(profile, state, question, choices, timeout):
        calls.append(1)
        return {"choice": "urgent", "confidence": .9}

    engine.provider = provider
    url = f"projects/{w.project}/decisions:priority"
    first = w.call("POST", url, {"limit": 6})
    decision_id = first["evaluations"][task["id"]]["decision_id"]
    assert decision_id and first["evaluations"][task["id"]]["status"] == "recommended"
    assert len(calls) == 1
    store = w.app.state.store
    row = store.raw(decision_id, "decision_evaluation")
    with store.transaction():
        store.delete(decision_id, admin_principal(w), row["revision"])
    second = w.call("POST", url, {"limit": 6})
    evaluation = second["evaluations"][task["id"]]
    assert len(calls) == 2
    assert evaluation["status"] == "recommended"
    assert evaluation["decision_id"] and evaluation["decision_id"] != decision_id


def test_context_rerank_discards_result_when_settings_change_mid_inference(pilot):
    w, engine = pilot
    decisions = w.app.state.service.decisions
    enable(w, ["context"], "advisory")
    task = {"title": "Requester task", "statement": "Needs context"}
    candidates = context_candidates()
    store = w.app.state.store
    changed = []

    def provider(profile, state, question, choices, timeout):
        if not changed:
            changed.append(1)
            row = store.db.execute(
                "SELECT * FROM resources WHERE kind='decision_settings' AND project=? "
                "AND deleted=0 ORDER BY seq DESC LIMIT 1", (w.project,)).fetchone()
            body = json.loads(row["body"])
            body["mode"] = "shadow"
            with store.transaction():
                store.save("decision_settings", w.project, row["owner"], body,
                           expected=row["revision"], index=False)
        return {"choice": "relevant"}

    engine.provider = provider
    result = decisions.context_rerank(w.project, task, candidates, time.monotonic() + 5)
    assert result["applied"] is False
    assert result["skipped"] == "settings_changed"
    assert result["order"] == [entry["id"] for entry in candidates]


def test_context_rerank_clamps_provider_wait_to_assembly_deadline(pilot):
    w, engine = pilot
    decisions = w.app.state.service.decisions
    enable(w, ["context"], "advisory")
    task = {"title": "Requester task", "statement": "Needs context"}

    def slow_provider(profile, state, question, choices, timeout):
        time.sleep(0.5)
        return {"choice": "relevant"}

    engine.provider = slow_provider
    started = time.monotonic()
    result = decisions.context_rerank(
        w.project, task, context_candidates()[:1], started + 0.12)
    elapsed = time.monotonic() - started
    assert elapsed < 0.4
    assert result["evaluated"] == 1
    assert result["applied"] is False
    assert result["skipped"] == "no_recommendations"
    assert result["reasons"] == {"c1": "model_fallback"}
    assert result["order"] == ["c1"]
