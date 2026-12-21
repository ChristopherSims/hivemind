import json
import re

import pytest

from hivemind.harness import (
    ALIASES,
    CANONICAL_TOOLS,
    HARNESSES,
    LEGACY_RUNTIME_ALIASES,
    READ_TOOLS,
    WRITE_TOOLS,
    canonical_harness_id,
    get_harness,
    harness_ids,
    list_harnesses,
    resolve_harness,
)
from hivemind.harness.dialects import DIALECTS
from hivemind.harness.registry import (
    CONTEXT_EVENTS,
    DENY_OUTPUT_FORMATS,
    FLAG_KEYS,
    OUTPUT_FORMATS,
    TRANSPORTS,
    HarnessSpec,
)
from hivemind.harness.templates import adapters_root
from hivemind.harness.tools import EXTRACTORS
from hivemind.runtime_registry import RUNTIME_FACTORIES

EXPECTED_IDS = (
    "droid", "oh_my_pi", "claude_code", "codex", "cursor", "copilot_cli", "cline",
    "pi", "opencode", "deepseek_harness", "hermes", "antigravity",
)
NEW_BATCH_IDS = (
    "claude_code", "codex", "pi", "opencode", "deepseek_harness", "hermes",
    "cursor", "copilot_cli", "cline", "antigravity",
)


def test_registry_contains_expected_canonical_ids_in_order():
    assert harness_ids() == EXPECTED_IDS
    assert tuple(HARNESSES) == EXPECTED_IDS
    assert set(NEW_BATCH_IDS) <= set(HARNESSES)
    assert {spec.id for spec in list_harnesses()} == set(EXPECTED_IDS)
    commands = {spec.id for spec in list_harnesses("command_hook")}
    assert {"droid", "claude_code", "codex", "cursor", "copilot_cli", "cline", "antigravity"} <= commands
    assert isinstance(HARNESSES["claude_code"], HarnessSpec)


@pytest.mark.parametrize("spec", list(HARNESSES.values()), ids=list(HARNESSES))
def test_spec_ids_and_contract_fields_are_valid(spec):
    assert spec.id == spec.id.lower()
    assert re.fullmatch(r"[a-z][a-z0-9_]{1,47}", spec.id)
    assert HARNESSES[spec.id] is spec
    assert spec.display_name
    assert spec.transport in TRANSPORTS
    assert spec.dialect in DIALECTS
    assert spec.output_format in OUTPUT_FORMATS
    assert spec.deny_output_format in DENY_OUTPUT_FORMATS
    assert spec.context_events <= CONTEXT_EVENTS
    assert spec.install_target
    assert spec.template_dir and "/" not in spec.template_dir
    assert spec.template_files and all(isinstance(name, str) and name for name in spec.template_files)
    assert spec.tool_classes and all(key == key.lower() for key in spec.tool_classes)
    assert set(spec.tool_classes.values()) <= CANONICAL_TOOLS
    assert spec.write_extractors and all(value in EXTRACTORS for value in spec.write_extractors.values())
    assert set(spec.write_extractors) <= WRITE_TOOLS
    assert set(spec.read_path_fields) <= READ_TOOLS
    for canonical in set(spec.tool_classes.values()) & READ_TOOLS:
        assert canonical in spec.read_path_fields
    for key in ("session_id", "tool_name", "tool_input", "call_id", "is_error", "cwd"):
        aliases = spec.field_aliases[key]
        assert isinstance(aliases, tuple) and aliases
    assert spec.event_fields and all(isinstance(field, str) and field for field in spec.event_fields)
    for kind in ("pre", "post", "session_start"):
        assert spec.event_names[kind]
    assert spec.event_names.keys() <= {"pre", "post", "session_start", "session_end"}
    seen = set()
    for names in spec.event_names.values():
        for native in names:
            assert native not in seen, f"native event mapped twice for {spec.id}: {native}"
            seen.add(native)
    native_events = {native for names in spec.event_names.values() for native in names}
    assert set(spec.error_events) <= native_events
    assert all(type(value) is bool for value in spec.error_events.values())


@pytest.mark.parametrize("spec", list(HARNESSES.values()), ids=list(HARNESSES))
def test_spec_flags_are_strict_and_honest(spec):
    assert set(spec.flags) == set(FLAG_KEYS)
    assert all(type(value) is bool for value in spec.flags.values())
    assert spec.flags["hook_interception"] is True
    assert spec.flags["session_start"] is True
    assert spec.flags["pause_resume"] is True
    assert spec.flags["os_sandbox"] is False
    assert spec.flags["content_capture"] is False
    assert isinstance(spec.verified_versions, tuple)
    if spec.flags["live_validation"]:
        assert spec.verified_versions
    else:
        assert spec.verified_versions == ()


def test_aliases_and_canonical_lookup():
    assert ALIASES["oh-my-pi"] == "oh_my_pi"
    assert LEGACY_RUNTIME_ALIASES["oh-my-pi"] == "oh_my_pi"
    assert LEGACY_RUNTIME_ALIASES["droid"] == "droid"
    assert canonical_harness_id("oh-my-pi") == "oh_my_pi"
    assert canonical_harness_id("oh_my_pi") == "oh_my_pi"
    assert canonical_harness_id("claude_code") == "claude_code"
    assert get_harness("oh-my-pi") is get_harness("oh_my_pi")
    for bad in ("", "   ", "unknown_harness", None, 5):
        with pytest.raises(ValueError):
            get_harness(bad)


def test_resolve_harness_precedence_conflicts_and_unknown_values():
    assert resolve_harness({}).id == "droid"
    assert resolve_harness({"runtime": "droid"}).id == "droid"
    assert resolve_harness({"runtime": "oh-my-pi"}).id == "oh_my_pi"
    assert resolve_harness({"runtime": "oh_my_pi"}).id == "oh_my_pi"
    assert resolve_harness({"harness": "claude_code"}).id == "claude_code"
    assert resolve_harness({"harness": "claude_code", "runtime": "claude_code"}).id == "claude_code"
    assert resolve_harness({"harness": "oh_my_pi", "runtime": "oh-my-pi"}).id == "oh_my_pi"
    assert resolve_harness({"harness": "codex"}, override="codex").id == "codex"
    assert resolve_harness({}, override="cursor").id == "cursor"
    with pytest.raises(ValueError):
        resolve_harness({"harness": "claude_code", "runtime": "droid"})
    with pytest.raises(ValueError):
        resolve_harness({"harness": "claude_code", "runtime": "oh-my-pi"})
    with pytest.raises(ValueError):
        resolve_harness({"harness": "claude_code"}, override="droid")
    for bad in ({"harness": "made_up"}, {"runtime": "made_up"},
                {"harness": "made_up", "runtime": "droid"}, ["not", "a", "config"]):
        with pytest.raises(ValueError):
            resolve_harness(bad)


def test_hook_only_harnesses_are_not_worker_runtimes():
    assert set(RUNTIME_FACTORIES) == {"factory", "oh_my_pi", "a2a", "acp", "noca"}
    for spec in HARNESSES.values():
        if spec.id in ("droid", "oh_my_pi"):
            assert spec.worker_runtime in RUNTIME_FACTORIES
        else:
            assert spec.worker_runtime is None
        if spec.id not in ("droid", "oh_my_pi"):
            assert spec.id not in RUNTIME_FACTORIES


@pytest.mark.parametrize("spec", list(HARNESSES.values()), ids=list(HARNESSES))
def test_adapter_template_directories_and_config_examples(spec):
    directory = adapters_root() / spec.template_dir
    assert directory.is_dir(), f"missing adapter directory for {spec.id}"
    for name in spec.template_files:
        assert (directory / name).is_file(), f"missing {name} for {spec.id}"
    config_path = directory / "config.example.json"
    assert config_path.is_file()
    config = json.loads(config_path.read_text(encoding="utf-8"))
    assert config["harness"] == spec.id
    assert get_harness(config["harness"]).id == spec.id
    assert config["base_url"] and config["project_id"] and config["agent_id"]
    assert config["workspace_root"] and config["state_dir"]
    assert isinstance(config["token"], str) and ("<" in config["token"] or "{{" in config["token"])


@pytest.mark.parametrize("harness_id", ["pi", "deepseek_harness", "hermes"])
def test_adapters_without_context_forwarding_do_not_advertise_context(harness_id):
    spec = get_harness(harness_id)
    assert spec.context_events == frozenset()
    assert spec.output_format == "none"
