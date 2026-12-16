"""`serve` must be able to bind a routable address, or nothing outside the process can reach it.

The default stays loopback: a container passes --host 0.0.0.0 explicitly, and a developer who
forgets does not accidentally publish a service on the LAN.

Local trust (a trusted local peer opening an admin dashboard session without the owner token) is
ON by default in `serve`; --no-trust-local or HIVEMIND_TRUST_LOCAL=0 opts out.
"""
import sys

from hivemind import cli, serving
from hivemind.cli import initialize


def run_cli(monkeypatch, argv):
    captured = {}
    monkeypatch.setattr(serving, "serve", lambda app, **kwargs: captured.update(kwargs))
    monkeypatch.setattr(sys, "argv", ["hivemind", *argv])
    cli.main()
    return captured


def spy_create_app(monkeypatch):
    seen = {}

    def spy(directory, encoder=None, **kwargs):
        seen.update(kwargs)
        return object()

    monkeypatch.setattr(cli, "create_app", spy)
    return seen


def test_serve_binds_the_requested_host(tmp_path, monkeypatch):
    initialize(tmp_path)
    captured = run_cli(monkeypatch, ["--data-dir", str(tmp_path), "serve",
                                     "--host", "0.0.0.0", "--port", "9000"])
    assert captured["host"] == "0.0.0.0"
    assert captured["port"] == 9000


def test_the_default_host_is_still_loopback(tmp_path, monkeypatch):
    initialize(tmp_path)
    captured = run_cli(monkeypatch, ["--data-dir", str(tmp_path), "serve"])
    assert captured["host"] == "127.0.0.1"
    assert captured["port"] == 8765


def test_local_trust_is_on_by_default(tmp_path, monkeypatch):
    monkeypatch.delenv("HIVEMIND_TRUST_LOCAL", raising=False)
    seen = spy_create_app(monkeypatch)
    initialize(tmp_path)
    run_cli(monkeypatch, ["--data-dir", str(tmp_path), "serve"])
    assert seen["trust_local"] is True


def test_trust_local_flag_is_still_accepted_and_no_trust_local_disables(tmp_path, monkeypatch):
    monkeypatch.delenv("HIVEMIND_TRUST_LOCAL", raising=False)
    seen = spy_create_app(monkeypatch)
    initialize(tmp_path)

    run_cli(monkeypatch, ["--data-dir", str(tmp_path), "serve", "--trust-local"])
    assert seen["trust_local"] is True

    seen.clear()
    run_cli(monkeypatch, ["--data-dir", str(tmp_path), "serve", "--no-trust-local"])
    assert seen["trust_local"] is False


def test_env_opt_out_and_backcompat_truthy(tmp_path, monkeypatch):
    seen = spy_create_app(monkeypatch)
    initialize(tmp_path)

    for value in ("0", "false", "FALSE", "no", "off"):
        seen.clear()
        monkeypatch.setenv("HIVEMIND_TRUST_LOCAL", value)
        run_cli(monkeypatch, ["--data-dir", str(tmp_path), "serve"])
        assert seen["trust_local"] is False, value

    for value in ("1", "true", "TRUE", "yes", "on"):
        seen.clear()
        monkeypatch.setenv("HIVEMIND_TRUST_LOCAL", value)
        run_cli(monkeypatch, ["--data-dir", str(tmp_path), "serve"])
        assert seen["trust_local"] is True, value


def test_explicit_cli_flag_wins_over_env(tmp_path, monkeypatch):
    seen = spy_create_app(monkeypatch)
    initialize(tmp_path)

    monkeypatch.setenv("HIVEMIND_TRUST_LOCAL", "0")
    run_cli(monkeypatch, ["--data-dir", str(tmp_path), "serve", "--trust-local"])
    assert seen["trust_local"] is True

    seen.clear()
    monkeypatch.setenv("HIVEMIND_TRUST_LOCAL", "1")
    run_cli(monkeypatch, ["--data-dir", str(tmp_path), "serve", "--no-trust-local"])
    assert seen["trust_local"] is False


def test_unrecognized_env_value_fails_closed(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("HIVEMIND_TRUST_LOCAL", "maybe")
    seen = spy_create_app(monkeypatch)
    initialize(tmp_path)
    run_cli(monkeypatch, ["--data-dir", str(tmp_path), "serve"])
    assert seen["trust_local"] is False
    assert "unrecognized HIVEMIND_TRUST_LOCAL" in capsys.readouterr().err


def test_non_loopback_bind_with_trust_on_warns(tmp_path, monkeypatch, capsys):
    monkeypatch.delenv("HIVEMIND_TRUST_LOCAL", raising=False)
    spy_create_app(monkeypatch)
    initialize(tmp_path)
    run_cli(monkeypatch, ["--data-dir", str(tmp_path), "serve", "--host", "0.0.0.0"])
    err = capsys.readouterr().err
    assert "WARNING" in err
    assert "non-loopback host '0.0.0.0'" in err
    assert "--no-trust-local" in err
    assert "HIVEMIND_TRUST_LOCAL=0" in err


def test_loopback_bind_with_trust_on_does_not_warn(tmp_path, monkeypatch, capsys):
    monkeypatch.delenv("HIVEMIND_TRUST_LOCAL", raising=False)
    spy_create_app(monkeypatch)
    initialize(tmp_path)
    run_cli(monkeypatch, ["--data-dir", str(tmp_path), "serve"])
    assert "WARNING" not in capsys.readouterr().err
