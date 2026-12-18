import json
from concurrent.futures import ThreadPoolExecutor

import pytest
from pydantic import ValidationError

from hivemind.models import RuntimeBinding
from hivemind.runtime_bindings import (
    INTERACTIVE,
    MANAGED,
    binding_runtime_ids,
    release_binding,
    validate_runtime_binding,
)
from hivemind.storage import now, uid


def test_interactive_bindings_accept_harness_ids():
    for runtime in ("hermes", "codex", "droid"):
        binding = validate_runtime_binding({"runtime": runtime, "mode": "interactive"})
        assert isinstance(binding, RuntimeBinding)
        assert binding.runtime == runtime
        assert binding.mode == "interactive"
        assert binding.role == "writer"
        assert binding.adapter_version is None
        assert binding.model is None
        assert binding.capabilities == []


def test_interactive_binding_canonicalizes_alias():
    binding = validate_runtime_binding({"runtime": "oh-my-pi", "mode": "interactive"})
    assert binding.runtime == "oh_my_pi"


def test_managed_bindings_accept_runtime_factory_ids():
    for runtime in ("factory", "oh_my_pi"):
        binding = validate_runtime_binding({"runtime": runtime, "mode": "managed"})
        assert binding.runtime == runtime
        assert binding.mode == "managed"


def test_factory_rejected_for_interactive_mode():
    with pytest.raises(ValueError):
        validate_runtime_binding({"runtime": "factory", "mode": "interactive"})


def test_hermes_rejected_for_managed_mode():
    with pytest.raises(ValueError):
        validate_runtime_binding({"runtime": "hermes", "mode": "managed"})


def test_unknown_names_and_modes_rejected():
    with pytest.raises(ValueError):
        validate_runtime_binding({"runtime": "nope", "mode": "interactive"})
    with pytest.raises(ValueError):
        validate_runtime_binding({"runtime": "nope", "mode": "managed"})
    with pytest.raises(ValidationError):
        validate_runtime_binding({"runtime": "hermes", "mode": "unknown"})


def test_validate_runtime_binding_accepts_model_and_rejects_other_types():
    binding = RuntimeBinding(runtime="hermes", mode="interactive")
    assert validate_runtime_binding(binding) == binding
    with pytest.raises(ValueError):
        validate_runtime_binding(["hermes", "interactive"])


def test_duplicate_capabilities_rejected():
    with pytest.raises(ValidationError):
        RuntimeBinding(
            runtime="hermes",
            mode="interactive",
            capabilities=["read", "read"],
        )


def test_capabilities_must_be_strings_and_bounded():
    with pytest.raises(ValidationError):
        RuntimeBinding(runtime="hermes", mode="interactive", capabilities=[True])
    with pytest.raises(ValidationError):
        RuntimeBinding(runtime="hermes", mode="interactive", capabilities=[1])
    with pytest.raises(ValidationError):
        RuntimeBinding(runtime="hermes", mode="interactive", capabilities=[""])
    with pytest.raises(ValidationError):
        RuntimeBinding(
            runtime="hermes",
            mode="interactive",
            capabilities=["x"] * 33,
        )


def test_release_binding_marks_active_binding_released_without_touching_other_fields():
    binding = {
        "runtime": "hermes", "mode": "interactive", "role": "writer",
        "binding_id": "binding_1", "started_at": "2026-01-01T00:00:00Z",
        "state": "active", "released_at": None, "superseded_by_run_id": None,
        "adapter_version": "1.2.3", "model": "model-a", "capabilities": [],
    }
    run = {"id": "run_1", "status": "completed", "agent_id": "agent_1",
           "runtime_binding": dict(binding)}
    assert release_binding(run) is run
    released = run["runtime_binding"]
    assert released["state"] == "released"
    assert isinstance(released["released_at"], str) and released["released_at"]
    for key, value in binding.items():
        if key in ("state", "released_at"):
            continue
        assert released[key] == value
    assert (run["id"], run["status"], run["agent_id"]) == ("run_1", "completed", "agent_1")


def test_release_binding_noop_for_missing_or_already_released():
    plain = {"id": "run_1", "status": "completed"}
    assert release_binding(plain) is plain
    assert "runtime_binding" not in plain
    assert release_binding(None) is None
    released = {"id": "run_2", "runtime_binding": {
        "runtime": "hermes", "mode": "interactive", "role": "writer",
        "state": "released", "released_at": "2026-01-02T00:00:00Z"}}
    assert release_binding(released) is released
    assert released["runtime_binding"]["released_at"] == "2026-01-02T00:00:00Z"
    superseded = {"id": "run_3", "runtime_binding": {
        "runtime": "hermes", "mode": "interactive", "role": "writer",
        "state": "superseded", "released_at": None}}
    assert release_binding(superseded) is superseded
    assert superseded["runtime_binding"]["state"] == "superseded"
    assert superseded["runtime_binding"]["released_at"] is None


def test_binding_runtime_ids_returns_sorted_unique_union():
    ids = binding_runtime_ids()
    assert ids == sorted(set(ids))
    assert len(ids) == len(set(ids))
    assert set(ids) == set(INTERACTIVE) | set(MANAGED)
    assert {"hermes", "codex", "droid", "factory", "oh_my_pi"} <= set(ids)


def test_runtime_binding_bounds_and_unknown_fields():
    for runtime in ("", "x" * 129):
        with pytest.raises(ValidationError):
            RuntimeBinding(runtime=runtime, mode="interactive")
    for field in ("adapter_version", "model"):
        for value in ("", "x" * 129):
            with pytest.raises(ValidationError):
                RuntimeBinding(runtime="hermes", mode="interactive", **{field: value})
    with pytest.raises(ValidationError):
        RuntimeBinding(runtime="hermes", mode="interactive", capabilities=["x" * 129])
    with pytest.raises(ValidationError):
        RuntimeBinding(runtime="hermes", mode="interactive", role="supervisor")
    with pytest.raises(ValidationError):
        RuntimeBinding(runtime="hermes", mode="interactive", unknown="value")


def _run_ids(world):
    ledger = world.call("GET", f"ledger?project_id={world.project}")
    return [run["id"] for run in ledger["runs"]]


def _create_run(world, agent, status=200, **extra):
    return world.call("POST", "runs", {
        "project_id": world.project, "agent_id": agent["id"], **extra,
    }, status=status)


def test_run_create_persists_interactive_binding(world):
    agent = world.agent("Emily")
    run = _create_run(world, agent, runtime_binding={
        "runtime": "hermes", "mode": "interactive", "role": "writer",
    })
    binding = run["runtime_binding"]
    assert binding["runtime"] == "hermes"
    assert binding["mode"] == "interactive"
    assert binding["role"] == "writer"
    assert binding["binding_id"].startswith("binding_")
    assert binding["started_at"]
    assert binding["state"] == "active"
    assert binding["released_at"] is None
    assert binding["superseded_by_run_id"] is None
    fetched = world.call("GET", f"runs/{run['id']}")
    assert fetched["runtime_binding"] == binding


def test_run_create_canonicalizes_interactive_binding_alias(world):
    agent = world.agent("Emily")
    run = _create_run(world, agent, runtime_binding={
        "runtime": "oh-my-pi", "mode": "interactive",
    })
    assert run["runtime_binding"]["runtime"] == "oh_my_pi"


def test_run_create_accepts_managed_bindings(world):
    for runtime in ("factory", "oh_my_pi"):
        agent = world.agent("Worker")
        run = _create_run(world, agent, runtime_binding={
            "runtime": runtime, "mode": "managed",
        })
        binding = run["runtime_binding"]
        assert binding["runtime"] == runtime
        assert binding["mode"] == "managed"
        assert binding["role"] == "writer"
        assert binding["state"] == "active"
        assert binding["binding_id"].startswith("binding_")


def test_run_create_keeps_legacy_runtime_field(world):
    for runtime in ("factory", "oh_my_pi", "a2a", "acp"):
        agent = world.agent("Worker")
        run = _create_run(world, agent, runtime=runtime)
        assert run["runtime"] == runtime
        assert "runtime_binding" not in run


def test_run_create_accepts_matching_runtime_and_binding(world):
    agent = world.agent("Worker")
    run = _create_run(world, agent, runtime="factory", runtime_binding={
        "runtime": "factory", "mode": "managed",
    })
    assert run["runtime"] == "factory"
    assert run["runtime_binding"]["runtime"] == "factory"
    assert run["runtime_binding"]["mode"] == "managed"


def test_run_create_rejects_invalid_binding_pair_without_creating_run(world):
    agent = world.agent("Emily")
    before = _run_ids(world)
    for binding in (
        {"runtime": "hermes", "mode": "managed"},
        {"runtime": "factory", "mode": "interactive"},
        {"runtime": "nope", "mode": "interactive"},
        {"runtime": "nope", "mode": "managed"},
    ):
        response = _create_run(world, agent, status=422, runtime_binding=binding)
        assert response["error"]["code"] == "invalid_runtime_binding"
    bad_mode = _create_run(world, agent, status=422, runtime_binding={
        "runtime": "hermes", "mode": "unknown",
    })
    assert bad_mode["error"]["code"] == "invalid_request"
    assert _run_ids(world) == before


def test_run_create_rejects_conflicting_runtime_and_binding(world):
    agent = world.agent("Worker")
    before = _run_ids(world)
    for runtime, binding in (
        ("factory", {"runtime": "oh_my_pi", "mode": "managed"}),
        ("factory", {"runtime": "factory", "mode": "interactive"}),
        ("a2a", {"runtime": "codex", "mode": "interactive"}),
    ):
        response = _create_run(world, agent, status=422, runtime=runtime, runtime_binding=binding)
        assert response["error"]["code"] == "invalid_runtime_binding"
    assert _run_ids(world) == before


def test_run_create_rejects_client_supplied_server_binding_fields(world):
    agent = world.agent("Emily")
    before = _run_ids(world)
    for field, value in (
        ("binding_id", "binding_forged"),
        ("started_at", "2026-01-01T00:00:00Z"),
        ("state", "released"),
        ("released_at", "2026-01-01T00:00:00Z"),
        ("superseded_by_run_id", "run_forged"),
    ):
        response = world.client.post("/v1/runs", headers={
            "Authorization": "Bearer " + world.owner, "Idempotency-Key": "forged-" + field,
        }, json={
            "project_id": world.project, "agent_id": agent["id"],
            "runtime_binding": {
                "runtime": "hermes", "mode": "interactive", field: value,
            },
        })
        assert response.status_code == 422
    assert _run_ids(world) == before


def test_run_create_without_binding_remains_unbound(world):
    agent = world.agent("Worker")
    run = _create_run(world, agent)
    assert "runtime_binding" not in run
    fetched = world.call("GET", f"runs/{run['id']}")
    assert "runtime_binding" not in fetched


def _binding(role="writer"):
    return {"runtime": "hermes", "mode": "interactive", "role": role}


def _finish_run(world, agent, run, status="completed"):
    token = world.credential(agent)
    response = world.call("POST", "events:batch", {"events": [{
        "event_id": uid("evt"), "type": "hivemind.context.run.ended",
        "agent_id": agent["id"], "run_id": run["id"], "project_id": world.project,
        "occurred_at": now(),
        "source": {"source_id": "source", "kind": "runtime_hook", "sequence": 0,
                   "attribution": "confirmed"},
        "data": {"status": status, "expected_revision": run["control_revision"]},
    }]}, token)
    assert response[0]["accepted"]
    assert world.call("GET", f"runs/{run['id']}")["status"] == status


def test_second_writer_for_same_agent_conflicts_without_creating_run(world):
    agent = world.agent("Emily")
    first = _create_run(world, agent, runtime_binding=_binding("writer"))
    before = _run_ids(world)
    response = _create_run(world, agent, status=409, runtime_binding=_binding("writer"))
    assert response["error"]["code"] == "agent_writer_active"
    assert first["id"] not in str(response)
    assert _run_ids(world) == before
    assert world.call("GET", f"runs/{first['id']}")["runtime_binding"]["state"] == "active"


@pytest.mark.parametrize("role", ["observer", "auxiliary"])
def test_non_writer_roles_allowed_while_writer_active(world, role):
    agent = world.agent("Emily")
    writer = _create_run(world, agent, runtime_binding=_binding("writer"))
    other = _create_run(world, agent, runtime_binding=_binding(role))
    assert other["runtime_binding"]["role"] == role
    assert other["runtime_binding"]["state"] == "active"
    still = _create_run(world, agent, status=409, runtime_binding=_binding("writer"))
    assert still["error"]["code"] == "agent_writer_active"
    assert writer["id"] != other["id"]
    # Another agent may still hold its own active writer.
    other_agent = world.agent("Other")
    assert _create_run(world, other_agent, runtime_binding=_binding("writer"))


@pytest.mark.parametrize("role", ["observer", "auxiliary"])
def test_non_writer_binding_does_not_block_new_writer(world, role):
    agent = world.agent("Emily")
    assert _create_run(world, agent, runtime_binding=_binding(role))
    writer = _create_run(world, agent, runtime_binding=_binding("writer"))
    assert writer["runtime_binding"]["role"] == "writer"


def test_unbound_legacy_runs_do_not_block_or_count_as_writers(world):
    agent = world.agent("Emily")
    legacy = _create_run(world, agent)
    second_legacy = _create_run(world, agent)
    writer = _create_run(world, agent, runtime_binding=_binding("writer"))
    assert legacy["id"] != second_legacy["id"] != writer["id"]
    blocked = _create_run(world, agent, status=409, runtime_binding=_binding("writer"))
    assert blocked["error"]["code"] == "agent_writer_active"
    # Legacy unbound runs remain allowed while a managed writer is active.
    assert _create_run(world, agent)["id"] not in (writer["id"], legacy["id"])


@pytest.mark.parametrize("status", ["completed", "failed", "cancelled"])
def test_terminal_writer_status_unblocks_new_writer(world, status):
    agent = world.agent("Emily")
    writer = _create_run(world, agent, runtime_binding=_binding("writer"))
    _finish_run(world, agent, writer, status)
    replacement = _create_run(world, agent, runtime_binding=_binding("writer"))
    assert replacement["id"] != writer["id"]
    assert replacement["runtime_binding"]["state"] == "active"


def _change_status(world, agent, run, status, event="run.status_changed"):
    token = world.credential(agent)
    current = world.call("GET", f"runs/{run['id']}")
    response = world.call("POST", "events:batch", {"events": [{
        "event_id": uid("evt"), "type": "hivemind.context." + event,
        "agent_id": agent["id"], "run_id": run["id"], "project_id": world.project,
        "occurred_at": now(),
        "source": {"source_id": uid("source"), "kind": "runtime_hook", "sequence": 0,
                   "attribution": "confirmed"},
        "data": {"status": status, "expected_revision": current["control_revision"]},
    }]}, token)
    assert response[0]["accepted"]
    return world.call("GET", f"runs/{run['id']}")


@pytest.mark.parametrize("status", ["completed", "failed", "cancelled"])
def test_terminal_run_ended_releases_binding(world, status):
    agent = world.agent("Emily")
    run = _create_run(world, agent, runtime_binding={
        **_binding("writer"), "adapter_version": "1.2.3", "model": "model-a",
    })
    original = dict(run["runtime_binding"])
    _finish_run(world, agent, run, status)
    fetched = world.call("GET", f"runs/{run['id']}")
    assert fetched["status"] == status
    binding = fetched["runtime_binding"]
    assert binding["state"] == "released"
    assert isinstance(binding["released_at"], str) and binding["released_at"]
    for key in ("runtime", "mode", "role", "binding_id", "started_at",
                "adapter_version", "model", "superseded_by_run_id"):
        assert binding[key] == original[key]


@pytest.mark.parametrize("status", ["completed", "failed", "cancelled"])
def test_terminal_status_changed_releases_binding(world, status):
    agent = world.agent("Emily")
    run = _create_run(world, agent, runtime_binding=_binding("writer"))
    changed = _change_status(world, agent, run, status)
    assert changed["status"] == status
    binding = changed["runtime_binding"]
    assert binding["state"] == "released"
    assert isinstance(binding["released_at"], str) and binding["released_at"]
    assert binding["binding_id"] == run["runtime_binding"]["binding_id"]
    assert binding["started_at"] == run["runtime_binding"]["started_at"]


def test_nonterminal_status_change_keeps_binding_active(world):
    agent = world.agent("Emily")
    run = _create_run(world, agent, runtime_binding=_binding("writer"))
    changed = _change_status(world, agent, run, "paused")
    assert changed["status"] == "paused"
    binding = changed["runtime_binding"]
    assert binding["state"] == "active"
    assert binding["released_at"] is None


BINDING_LIST_FIELDS = {
    "run_id", "runtime", "mode", "role", "state", "started_at", "released_at",
    "adapter_version", "model", "superseded_by_run_id",
}


def test_agent_bindings_lists_recent_bindings_with_safe_shape(world):
    agent = world.agent("Emily")
    first = _create_run(world, agent, runtime_binding={
        **_binding("writer"), "adapter_version": "1.2.3", "model": "model-a",
    })
    _finish_run(world, agent, first, "completed")
    second = _create_run(world, agent, runtime_binding={
        "runtime": "codex", "mode": "interactive", "role": "writer",
    })
    unbound = _create_run(world, agent)
    listing = world.call("GET", f"agents/{agent['id']}/bindings?project_id={world.project}")
    assert listing["project_id"] == world.project
    assert listing["agent_id"] == agent["id"]
    assert listing["limit"] == 32
    bindings = listing["bindings"]
    assert [item["run_id"] for item in bindings] == [second["id"], first["id"]]
    assert all(set(item) == BINDING_LIST_FIELDS for item in bindings)
    newest, oldest = bindings
    assert newest["runtime"] == "codex" and newest["mode"] == "interactive"
    assert newest["role"] == "writer" and newest["state"] == "active"
    assert newest["released_at"] is None and newest["adapter_version"] is None
    assert newest["model"] is None and newest["superseded_by_run_id"] is None
    assert oldest["runtime"] == "hermes" and oldest["state"] == "released"
    assert oldest["released_at"]
    assert oldest["started_at"] == first["runtime_binding"]["started_at"]
    assert oldest["adapter_version"] == "1.2.3" and oldest["model"] == "model-a"
    assert unbound["id"] not in json.dumps(listing)
    assert world.owner not in json.dumps(listing)
    for unsafe in ("workspace", "token", "credential"):
        assert unsafe not in json.dumps(listing)


def test_agent_bindings_limit_is_bounded_and_rejects_out_of_range(world):
    agent = world.agent("Emily")
    created = [_create_run(world, agent, runtime_binding=_binding("observer")) for _ in range(5)]
    limited = world.call(
        "GET", f"agents/{agent['id']}/bindings?project_id={world.project}&limit=2")
    assert limited["limit"] == 2
    assert [item["run_id"] for item in limited["bindings"]] == [
        created[-1]["id"], created[-2]["id"]]
    for bad in (0, 101):
        world.call("GET", f"agents/{agent['id']}/bindings?project_id={world.project}"
                          f"&limit={bad}", status=422)


def test_agent_bindings_default_limit_is_32(world):
    agent = world.agent("Emily")
    created = [_create_run(world, agent, runtime_binding=_binding("observer")) for _ in range(34)]
    listing = world.call("GET", f"agents/{agent['id']}/bindings?project_id={world.project}")
    assert len(listing["bindings"]) == 32
    assert listing["bindings"][0]["run_id"] == created[-1]["id"]


def test_agent_bindings_requires_project_and_agent_access(world):
    agent = world.agent("Emily")
    other = world.agent("Reader")
    _create_run(world, agent, runtime_binding=_binding("writer"))
    other_token = world.credential(other)
    world.call("GET", f"agents/{agent['id']}/bindings?project_id={world.project}",
               token=other_token, status=403)
    world.call("GET", f"agents/{agent['id']}/bindings?project_id=missing", status=404)
    store = world.app.state.store
    other_project = uid("project")
    with store.transaction():
        store.db.execute("INSERT INTO projects(id, title) VALUES(?,?)",
                         (other_project, "Other"))
    outsider = world.credential(role="agent", project=other_project)
    world.call("GET", f"agents/{agent['id']}/bindings?project_id={world.project}",
               token=outsider, status=404)


def test_agent_bindings_filters_invisible_private_runs(world):
    agent = world.agent("Emily")
    other = world.agent("Reader")
    private = _create_run(world, agent, runtime_binding=_binding("writer"))
    public = _create_run(world, agent, runtime_binding=_binding("observer"))
    store = world.app.state.store
    with store.transaction():
        store.db.execute("UPDATE resources SET private_agent=? WHERE id=?",
                         (other["id"], private["id"]))
    token = world.credential(agent)
    own = world.call("GET", f"agents/{agent['id']}/bindings?project_id={world.project}",
                     token=token)
    assert [item["run_id"] for item in own["bindings"]] == [public["id"]]
    admin = world.call("GET", f"agents/{agent['id']}/bindings?project_id={world.project}")
    assert {item["run_id"] for item in admin["bindings"]} == {private["id"], public["id"]}


def test_concurrent_writer_creation_yields_one_success_one_conflict(world):
    agent = world.agent("Emily")

    def create(index):
        return world.client.post("/v1/runs", headers={
            "Authorization": "Bearer " + world.owner,
            "Idempotency-Key": uid(f"concurrent-{index}"),
        }, json={
            "project_id": world.project, "agent_id": agent["id"],
            "runtime_binding": _binding("writer"),
        })

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(create, range(2)))
    statuses = sorted(response.status_code for response in responses)
    assert statuses == [200, 409]
    conflict = next(response for response in responses if response.status_code == 409)
    assert conflict.json()["error"]["code"] == "agent_writer_active"
    ledger = world.call("GET", f"ledger?project_id={world.project}")["runs"]
    assert len([run for run in ledger if run["agent_id"] == agent["id"]]) == 1
