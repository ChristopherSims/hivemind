"""Offline tests for the NOCA runtime adapter (fake CLI runner, no live NOCA)."""
import base64
import json
import sys

import pytest

import hivemind.noca_runtime as noca_runtime
from hivemind.noca_runtime import NocaCli, NocaRuntime
from test_vendor_runtimes import options

PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)
TASK = {"id": "task_abc", "title": "Colour grade the photo",
        "description": "Open the image editor and match the reference style", "scope_ids": []}
CONTEXT = {"project_id": "project", "agent_id": "agent", "run_id": "run_1",
           "execution_id": "exec_1", "task_revision": 1, "progress": 0,
           "should_stop": lambda: False}


def envelope(data):
    return json.dumps({"command": "test", "task_id": "hm-task_abc", "ok": True, "data": data})


class FakeNoca:
    """Scripted stand-in for the noca CLI; records every argv."""

    def __init__(self, statuses=("running", "succeeded"), events=(), final=None,
                 screenshot=PNG, pause_result="paused", view_error=None):
        self.calls = []
        self.queue = list(statuses)
        self.current = statuses[-1] if statuses else "running"
        self.events = list(events)
        self.final = final if final is not None else {"conclusion": "All done", "requirements": []}
        self.screenshot = screenshot
        self.pause_result = pause_result
        self.view_error = view_error

    def __call__(self, args, timeout):
        self.calls.append(list(args))
        command = args[:2]
        if command == ["task", "start"]:
            return {"ok": True, "returncode": 0, "stdout": "Started harness task\n", "stderr": ""}
        if command == ["task", "status"]:
            if self.queue:
                self.current = self.queue.pop(0)
            return {"ok": True, "returncode": 0, "stdout": envelope(
                {"task_id": "hm-task_abc", "status": self.current, "plan": [{"id": "s1"}],
                 "steps": [{"step_id": "s1", "status": "completed"}], "used_requests": 2}),
                "stderr": ""}
        if command == ["task", "events"]:
            return {"ok": True, "returncode": 0, "stdout": envelope({"events": self.events}),
                    "stderr": ""}
        if command == ["task", "result"]:
            return {"ok": True, "returncode": 0, "stdout": envelope(
                {"task_id": "hm-task_abc", "status": self.current, "final": self.final}),
                "stderr": ""}
        if command == ["task", "pause"]:
            self.current, self.queue = self.pause_result, []
            return {"ok": True, "returncode": 0, "stdout": "Paused\n", "stderr": ""}
        if command == ["task", "stop"]:
            self.current, self.queue = "stopped", []
            return {"ok": True, "returncode": 0, "stdout": "Stopped\n", "stderr": ""}
        if command == ["task", "session"]:
            return {"ok": True, "returncode": 0, "stdout": envelope({"session_id": "lite-1"}),
                    "stderr": ""}
        if command == ["task", "view"]:
            payload = ({"error": self.view_error} if self.view_error else
                       {"session_id": "lite-1", "seq": 1, "media_type": "image/png",
                        "width": 1, "height": 1,
                        "screenshot": base64.b64encode(self.screenshot).decode()})
            return {"ok": True, "returncode": 0,
                    "stdout": envelope(payload) if not self.view_error else
                    json.dumps({"ok": False, "error": {"code": self.view_error}}), "stderr": ""}
        return {"ok": False, "returncode": 2, "stdout": "", "error": "unexpected"}


class FakeClient:
    def __init__(self):
        self.screens = []

    def put_agent_screen(self, project_id, agent_id, data, media_type="image/png",
                         alt_text="", run_id=None):
        self.screens.append({"project_id": project_id, "agent_id": agent_id, "data": data,
                             "media_type": media_type, "alt_text": alt_text, "run_id": run_id})
        return {"agent_id": agent_id}


def runtime_for(tmp_path, runner, client_factory=None, **overrides):
    settings = options(tmp_path)
    settings.update({"enabled": True, "allow_model_calls": True, "allow_execution": True,
                     "target": "sbx-1", "poll_interval_seconds": 0.01,
                     "checkpoint_interval_seconds": 0.0, "timeout_seconds": 2})
    settings.update(overrides)
    return NocaRuntime(settings, runner=runner,
                       client_factory=client_factory or (lambda _cfg: FakeClient()))


@pytest.mark.parametrize("missing", ["enabled", "allow_model_calls", "allow_execution"])
def test_noca_requires_three_explicit_opt_ins(tmp_path, missing):
    fake = FakeNoca(statuses=["succeeded"])
    runtime = runtime_for(tmp_path, fake, **{missing: False})
    with pytest.raises(PermissionError):
        runtime.execute(TASK, CONTEXT, None)
    assert fake.calls == [] and not runtime.path.exists()


def test_noca_rejects_bad_target_and_identity_mismatch(tmp_path):
    bad = tmp_path / "bad"
    bad.mkdir()
    with pytest.raises(ValueError):
        NocaRuntime({**options(bad), "target": ""})
    fake = FakeNoca()
    runtime = runtime_for(tmp_path, fake)
    with pytest.raises(PermissionError):
        runtime.execute(TASK, {**CONTEXT, "agent_id": "other"}, lambda *a, **k: {})
    assert fake.calls == []


def test_noca_start_status_events_checkpoint_and_final_result(tmp_path):
    events = [{"seq": 1, "kind": "progress", "data": {"message": "Step 1 done"}},
              {"seq": 2, "kind": "audit", "data": {"tool": "computer.click", "phase": "executor"}}]
    fake = FakeNoca(statuses=["running", "succeeded"], events=events)
    runtime = runtime_for(tmp_path, fake)
    checkpoints = []

    def checkpoint(summary, progress=None, status="running", evidence_refs=None):
        checkpoints.append({"summary": summary, "progress": progress, "status": status})
        return {}

    outcome = runtime.execute(TASK, CONTEXT, checkpoint)
    start = next(call for call in fake.calls if call[:2] == ["task", "start"])
    assert start[:5] == ["task", "start", "sbx-1", "--task-id", "hm-task_abc"]
    assert "Colour grade the photo" in start[start.index("--query") + 1]
    assert "--approve-tools" not in start
    assert outcome["status"] == "completed"
    assert "All done" in outcome["summary"]
    assert checkpoints and "NOCA task" in checkpoints[0]["summary"]
    assert [c["progress"] for c in checkpoints] == sorted(c["progress"] for c in checkpoints)
    assert runtime.state["outcome"] == "completed"
    assert runtime.state["noca_task_id"] == "hm-task_abc"
    assert runtime.path.with_name(runtime.path.name + ".checkpoint.json").exists()
    assert any(call[:3] == ["task", "events", "sbx-1"] for call in fake.calls)


def test_noca_approve_tools_opt_in_and_no_screen_calls_by_default(tmp_path):
    fake = FakeNoca(statuses=["succeeded"])
    runtime = runtime_for(tmp_path, fake, approve_tools=True)
    outcome = runtime.execute(TASK, CONTEXT, lambda *a, **k: {})
    start = next(call for call in fake.calls if call[:2] == ["task", "start"])
    assert "--approve-tools" in start
    assert not any(call[:3] == ["task", "view", "sbx-1"] for call in fake.calls)
    assert outcome["status"] == "completed"


def test_noca_screen_loop_publishes_frames_and_ignores_view_errors(tmp_path):
    client = FakeClient()
    fake = FakeNoca(statuses=["running", "succeeded"])
    runtime = runtime_for(tmp_path, fake, client_factory=lambda _cfg: client,
                          screen_interval_seconds=1.0, timeout_seconds=5)
    outcome = runtime.execute(TASK, CONTEXT, lambda *a, **k: {})
    assert outcome["status"] == "completed"
    assert any(call[:4] == ["task", "session", "start", "sbx-1"] for call in fake.calls)
    assert client.screens and client.screens[0]["data"] == PNG
    assert client.screens[0]["run_id"] == "run_1"
    assert client.screens[0]["project_id"] == "project"
    assert runtime.state.get("screen_error") is None

    broken_client = FakeClient()
    broken = FakeNoca(statuses=["running", "succeeded"], view_error="service_unavailable")
    second = tmp_path / "second"
    second.mkdir()
    runtime2 = runtime_for(second, broken,
                           client_factory=lambda _cfg: broken_client,
                           screen_interval_seconds=1.0, timeout_seconds=5)
    outcome2 = runtime2.execute(TASK, CONTEXT, lambda *a, **k: {})
    assert outcome2["status"] == "completed"
    assert broken_client.screens == []
    assert runtime2.state.get("screen_error") == "service_unavailable"


def test_noca_pause_observes_state_and_resume_is_denied(tmp_path):
    fake = FakeNoca(statuses=["running"], pause_result="paused")
    runtime = runtime_for(tmp_path, fake, control_wait_seconds=1.0)
    runtime._save(run_id="run_1", task_id="task_abc", execution_id="exec_1",
                  noca_task_id="hm-task_abc", outcome="running", noca_started=True,
                  project_id="project", agent_id="agent")
    runtime._active = True
    paused = runtime.pause({"id": "run_1"})
    assert paused["applied"] is True and paused["observed_status"] == "paused"
    assert runtime.state["outcome"] == "paused"
    assert runtime.resume({"id": "run_1"})["applied"] is False


def test_noca_unconfirmed_control_is_not_reported_applied(tmp_path):
    class Stuck(FakeNoca):
        def __call__(self, args, timeout):
            self.calls.append(list(args))
            if args[:2] == ["task", "pause"]:
                return {"ok": True, "returncode": 0, "stdout": "Paused\n", "stderr": ""}
            if args[:2] == ["task", "status"]:
                return {"ok": True, "returncode": 0,
                        "stdout": envelope({"status": "running"}), "stderr": ""}
            return {"ok": False, "returncode": 2, "error": "unexpected"}

    runtime = runtime_for(tmp_path, Stuck(statuses=["running"]), control_wait_seconds=0.05)
    runtime._save(run_id="run_1", task_id="task_abc", execution_id="exec_1",
                  noca_task_id="hm-task_abc", outcome="running", noca_started=True)
    result = runtime.pause({"id": "run_1"})
    assert result["applied"] is None and result["detail"]["state"] == "control_pending"


def test_noca_cancel_observes_stopped_and_records_cancelled(tmp_path):
    fake = FakeNoca(statuses=["running"])
    runtime = runtime_for(tmp_path, fake, control_wait_seconds=1.0)
    runtime._save(run_id="run_1", task_id="task_abc", execution_id="exec_1",
                  noca_task_id="hm-task_abc", outcome="running", noca_started=True)
    result = runtime.cancel({"id": "run_1"})
    assert result["applied"] is True and result["observed_status"] == "stopped"
    assert runtime.state["outcome"] == "cancelled"


def test_noca_awaiting_input_stops_and_fails_closed(tmp_path):
    fake = FakeNoca(statuses=["awaiting_input"])
    runtime = runtime_for(tmp_path, fake, awaiting_input_grace_seconds=0.05)
    outcome = runtime.execute(TASK, CONTEXT, lambda *a, **k: {})
    assert outcome["status"] == "failed"
    assert "awaiting_input" in outcome["summary"]
    assert any(call[:2] == ["task", "stop"] for call in fake.calls)
    assert runtime.state["outcome"] == "failed"


def test_noca_timeout_stops_task_and_marks_outcome_unknown(tmp_path):
    class NeverDone(FakeNoca):
        def __call__(self, args, timeout):
            self.calls.append(list(args))
            if args[:2] == ["task", "start"]:
                return {"ok": True, "returncode": 0, "stdout": "Started\n", "stderr": ""}
            if args[:2] == ["task", "status"]:
                return {"ok": True, "returncode": 0, "stdout": envelope(
                    {"status": "running", "plan": [], "steps": []}), "stderr": ""}
            if args[:2] == ["task", "stop"]:
                return {"ok": True, "returncode": 0, "stdout": "Stopped\n", "stderr": ""}
            return {"ok": False, "returncode": 1, "error": "unexpected"}

    runtime = runtime_for(tmp_path, NeverDone(statuses=["running"]), timeout_seconds=1,
                          control_wait_seconds=0.05)
    with pytest.raises(TimeoutError):
        runtime.execute(TASK, CONTEXT, lambda *a, **k: {})
    assert any(call[:2] == ["task", "stop"] for call in runtime.runner.calls)
    assert runtime.state["outcome"] == "unknown"


def test_noca_resume_omits_query_and_approve_tools(tmp_path):
    fake = FakeNoca(statuses=["running", "succeeded"])
    runtime = runtime_for(tmp_path, fake)
    runtime._save(run_id="run_1", task_id="task_abc", execution_id="exec_1",
                  noca_task_id="hm-task_abc", outcome="paused", noca_started=True,
                  project_id="project", agent_id="agent")
    outcome = runtime.execute(TASK, CONTEXT, lambda *a, **k: {})
    start = next(call for call in fake.calls if call[:2] == ["task", "start"])
    assert start == ["task", "start", "sbx-1", "--task-id", "hm-task_abc"]
    assert outcome["status"] == "completed"


def test_noca_cli_runs_the_configured_command_as_a_subprocess(tmp_path):
    script = tmp_path / "fake_noca.py"
    script.write_text(
        "import json\n"
        "print(json.dumps({'ok': True, 'data': {'status': 'succeeded', "
        "'final': {'conclusion': 'Subprocess done'}, 'plan': [], 'steps': []}}))\n",
        encoding="utf-8")
    cli = NocaCli([sys.executable, str(script)])
    result = cli(["task", "status", "sbx-1", "--task-id", "hm-task_abc"], 10.0)
    assert result["ok"] is True
    data, error = noca_runtime._unwrap(result["stdout"])
    assert error is None and data["status"] == "succeeded"


def test_noca_screen_client_failure_never_fails_the_task(tmp_path):
    fake = FakeNoca(statuses=["running", "succeeded"])

    def broken_factory(_config):
        raise RuntimeError("sdk unavailable")

    runtime = runtime_for(tmp_path, fake, client_factory=broken_factory,
                          screen_interval_seconds=1.0, timeout_seconds=5)
    outcome = runtime.execute(TASK, CONTEXT, lambda *a, **k: {})
    assert outcome["status"] == "completed"
    assert runtime.state.get("screen_error") == "RuntimeError"


def test_noca_new_task_resets_persisted_event_highwater(tmp_path):
    fake = FakeNoca(statuses=["succeeded"])
    runtime = runtime_for(tmp_path, fake)
    runtime._save(run_id="run_1", task_id="task_old", execution_id="exec_old",
                  noca_task_id="hm-task_old", outcome="paused", noca_started=True,
                  event_seq=42, project_id="project", agent_id="agent")
    outcome = runtime.execute(TASK, CONTEXT, lambda *a, **k: {})
    assert outcome["status"] == "completed"
    assert runtime.state["event_seq"] == 0
