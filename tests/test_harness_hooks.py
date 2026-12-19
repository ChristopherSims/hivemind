import io
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from hivemind import capture_daemon, hooks
from hivemind.harness import HARNESSES, get_harness
from hivemind.harness.dialects import normalize_event
from hivemind.storage import uid

ROOT = Path(__file__).resolve().parent.parent
FIXTURES = Path(__file__).resolve().parent / "fixtures" / "harness_payloads"
HARNESS_IDS = tuple(HARNESSES)
CAPABILITIES = ["steer", "pause", "resume", "cancel", "assign_task"]


def fixture(harness_id, name):
    return json.loads((FIXTURES / harness_id / f"{name}.json").read_text(encoding="utf-8"))


def substitute(value, mapping):
    if isinstance(value, str):
        for old, new in mapping.items():
            value = value.replace(old, new)
        return value
    if isinstance(value, list):
        return [substitute(item, mapping) for item in value]
    if isinstance(value, dict):
        return {key: substitute(item, mapping) for key, item in value.items()}
    return value


def payload(harness_id, name, workspace=None, call_id=None):
    mapping = {}
    if workspace is not None:
        mapping["<WORKSPACE>"] = workspace.as_posix()
    if call_id is not None:
        mapping["<CALL_ID>"] = call_id
    return substitute(fixture(harness_id, name), mapping)


def local_client(world):
    class LocalClient:
        def __init__(self, base_url, token):
            self.token = token

        def request(self, method, path, body=None, key=None):
            response = world.client.request(method, "/v1/" + path, json=body, headers={
                "Authorization": "Bearer " + self.token,
                "Idempotency-Key": key or uid("key")})
            response.raise_for_status()
            return response.json()["data"]

        def assemble_context(self, request):
            return self.request("POST", "context:assemble", request)

        def close(self):
            pass

    return LocalClient


def setup(world, tmp_path, harness_id):
    spec = get_harness(harness_id)
    agent = world.agent(spec.display_name, CAPABILITIES)
    token = world.credential(agent)
    scope = world.scope(f"{harness_id}/header", paths=["src/header"])
    workspace = tmp_path / "workspace"
    (workspace / "src/header").mkdir(parents=True, exist_ok=True)
    config = {"base_url": "http://testserver", "token": token, "project_id": world.project,
              "agent_id": agent["id"], "harness": harness_id,
              "state_dir": str(tmp_path / "state"), "scope_ids": [scope["id"]],
              "workspace_root": str(workspace)}
    return spec, agent, token, scope, workspace, config


def wire(world, monkeypatch):
    client = local_client(world)
    monkeypatch.setattr(hooks, "Client", client)
    monkeypatch.setattr(capture_daemon, "Client", client)


def run_main(monkeypatch, config_path, payload_value, argv=None):
    stdout, stderr = io.StringIO(), io.StringIO()
    args = ["hivemind.hooks", "--config", str(config_path)]
    if argv:
        args.extend(argv)
    monkeypatch.setattr(sys, "argv", args)
    monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps(payload_value)))
    monkeypatch.setattr(sys, "stdout", stdout)
    monkeypatch.setattr(sys, "stderr", stderr)
    code = hooks.main()
    return code, stdout.getvalue().strip(), stderr.getvalue().strip()


def write_config(tmp_path, config):
    path = tmp_path / "hook-config.json"
    path.write_text(json.dumps(config), encoding="utf-8")
    return path


@pytest.mark.parametrize("harness_id", HARNESS_IDS)
def test_session_start_creates_run_and_claim(world, tmp_path, monkeypatch, harness_id):
    wire(world, monkeypatch)
    spec, agent, token, scope, workspace, config = setup(world, tmp_path, harness_id)
    output = hooks.invoke(config, payload(harness_id, "session_start", workspace))
    assert isinstance(output, dict)
    runs = world.call("GET", f"ledger?project_id={world.project}")["runs"]
    run = next(item for item in runs if item["agent_id"] == agent["id"])
    claims = world.call("GET", f"work-claims?project_id={world.project}")
    claim = next(item for item in claims if item["run_id"] == run["id"]
                 and scope["id"] in item["scope_ids"])
    assert claim["state"] == "active"
    events = world.call("GET", f"events?project_id={world.project}")
    assert any(event["type"].endswith("agent.status_reported") for event in events)
    assert token not in json.dumps(events)
    assert token not in json.dumps(run)


@pytest.mark.parametrize("harness_id", HARNESS_IDS)
def test_edit_capture_end_to_end(world, tmp_path, monkeypatch, harness_id):
    wire(world, monkeypatch)
    spec, agent, token, scope, workspace, config = setup(world, tmp_path, harness_id)
    hooks.invoke(config, payload(harness_id, "session_start", workspace))
    hooks.invoke(config, payload(harness_id, "pre_edit", workspace, call_id="call-1"))
    target = workspace / "src/header/index.ts"
    target.write_text("export const header = 'navigation';", encoding="utf-8")
    hooks.invoke(config, payload(harness_id, "post_edit", workspace, call_id="call-1"))
    capture_daemon.drain(config)
    runs = world.call("GET", f"ledger?project_id={world.project}")["runs"]
    run = next(item for item in runs if item["agent_id"] == agent["id"])
    change = run["files"]["src/header/index.ts"]
    assert change["attribution"] == "confirmed"
    assert change["change"] == "created"
    tools = run["tools"]
    assert tools and any(item["state"] == "completed" for item in tools.values())
    events = world.call("GET", f"events?project_id={world.project}")
    changed = [event for event in events if event["type"].endswith("file.changed")]
    completed = [event for event in events if event["type"].endswith("tool.completed")]
    assert changed and completed
    assert all(event.get("source", {}).get("attribution") == "confirmed"
               for event in changed + completed)
    assert token not in json.dumps(events)
    assert token not in json.dumps(run)
    assert token not in str(workspace)


@pytest.mark.parametrize("harness_id", HARNESS_IDS)
def test_denied_shell_unknown_tool_and_outside_workspace(world, tmp_path, monkeypatch, harness_id):
    wire(world, monkeypatch)
    spec, agent, token, scope, workspace, config = setup(world, tmp_path, harness_id)
    hooks.invoke(config, payload(harness_id, "session_start", workspace))
    with pytest.raises(RuntimeError):
        hooks.invoke(config, payload(harness_id, "pre_shell", workspace))
    with pytest.raises(RuntimeError):
        hooks.invoke(config, payload(harness_id, "unknown_tool", workspace))
    outside_payload = payload(harness_id, "pre_edit", workspace, call_id="call-out")
    outside_payload = substitute(outside_payload, {"src/header/index.ts": "../outside.ts"})
    with pytest.raises((ValueError, RuntimeError)):
        hooks.invoke(config, outside_payload)
    assert not (tmp_path / "outside.ts").exists()
    runs = world.call("GET", f"ledger?project_id={world.project}")["runs"]
    run = next(item for item in runs if item["agent_id"] == agent["id"])
    assert not run.get("files")
    assert not run.get("tools")


@pytest.mark.parametrize("harness_id", HARNESS_IDS)
def test_failed_tool_does_not_invent_changes(world, tmp_path, monkeypatch, harness_id):
    wire(world, monkeypatch)
    spec, agent, token, scope, workspace, config = setup(world, tmp_path, harness_id)
    hooks.invoke(config, payload(harness_id, "session_start", workspace))
    for call_id in ("call-fail-1", "call-fail-2"):
        hooks.invoke(config, payload(harness_id, "pre_edit", workspace, call_id=call_id))
        hooks.invoke(config, payload(harness_id, "post_failure", workspace, call_id=call_id))
    capture_daemon.drain(config)
    events = world.call("GET", f"events?project_id={world.project}")
    assert not [event for event in events if event["type"].endswith("file.changed")]
    assert [event for event in events if event["type"].endswith("tool.completed")]
    runs = world.call("GET", f"ledger?project_id={world.project}")["runs"]
    run = next(item for item in runs if item["agent_id"] == agent["id"])
    assert not run.get("files")
    assert token not in json.dumps(events)


@pytest.mark.parametrize("harness_id", HARNESS_IDS)
def test_output_shapes_are_host_documented_and_never_allow(harness_id):
    spec = get_harness(harness_id)
    payload_value = fixture(harness_id, "pre_edit")
    event = normalize_event(spec, payload_value)
    wrapped = hooks.wrap_output(spec, event, {"additionalContext": "note"})
    fmt = spec.output_format
    if fmt == "droid_hook_specific":
        assert wrapped == {"hookSpecificOutput": {
            "hookEventName": "PreToolUse", "additionalContext": "note"}}
    elif fmt == "claude_hook_specific":
        assert wrapped == {"hookSpecificOutput": {
            "hookEventName": event.native_event, "additionalContext": "note"}}
    elif fmt == "raw_context":
        assert wrapped == {"additionalContext": "note"}
    elif fmt == "hermes_context":
        assert wrapped == {"context": "note"}
    elif fmt == "cline_stdout":
        assert wrapped == {"contextModification": "note"}
    else:
        assert wrapped is None
    denied = hooks.deny_output(spec)
    if spec.deny_output_format == "cline_cancel":
        assert denied == {"cancel": True, "errorMessage": hooks.DENY_MESSAGE}
    elif spec.deny_output_format == "cursor_deny":
        assert denied == {"permission": "deny", "userMessage": hooks.DENY_MESSAGE}
    elif spec.deny_output_format == "antigravity_deny":
        assert denied == {"decision": "deny", "reason": hooks.DENY_MESSAGE}
    else:
        assert denied is None
    if denied is not None:
        assert "allow" not in json.dumps(denied).lower()
        assert "approve" not in json.dumps(denied).lower()


@pytest.mark.parametrize("harness_id", HARNESS_IDS)
def test_main_success_and_denial_output_shapes(tmp_path, monkeypatch, harness_id):
    spec = get_harness(harness_id)
    workspace = tmp_path / "workspace"
    config_path = write_config(tmp_path, {"harness": harness_id,
                                          "state_dir": str(tmp_path / "state")})
    pre_edit = payload(harness_id, "pre_edit", workspace, call_id="call-main")

    def fake_invoke(config_value, payload_value):
        return {"additionalContext": "note"}

    monkeypatch.setattr(hooks, "invoke", fake_invoke)
    code, out, err = run_main(monkeypatch, config_path, pre_edit)
    assert code == 0 and err == ""
    expected = hooks.wrap_output(spec, normalize_event(spec, pre_edit),
                                 {"additionalContext": "note"})
    if expected is None:
        assert out == ""
    else:
        assert json.loads(out) == expected
        assert "allow" not in out.lower()

    secret = "SUPER_SECRET_TOKEN_VALUE_12345"
    secret_path = str(workspace)

    def deny_invoke(config_value, payload_value):
        raise RuntimeError(f"boom {secret} {secret_path}")

    monkeypatch.setattr(hooks, "invoke", deny_invoke)
    code, out, err = run_main(monkeypatch, config_path, pre_edit)
    assert code == 2
    assert err == hooks.ERROR_MESSAGE
    assert secret not in err and secret not in out
    assert secret_path not in err and secret_path not in out
    expected_deny = hooks.deny_output(spec)
    if expected_deny is None:
        assert out == ""
    else:
        assert json.loads(out) == expected_deny
    assert "allow" not in (out + err).lower()
    assert "permissiondecision" not in (out + err).lower()


def test_main_legacy_droid_wrapper_and_oh_my_pi_raw_output(tmp_path, monkeypatch):
    pre = {"hook_event_name": "PreToolUse", "session_id": "legacy-session",
           "tool_name": "Read", "tool_input": {"file_path": "a.ts"}}
    monkeypatch.setattr(hooks, "invoke", lambda config, payload: {"additionalContext": "note"})
    droid_config = write_config(tmp_path, {"runtime": "droid",
                                           "state_dir": str(tmp_path / "state-droid")})
    code, out, err = run_main(monkeypatch, droid_config, pre)
    assert code == 0 and err == ""
    assert json.loads(out) == {"hookSpecificOutput": {
        "hookEventName": "PreToolUse", "additionalContext": "note"}}
    omp_config = write_config(tmp_path, {"runtime": "oh-my-pi",
                                         "state_dir": str(tmp_path / "state-omp")})
    code, out, err = run_main(monkeypatch, omp_config,
                              {**pre, "type": "tool_call", "toolName": "read", "input": {}})
    assert code == 0 and err == ""
    assert json.loads(out) == {"additionalContext": "note"}


def test_payload_cannot_select_harness_and_conflicts_fail_closed(tmp_path, monkeypatch):
    monkeypatch.setattr(hooks, "invoke",
                        lambda config, payload: {"additionalContext": "note"})
    config_path = write_config(tmp_path, {"harness": "claude_code",
                                          "state_dir": str(tmp_path / "state")})
    spoofed = {**fixture("claude_code", "pre_edit"), "harness": "oh_my_pi",
               "runtime": "oh_my_pi", "dialect": "oh_my_pi"}
    code, out, err = run_main(monkeypatch, config_path, spoofed)
    assert code == 0 and err == ""
    assert json.loads(out) == {"hookSpecificOutput": {
        "hookEventName": "PreToolUse", "additionalContext": "note"}}
    code, out, err = run_main(monkeypatch, config_path, spoofed, argv=["--harness", "droid"])
    assert code == 2 and out == "" and err == hooks.ERROR_MESSAGE


def test_main_missing_config_unknown_harness_and_malformed_stdin_fail_closed(tmp_path, monkeypatch):
    monkeypatch.delenv("HIVEMIND_CONFIG", raising=False)
    stdout, stderr = io.StringIO(), io.StringIO()
    monkeypatch.setattr(sys, "argv", ["hivemind.hooks"])
    monkeypatch.setattr(sys, "stdin", io.StringIO("{}"))
    monkeypatch.setattr(sys, "stdout", stdout)
    monkeypatch.setattr(sys, "stderr", stderr)
    assert hooks.main() == 2
    assert stdout.getvalue() == ""
    assert stderr.getvalue().strip() == hooks.ERROR_MESSAGE

    unknown = write_config(tmp_path, {"harness": "made_up",
                                      "state_dir": str(tmp_path / "state")})
    pre = fixture("claude_code", "pre_edit")
    monkeypatch.setattr(hooks, "invoke", lambda config, payload: {})
    code, out, err = run_main(monkeypatch, unknown, pre)
    assert code == 2 and out == "" and err == hooks.ERROR_MESSAGE

    valid = write_config(tmp_path, {"harness": "claude_code",
                                    "state_dir": str(tmp_path / "state")})
    stdout, stderr = io.StringIO(), io.StringIO()
    monkeypatch.setattr(sys, "argv", ["hivemind.hooks", "--config", str(valid)])
    monkeypatch.setattr(sys, "stdin", io.StringIO("{not valid json"))
    monkeypatch.setattr(sys, "stdout", stdout)
    monkeypatch.setattr(sys, "stderr", stderr)
    assert hooks.main() == 2
    assert stdout.getvalue() == ""
    assert stderr.getvalue().strip() == hooks.ERROR_MESSAGE


def test_conflicting_config_harness_and_runtime_fail_closed(world, tmp_path, monkeypatch):
    wire(world, monkeypatch)
    spec, agent, token, scope, workspace, config = setup(world, tmp_path, "claude_code")
    config["runtime"] = "oh-my-pi"
    with pytest.raises(ValueError):
        hooks.invoke(config, payload("claude_code", "pre_edit", workspace))
    runs = world.call("GET", f"ledger?project_id={world.project}")["runs"]
    assert not [item for item in runs if item["agent_id"] == agent["id"]]


def bound_runs(world, agent):
    ledger = world.call("GET", f"ledger?project_id={world.project}")["runs"]
    return [world.call("GET", f"runs/{item['id']}") for item in ledger
            if item["agent_id"] == agent["id"]]


def test_hermes_and_codex_sessions_persist_trusted_runtime_binding(world, tmp_path, monkeypatch):
    wire(world, monkeypatch)
    spec, agent, token, scope, workspace, hermes_config = setup(world, tmp_path, "hermes")
    codex_config = {**hermes_config, "harness": "codex",
                    "state_dir": str(tmp_path / "state-codex")}
    hooks.invoke(hermes_config, payload("hermes", "session_start", workspace))
    hermes_runs = bound_runs(world, agent)
    assert len(hermes_runs) == 1
    with world.app.state.store.transaction():
        row = world.app.state.store.raw(hermes_runs[0]["id"])
        body = json.loads(row["body"])
        body["status"] = "cancelled"
        world.app.state.store.save("run", row["project"], row["owner"], body, expected=row["revision"])
    codex_payload = {**payload("codex", "session_start", workspace),
                     "session_id": "fixture-session-codex"}
    hooks.invoke(codex_config, codex_payload)
    runs = bound_runs(world, agent)
    assert len(runs) == 2
    by_runtime = {run["runtime_binding"]["runtime"]: run for run in runs}
    assert set(by_runtime) == {"hermes", "codex"}
    for runtime, run in by_runtime.items():
        binding = run["runtime_binding"]
        assert binding["runtime"] == runtime
        assert binding["mode"] == "interactive"
        assert binding["role"] == "writer"
        assert binding["state"] == "active"
        assert binding["binding_id"].startswith("binding_")
        assert binding["adapter_version"] is None
        assert binding["model"] is None
        assert token not in json.dumps(run)


def test_payload_cannot_override_harness_or_binding(world, tmp_path, monkeypatch):
    wire(world, monkeypatch)
    spec, agent, token, scope, workspace, config = setup(world, tmp_path, "hermes")
    spoofed = {
        **payload("hermes", "session_start", workspace),
        "harness": "codex", "runtime": "codex", "dialect": "codex",
        "mode": "managed", "role": "observer",
        "runtime_binding": {"runtime": "codex", "mode": "managed", "role": "observer"},
        "adapter_version": "9.9.9", "model": "payload-model", "model_label": "payload-model",
    }
    hooks.invoke(config, spoofed)
    runs = bound_runs(world, agent)
    assert len(runs) == 1
    binding = runs[0]["runtime_binding"]
    assert binding["runtime"] == "hermes"
    assert binding["mode"] == "interactive"
    assert binding["role"] == "writer"
    assert binding["adapter_version"] is None
    assert binding["model"] is None


def test_trusted_adapter_version_and_model_label_are_copied(world, tmp_path, monkeypatch):
    wire(world, monkeypatch)
    spec, agent, token, scope, workspace, config = setup(world, tmp_path, "hermes")
    config["adapter_version"] = "1.4.0"
    config["model_label"] = "hermes-4.1-flash"
    spoofed = {
        **payload("hermes", "session_start", workspace),
        "adapter_version": "9.9.9", "model_label": "payload-model", "model": "payload-model",
    }
    hooks.invoke(config, spoofed)
    runs = bound_runs(world, agent)
    assert len(runs) == 1
    binding = runs[0]["runtime_binding"]
    assert binding["adapter_version"] == "1.4.0"
    assert binding["model"] == "hermes-4.1-flash"


@pytest.mark.parametrize("field", ["adapter_version", "model_label"])
@pytest.mark.parametrize("value", [123, True, "", "   ", "x" * 129])
def test_invalid_optional_binding_config_fails_closed(world, tmp_path, monkeypatch, field, value):
    wire(world, monkeypatch)
    spec, agent, token, scope, workspace, config = setup(world, tmp_path, "hermes")
    config[field] = value
    with pytest.raises(ValueError):
        hooks.invoke(config, payload("hermes", "session_start", workspace))
    runs = world.call("GET", f"ledger?project_id={world.project}")["runs"]
    assert not [item for item in runs if item["agent_id"] == agent["id"]]


def test_binding_rejection_fails_closed_without_state_or_leak(tmp_path, monkeypatch):
    class RejectingClient:
        def __init__(self, base_url, token):
            pass

        def request(self, method, path, body=None, key=None):
            raise RuntimeError("agent_writer_active")

        def close(self):
            pass

    monkeypatch.setattr(hooks, "Client", RejectingClient)
    workspace = tmp_path / "workspace"
    workspace.mkdir(parents=True)
    state_dir = tmp_path / "state"
    config = {
        "base_url": "http://testserver", "token": "SUPER_SECRET_TOKEN_VALUE_12345",
        "project_id": "project_test", "agent_id": "agent_test", "harness": "hermes",
        "state_dir": str(state_dir), "workspace_root": str(workspace),
    }
    with pytest.raises(RuntimeError, match="agent_writer_active"):
        hooks.invoke(config, payload("hermes", "session_start", workspace))
    assert not list(state_dir.glob("*.json"))
    config_path = write_config(tmp_path, config)
    code, out, err = run_main(monkeypatch, config_path,
                              payload("hermes", "session_start", workspace))
    assert code == 2
    assert out == ""
    assert err == hooks.ERROR_MESSAGE
    assert "agent_writer_active" not in out + err
    assert config["token"] not in out + err
    assert not list(state_dir.glob("*.json"))


def test_subprocess_with_malformed_config_leaks_no_secret(tmp_path):
    secret = "SUPER_SECRET_TOKEN_VALUE_98765"
    bad_config = tmp_path / "bad-config.json"
    bad_config.write_text('{"token": "' + secret + '", "state_dir": ', encoding="utf-8")
    env = dict(os.environ)
    env.pop("HIVEMIND_CONFIG", None)
    result = subprocess.run(
        [sys.executable, "-m", "hivemind.hooks", "--config", str(bad_config)],
        cwd=ROOT, input="{}", text=True, capture_output=True, timeout=60, env=env)
    assert result.returncode == 2
    assert result.stdout == ""
    assert result.stderr.strip() == hooks.ERROR_MESSAGE
    assert secret not in result.stderr and secret not in result.stdout


@pytest.mark.parametrize("harness_id", ["pi", "deepseek_harness", "hermes"])
def test_context_is_not_emitted_for_adapters_that_discard_it(harness_id):
    spec = get_harness(harness_id)
    event = normalize_event(spec, fixture(harness_id, "pre_edit"))
    assert hooks.wrap_output(spec, event, {"additionalContext": "note"}) is None
