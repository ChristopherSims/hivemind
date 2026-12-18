import pytest
from pydantic import ValidationError

from hivemind.models import RuntimeBinding
from hivemind.runtime_bindings import (
    INTERACTIVE,
    MANAGED,
    binding_runtime_ids,
    validate_runtime_binding,
)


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
