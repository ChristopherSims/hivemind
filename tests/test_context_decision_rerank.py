"""Tests for the optional decision rerank hook in context assembly.

The decisions service is faked on the real service object so assembly behavior is
isolated from model calls. Required categories and the requester task keep their
baseline positions; only non-required candidates are model-ordered.
"""

import json
import time

from hivemind import context_assembly as ca
from hivemind.storage import canonical
from test_context_assembly import (char_counter, item_ids, memory_body, principal_for,
                                   put, request_for)


class FakePolicy:
    enabled = True


class FakeDecisions:
    """Minimal stand-in for service.decisions: captures calls and returns a fixture."""

    def __init__(self, result=None, error=None):
        self.policy = FakePolicy()
        self.result = result
        self.error = error
        self.calls = []

    def context_rerank(self, project, requester_task, candidates, deadline):
        self.calls.append({"project": project, "requester_task": requester_task,
                           "candidates": candidates, "deadline": deadline})
        if self.error is not None:
            raise self.error
        return self.result


def build_scenario(world, *, memories=3, posts=2):
    store = world.app.state.store
    principal = principal_for(world)
    agent = world.agent("Rerank worker")
    run = world.run(agent)
    scope = world.scope()
    world.claim(agent, run, scope)
    task = world.call("POST", "tasks", {"project_id": world.project, "title": "Rerank task"})
    requester_run = world.call("POST", "runs", {
        "project_id": world.project, "agent_id": agent["id"], "task_id": task["id"]})
    memory_ids = []
    for index in range(memories):
        body = put(store, "memory", world.project, principal["id"], memory_body(
            world.project, run, title=f"Memory {index}", text=f"memory text {index}"))
        memory_ids.append(body["id"])
    post_ids = [world.post(f"Board finding {index}")["id"] for index in range(posts)]
    request = request_for(world, agent["id"], budget=32000,
                          include=["ledger", "work_claims", "tasks", "board", "memory"],
                          requester_run_id=requester_run["id"])
    return {"store": store, "principal": principal, "agent": agent, "run": run,
            "requester_run": requester_run, "task": task, "memory_ids": memory_ids,
            "post_ids": post_ids, "request": request}


def test_optional_candidates_reordered_required_positions_preserved(world):
    scenario = build_scenario(world)
    service = world.app.state.service
    baseline = ca.assemble(service, scenario["principal"], scenario["request"],
                           counter=char_counter)
    assert "decision" not in baseline["selection"]
    baseline_ids = item_ids(baseline)
    required_slots = [index for index, item in enumerate(baseline["items"])
                      if item["category"] in ca.REQUIRED_CATEGORIES
                      or item["resource_id"] == scenario["task"]["id"]]
    optional_slots = [index for index in range(len(baseline_ids))
                      if index not in required_slots]
    optional_ids = [baseline_ids[index] for index in optional_slots]
    assert required_slots and len(optional_ids) >= 3
    assert scenario["memory_ids"][0] in optional_ids

    fake = FakeDecisions(result={
        "applied": True, "mode": "advisory", "profile": "laya-local", "skipped": None,
        "evaluated": len(optional_ids),
        "reasons": {rid: "model_relevant" for rid in optional_ids},
        "order": list(reversed(optional_ids)),
    })
    service.decisions = fake
    packet = ca.assemble(service, scenario["principal"], scenario["request"],
                         counter=char_counter)

    assert len(fake.calls) == 1
    call = fake.calls[0]
    assert call["project"] == world.project
    assert call["requester_task"]["id"] == scenario["task"]["id"]
    assert [entry["id"] for entry in call["candidates"]] == optional_ids
    for entry in call["candidates"]:
        assert set(entry) == {"id", "kind", "revision", "category", "body"}
        assert entry["body"]["id"] == entry["id"]
    assert isinstance(call["deadline"], float)
    assert call["deadline"] > time.monotonic()

    expected_ids = list(baseline_ids)
    for slot, resource_id in zip(optional_slots, reversed(optional_ids), strict=True):
        expected_ids[slot] = resource_id
    assert item_ids(packet) == expected_ids
    for slot in required_slots:
        assert item_ids(packet)[slot] == baseline_ids[slot]

    meta = packet["selection"]["decision"]
    assert meta == {"strategy": "context", "applied": True, "mode": "advisory",
                    "profile": "laya-local", "skipped": None,
                    "evaluated": len(optional_ids),
                    "reasons": {rid: "model_relevant" for rid in optional_ids}}
    by_id = {item["resource_id"]: item for item in packet["items"]}
    for resource_id in optional_ids:
        assert by_id[resource_id]["decision_reason"] == "model_relevant"
    for slot in required_slots:
        assert "decision_reason" not in by_id[baseline_ids[slot]]
    assert packet["token_count"] == char_counter(canonical(ca.default_envelope(packet)))
    assert packet["token_count"] <= scenario["request"].token_budget
    for item in packet["items"]:
        assert item["token_count"] == char_counter(ca.canonical(item))


def test_order_mismatch_preserves_baseline_and_records_skipped(world):
    scenario = build_scenario(world, memories=2, posts=1)
    service = world.app.state.service
    baseline = ca.assemble(service, scenario["principal"], scenario["request"],
                           counter=char_counter)
    baseline_ids = item_ids(baseline)
    fake = FakeDecisions()
    service.decisions = fake
    probe = ca.assemble(service, scenario["principal"], scenario["request"],
                        counter=char_counter)
    assert item_ids(probe) == baseline_ids
    payload_ids = [entry["id"] for entry in fake.calls[0]["candidates"]]
    assert payload_ids
    fake.calls.clear()

    fake.result = {"applied": True, "mode": "advisory", "profile": "laya-local",
                   "skipped": None, "evaluated": len(payload_ids), "reasons": {},
                   "order": payload_ids[1:] + ["missing_candidate"]}
    packet = ca.assemble(service, scenario["principal"], scenario["request"],
                         counter=char_counter)
    assert len(fake.calls) == 1
    assert item_ids(packet) == baseline_ids
    meta = packet["selection"]["decision"]
    assert meta["applied"] is False
    assert meta["skipped"] == "order_mismatch"
    assert "Context decision rerank skipped: order_mismatch" in packet["warnings"]


def test_context_rerank_failure_degrades_to_baseline_without_leaking(world):
    scenario = build_scenario(world, memories=2, posts=1)
    service = world.app.state.service
    baseline = ca.assemble(service, scenario["principal"], scenario["request"],
                           counter=char_counter)
    secret = "token=super-secret-model-endpoint"
    fake = FakeDecisions(error=RuntimeError(secret))
    service.decisions = fake
    packet = ca.assemble(service, scenario["principal"], scenario["request"],
                         counter=char_counter)
    assert len(fake.calls) == 1
    assert item_ids(packet) == item_ids(baseline)
    assert "decision" not in packet["selection"]
    assert "Decision context rerank unavailable" in packet["warnings"]
    assert secret not in json.dumps(packet)
    assert packet["token_count"] <= scenario["request"].token_budget


def test_none_result_adds_no_decision_metadata(world):
    scenario = build_scenario(world, memories=2, posts=1)
    service = world.app.state.service
    baseline = ca.assemble(service, scenario["principal"], scenario["request"],
                           counter=char_counter)
    fake = FakeDecisions(result=None)
    service.decisions = fake
    packet = ca.assemble(service, scenario["principal"], scenario["request"],
                         counter=char_counter)
    assert len(fake.calls) == 1
    assert item_ids(packet) == item_ids(baseline)
    assert "decision" not in packet["selection"]
    assert not any("rerank" in warning for warning in packet["warnings"])
    assert all("decision_reason" not in item for item in packet["items"])


def test_skipped_result_records_metadata_and_safe_warning(world):
    scenario = build_scenario(world, memories=2, posts=1)
    service = world.app.state.service
    baseline = ca.assemble(service, scenario["principal"], scenario["request"],
                           counter=char_counter)
    fake = FakeDecisions(result={
        "applied": False, "mode": "advisory", "profile": "laya-local",
        "skipped": "baseline_deadline", "evaluated": 0, "reasons": {}, "order": []})
    service.decisions = fake
    packet = ca.assemble(service, scenario["principal"], scenario["request"],
                         counter=char_counter)
    assert item_ids(packet) == item_ids(baseline)
    meta = packet["selection"]["decision"]
    assert meta == {"strategy": "context", "applied": False, "mode": "advisory",
                    "profile": "laya-local", "skipped": "baseline_deadline",
                    "evaluated": 0, "reasons": {}}
    assert "Context decision rerank skipped: baseline_deadline" in packet["warnings"]


def test_unsafe_codes_and_reasons_are_not_surfaced(world):
    scenario = build_scenario(world, memories=2, posts=1)
    service = world.app.state.service
    fake = FakeDecisions(result={
        "applied": False, "mode": "advisory", "profile": "laya-local",
        "skipped": "model said http://secret.invalid", "evaluated": "not-a-number",
        "reasons": {"bad": "not safe secret text", scenario["memory_ids"][0]: 7},
        "order": []})
    service.decisions = fake
    packet = ca.assemble(service, scenario["principal"], scenario["request"],
                         counter=char_counter)
    meta = packet["selection"]["decision"]
    assert meta["skipped"] is None
    assert meta["evaluated"] == 0
    assert meta["reasons"] == {}
    assert not any("secret" in warning for warning in packet["warnings"])
    assert "secret.invalid" not in json.dumps(packet)


def test_missing_requester_task_or_optional_candidates_skips_hook(world):
    scenario = build_scenario(world, memories=1, posts=0)
    service = world.app.state.service
    fake = FakeDecisions(result={"applied": True, "order": []})
    service.decisions = fake
    no_task = request_for(world, scenario["agent"]["id"], budget=32000,
                          include=["ledger", "work_claims", "tasks", "memory"],
                          requester_run_id=None)
    packet = ca.assemble(service, scenario["principal"], no_task, counter=char_counter)
    assert not fake.calls
    assert "decision" not in packet["selection"]

    required_only = request_for(world, scenario["agent"]["id"], budget=32000,
                                include=["ledger", "work_claims", "tasks"],
                                requester_run_id=scenario["requester_run"]["id"])
    packet = ca.assemble(service, scenario["principal"], required_only,
                         counter=char_counter)
    assert not fake.calls
    assert "decision" not in packet["selection"]


def test_hidden_private_candidate_never_reaches_context_rerank(world):
    store = world.app.state.store
    owner_agent = world.agent("Visible owner")
    other_agent = world.agent("Hidden owner")
    run = world.run(owner_agent)
    token = world.credential(owner_agent)
    principal = principal_for(world, token)
    assert principal["role"] == "agent" and principal["agent"] == owner_agent["id"]
    task = world.call("POST", "tasks", {"project_id": world.project, "title": "Visible task"})
    requester_run = world.call("POST", "runs", {
        "project_id": world.project, "agent_id": owner_agent["id"], "task_id": task["id"]},
        token=token)
    visible = put(store, "memory", world.project, principal["id"], memory_body(
        world.project, run, title="Visible memory", text="visible candidate"))
    hidden = put(store, "memory", world.project, principal["id"], memory_body(
        world.project, run, title="Hidden memory", text="hidden candidate"),
        private=other_agent["id"])
    request = request_for(world, owner_agent["id"], budget=32000,
                          include=["ledger", "tasks", "memory"],
                          requester_run_id=requester_run["id"])
    fake = FakeDecisions()
    world.app.state.service.decisions = fake
    packet = ca.assemble(world.app.state.service, principal, request, counter=char_counter)
    assert len(fake.calls) == 1
    payload_ids = [entry["id"] for entry in fake.calls[0]["candidates"]]
    assert payload_ids == [visible["id"]]
    assert hidden["id"] not in payload_ids
    assert hidden["id"] not in item_ids(packet)
    assert visible["id"] in item_ids(packet)
