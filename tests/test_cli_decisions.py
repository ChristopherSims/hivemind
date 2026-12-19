import json
import sys

import httpx
import pytest

from hivemind import cli, sdk
from hivemind.cli import initialize


def run_cli(monkeypatch, data_dir, *argv):
    monkeypatch.setattr(sys, "argv", ["hivemind", "--data-dir", str(data_dir), *argv])
    return cli.main()


def fake_client(monkeypatch, *, result=None, error=None):
    """Install a recording Client so CLI tests never open a socket."""
    instances = []

    class FakeClient:
        def __init__(self, base_url, token):
            self.base_url = base_url
            self.token = token
            self.calls = []
            self.closed = False
            instances.append(self)

        def _answer(self, *call):
            self.calls.append(call)
            if error is not None:
                raise error
            return result

        def decision_status(self):
            return self._answer("decision_status")

        def decision_history(self, project_id, before=None, limit=None):
            return self._answer("decision_history", project_id, before, limit)

        def decision_metrics(self, project_id):
            return self._answer("decision_metrics", project_id)

        def request(self, method, path, body=None, key=None):
            return self._answer("request", method, path, body, key)

        def evaluate_decision(self, project_id, request, key=None):
            return self._answer("evaluate_decision", project_id, request, key)

        def close(self):
            self.closed = True

    monkeypatch.setattr(sdk, "Client", FakeClient)
    return instances


def http_status_error(status, code="", *, text=None):
    request = httpx.Request("POST", "http://127.0.0.1:8765/v1/projects/project-1/decisions:evaluate")
    if text is not None:
        response = httpx.Response(status, text=text, request=request)
    else:
        response = httpx.Response(status, json={
            "protocol": "hivemind", "protocol_version": "0.1.0",
            "error": {"code": code, "message": code.replace("_", " "), "retryable": False},
        }, request=request)
    return httpx.HTTPStatusError("refused", request=request, response=response)


def test_cli_decisions_status_and_profiles_print_json(tmp_path, monkeypatch, capsys):
    config = json.loads(initialize(tmp_path).read_text(encoding="utf-8"))
    status = {"enabled": True, "profiles": {"laya-local": {"kind": "http"}}}
    instances = fake_client(monkeypatch, result=status)

    assert run_cli(monkeypatch, tmp_path, "decisions", "status") == 0
    assert json.loads(capsys.readouterr().out) == status
    assert instances[0].calls == [("decision_status",)]
    assert instances[0].base_url == config["base_url"]
    assert instances[0].token == config["token"]
    assert instances[0].closed is True

    assert run_cli(monkeypatch, tmp_path, "decisions", "profiles") == 0
    assert json.loads(capsys.readouterr().out) == status["profiles"]
    assert instances[1].closed is True


def test_cli_decisions_history_forwards_before_and_limit(tmp_path, monkeypatch, capsys):
    config = json.loads(initialize(tmp_path).read_text(encoding="utf-8"))
    rows = [{"id": "decision-1"}]
    instances = fake_client(monkeypatch, result=rows)

    assert run_cli(monkeypatch, tmp_path, "decisions", "history",
                   "--before", "14", "--limit", "25") == 0
    assert json.loads(capsys.readouterr().out) == rows
    assert instances[0].calls == [("decision_history", config["project_id"], 14, 25)]

    assert run_cli(monkeypatch, tmp_path, "decisions", "history", "--project", "other-project") == 0
    assert json.loads(capsys.readouterr().out) == rows
    assert instances[1].calls == [("decision_history", "other-project", None, None)]


def test_cli_decisions_metrics_and_test_actions(tmp_path, monkeypatch, capsys):
    config = json.loads(initialize(tmp_path).read_text(encoding="utf-8"))
    instances = fake_client(monkeypatch, result={"count": 0})

    assert run_cli(monkeypatch, tmp_path, "decisions", "metrics") == 0
    assert json.loads(capsys.readouterr().out) == {"count": 0}
    assert instances[0].calls == [("decision_metrics", config["project_id"])]

    assert run_cli(monkeypatch, tmp_path, "decisions", "test", "--profile", "second") == 0
    assert json.loads(capsys.readouterr().out) == {"count": 0}
    assert instances[1].calls == [(
        "request", "POST", f"projects/{config['project_id']}/decision-settings:test",
        {"profile": "second"}, None)]


def test_cli_decisions_evaluate_forwards_request_and_key(tmp_path, monkeypatch, capsys):
    config = json.loads(initialize(tmp_path).read_text(encoding="utf-8"))
    request = {"strategy": "complexity", "source": {"kind": "task", "id": "task-1", "revision": 2}}
    path = tmp_path / "evaluation.json"
    path.write_text(json.dumps(request), encoding="utf-8")
    instances = fake_client(monkeypatch, result={"id": "decision-1", "status": "recommended"})

    assert run_cli(monkeypatch, tmp_path, "decisions", "evaluate",
                   "--request", str(path), "--key", "once") == 0
    assert json.loads(capsys.readouterr().out) == {"id": "decision-1", "status": "recommended"}
    assert instances[0].calls == [("evaluate_decision", config["project_id"], request, "once")]
    assert instances[0].closed is True


def test_cli_decisions_evaluate_requires_request_and_key(tmp_path, monkeypatch, capsys):
    instances = fake_client(monkeypatch)

    with pytest.raises(SystemExit) as excinfo:
        run_cli(monkeypatch, tmp_path, "decisions", "evaluate")
    assert excinfo.value.code != 0
    err = capsys.readouterr().err
    assert "evaluate requires --request and --key" in err
    assert "Traceback" not in err
    assert instances == []

    with pytest.raises(SystemExit) as excinfo:
        run_cli(monkeypatch, tmp_path, "decisions", "evaluate", "--request", "request.json")
    assert excinfo.value.code != 0
    assert "evaluate requires --request and --key" in capsys.readouterr().err
    assert instances == []


def test_cli_decisions_refusal_prints_error_code(tmp_path, monkeypatch, capsys):
    initialize(tmp_path)
    path = tmp_path / "evaluation.json"
    path.write_text(json.dumps({"strategy": "complexity"}), encoding="utf-8")
    instances = fake_client(monkeypatch, error=http_status_error(412, "revision_conflict"))

    assert run_cli(monkeypatch, tmp_path, "decisions", "evaluate",
                   "--request", str(path), "--key", "once") == 1
    captured = capsys.readouterr()
    assert "Operation refused: revision_conflict" in captured.err
    assert "Traceback" not in captured.err
    assert captured.out == ""
    assert instances[0].closed is True


def test_cli_decisions_refusal_falls_back_to_http_status(tmp_path, monkeypatch, capsys):
    initialize(tmp_path)
    instances = fake_client(monkeypatch, error=http_status_error(503, text="upstream unavailable"))

    assert run_cli(monkeypatch, tmp_path, "decisions", "status") == 1
    captured = capsys.readouterr()
    assert "Operation refused: HTTP 503" in captured.err
    assert "Traceback" not in captured.err
    assert instances[0].closed is True


def test_cli_decisions_connection_failure_is_clean(tmp_path, monkeypatch, capsys):
    initialize(tmp_path)
    instances = fake_client(monkeypatch, error=httpx.ConnectError("Connection refused"))

    assert run_cli(monkeypatch, tmp_path, "decisions", "metrics") == 1
    captured = capsys.readouterr()
    assert "Hivemind service unavailable: Connection refused" in captured.err
    assert "Traceback" not in captured.err
    assert captured.out == ""
    assert instances[0].closed is True


def test_cli_decisions_help_lists_actions_and_options(tmp_path, monkeypatch, capsys):
    with pytest.raises(SystemExit) as excinfo:
        run_cli(monkeypatch, tmp_path, "decisions", "--help")
    assert excinfo.value.code == 0
    out = " ".join(capsys.readouterr().out.split())
    for expected in ("status", "profiles", "history", "metrics", "test", "evaluate",
                     "--project", "Project ID; defaults to owner.json",
                     "--profile", "Profile for test; default laya-local",
                     "--request", "JSON evaluation request file for evaluate",
                     "--key", "Idempotency key for evaluate; reuse only for the same request",
                     "--before", "--limit"):
        assert expected in out, expected
