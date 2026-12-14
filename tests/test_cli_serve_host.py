"""`serve` must be able to bind a routable address, or nothing outside the process can reach it.

The default stays loopback: a container passes --host 0.0.0.0 explicitly, and a developer who
forgets does not accidentally publish a service on the LAN.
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


def test_local_trust_off_by_default_and_reachable_from_the_flag(tmp_path, monkeypatch):
    """The flag has to reach create_app, and its absence has to mean what it says."""
    import hivemind.api as api_module

    seen = {}
    real = api_module.create_app

    def spy(directory, encoder=None, **kwargs):
        seen.update(kwargs)
        return real(directory, encoder, **kwargs)

    monkeypatch.setattr(api_module, "create_app", spy)
    monkeypatch.setattr(cli, "create_app", spy, raising=False)
    monkeypatch.delenv("HIVEMIND_TRUST_LOCAL", raising=False)
    initialize(tmp_path)

    run_cli(monkeypatch, ["--data-dir", str(tmp_path), "serve"])
    assert seen["trust_local"] is False

    seen.clear()
    run_cli(monkeypatch, ["--data-dir", str(tmp_path), "serve", "--trust-local"])
    assert seen["trust_local"] is True

    seen.clear()
    monkeypatch.setenv("HIVEMIND_TRUST_LOCAL", "1")
    run_cli(monkeypatch, ["--data-dir", str(tmp_path), "serve"])
    assert seen["trust_local"] is True
