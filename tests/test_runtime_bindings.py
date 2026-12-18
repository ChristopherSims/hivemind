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
