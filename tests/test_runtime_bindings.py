from concurrent.futures import ThreadPoolExecutor

import pytest
from pydantic import ValidationError

from hivemind.models import RuntimeBinding
from hivemind.runtime_bindings import (
    INTERACTIVE,
    MANAGED,
    binding_runtime_ids,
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
