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
