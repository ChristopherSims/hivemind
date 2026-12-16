import json
from pathlib import Path

import pytest

from hivemind.harness import HARNESSES, get_harness
from hivemind.harness.dialects import MAX_PAYLOAD_BYTES, normalize_event

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "harness_payloads"
HARNESS_IDS = tuple(HARNESSES)
FIXTURE_NAMES = ("session_start", "pre_edit", "post_edit", "post_failure",
                 "pre_read", "pre_shell", "unknown_tool")


def load_json(harness_id, name):
    return json.loads((FIXTURES / harness_id / name).read_text(encoding="utf-8"))


def load_meta(harness_id):
    return load_json(harness_id, "meta.json")


def all_native_events(spec):
    return {native for names in spec.event_names.values() for native in names}


@pytest.mark.parametrize("harness_id", HARNESS_IDS)
def test_fixture_metadata_matches_registry_and_stays_honest(harness_id):
    spec = get_harness(harness_id)
    meta = load_meta(harness_id)
    assert meta["harness"] == spec.id
    assert meta["live_validation"] is spec.flags["live_validation"]
    assert meta["verified_versions"] == list(spec.verified_versions)
    assert isinstance(meta["notes"], str) and meta["notes"]
    assert set(meta["fixtures"]) == set(FIXTURE_NAMES)
    for name in FIXTURE_NAMES:
        assert (FIXTURES / harness_id / f"{name}.json").is_file()
    assert (FIXTURES / harness_id / "malformed.json").is_file()


@pytest.mark.parametrize("harness_id", HARNESS_IDS)
@pytest.mark.parametrize("fixture_name", FIXTURE_NAMES)
def test_golden_payloads_normalize_as_expected(harness_id, fixture_name):
    spec = get_harness(harness_id)
    meta = load_meta(harness_id)
    expected = meta["fixtures"][fixture_name]
    payload = load_json(harness_id, f"{fixture_name}.json")
    event = normalize_event(spec, payload)
    assert event.kind == expected["kind"]
    assert event.session_id == "fixture-session"
    assert event.tool_name == expected["tool_name"]
    assert event.call_id == expected["call_id"]
    assert event.is_error is expected["is_error"]
    assert event.cwd == expected["cwd"]
    assert event.native_event in all_native_events(spec)
    if expected["tool_input_contains"] is None:
        assert isinstance(event.tool_input, dict)
        if fixture_name == "session_start":
            assert event.tool_input == {}
    else:
        assert expected["tool_input_contains"] in json.dumps(event.tool_input)


@pytest.mark.parametrize("harness_id", HARNESS_IDS)
def test_malformed_non_object_payload_raises(harness_id):
    spec = get_harness(harness_id)
    payload = load_json(harness_id, "malformed.json")
    with pytest.raises(ValueError):
        normalize_event(spec, payload)
    with pytest.raises(ValueError):
        normalize_event(spec, "not-a-payload")
    with pytest.raises(ValueError):
        normalize_event(spec, None)


@pytest.mark.parametrize("harness_id", HARNESS_IDS)
def test_unknown_native_event_raises(harness_id):
    spec = get_harness(harness_id)
    payload = {"hook_event_name": "NoSuchEvent", "hookEventName": "NoSuchEvent",
               "hookName": "NoSuchEvent", "type": "NoSuchEvent", "event": "NoSuchEvent",
               "session_id": "fixture-session", "conversation_id": "fixture-session",
               "sessionId": "fixture-session", "sessionID": "fixture-session",
               "conversationId": "fixture-session", "taskId": "fixture-session"}
    with pytest.raises(ValueError):
        normalize_event(spec, payload)


@pytest.mark.parametrize("harness_id", HARNESS_IDS)
def test_oversized_payload_raises(harness_id):
    spec = get_harness(harness_id)
    payload = {"blob": "x" * (MAX_PAYLOAD_BYTES + 1)}
    with pytest.raises(ValueError):
        normalize_event(spec, payload)


@pytest.mark.parametrize("harness_id", HARNESS_IDS)
def test_missing_session_id_requires_host_contract(harness_id):
    spec = get_harness(harness_id)
    payload = load_json(harness_id, "pre_edit.json")
    for alias in spec.field_aliases["session_id"]:
        payload.pop(alias, None)
    if spec.flags["require_session_id"]:
        with pytest.raises(ValueError):
            normalize_event(spec, payload)
    else:
        event = normalize_event(spec, payload)
        assert event.session_id == "default"


@pytest.mark.parametrize("harness_id", HARNESS_IDS)
def test_payload_cannot_override_harness_or_dialect(harness_id):
    spec = get_harness(harness_id)
    payload = load_json(harness_id, "pre_edit.json")
    baseline = normalize_event(spec, payload)
    spoofed = {**payload, "harness": "droid", "runtime": "oh-my-pi",
               "dialect": "droid", "workspace_root": "/elsewhere"}
    event = normalize_event(spec, spoofed)
    assert event == baseline
    assert event.kind == "pre"


def test_deepseek_native_cordis_plugin_shape_is_accepted():
    spec = get_harness("deepseek_harness")
    pre = normalize_event(spec, {
        "type": "tools/pre-execute", "session_id": "cordis-session", "cwd": "/work",
        "tool_name": "write_file", "tool_input": {"path": "src/a.ts"},
        "toolCallId": "ctx-call-1", "call_id": "ctx-call-1"})
    assert pre.kind == "pre"
    assert pre.tool_name == "write_file"
    assert pre.call_id == "ctx-call-1"
    assert pre.session_id == "cordis-session"
    post = normalize_event(spec, {
        "type": "tools/result", "session_id": "cordis-session", "cwd": "/work",
        "tool_name": "write_file", "tool_input": {"path": "src/a.ts"},
        "toolCallId": "ctx-call-1"})
    assert post.kind == "post"
    assert post.is_error is None


def test_legacy_harnesses_accept_both_legacy_shapes():
    droid = get_harness("droid")
    omp = get_harness("oh_my_pi")
    assert normalize_event(omp, {"type": "tool_call", "session_id": "s",
                                 "toolName": "write", "input": {"file_path": "a"}}).kind == "pre"
    legacy_shape = {"hook_event_name": "PreToolUse", "session_id": "s",
                    "tool_name": "write", "tool_input": {"file_path": "a"}}
    for spec in (droid, omp):
        event = normalize_event(spec, legacy_shape)
        assert event.kind == "pre" and event.tool_name == "write"
    assert normalize_event(droid, {"type": "tool_result", "session_id": "s"}).kind == "post"
    assert normalize_event(omp, {"hook_event_name": "PostToolUse", "session_id": "s",
                                 "isError": False}).is_error is False
    # Droid ignores isError because it is not a reliable success flag.
    assert normalize_event(droid, {"hook_event_name": "PostToolUse", "session_id": "s",
                                   "isError": False}).is_error is None
