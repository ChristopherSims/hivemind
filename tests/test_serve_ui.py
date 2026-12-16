"""The dev-server script `scripts/serve_ui.py`, tested without node or a socket.

Two rules matter here. The bundle-staleness comparison: a bundle older than any source file
is stale, because serving it means serving code nobody just wrote. And the login-free dev
loop: the script asks the app for `trust_local=True` (loopback clients open a session with
no token) and never embeds an owner credential in the served page; `--no-auto-login` turns
that off so the login screen is shown. `owner.json` still gates startup as the
"workspace is initialized" check.
"""
import importlib.util
import os
import sys
import types
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "serve_ui.py"


@pytest.fixture
def module(tmp_path, monkeypatch):
    spec = importlib.util.spec_from_file_location("serve_ui_under_test", SCRIPT)
    loaded = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    monkeypatch.setattr(loaded, "DASHBOARD", tmp_path)
    monkeypatch.setattr(loaded, "DIST", tmp_path / "dist")
    monkeypatch.setattr(loaded, "ROOT", tmp_path)
    # main() inserts ROOT into sys.path; keep that local to the test and restore the list.
    monkeypatch.setattr(sys, "path", list(sys.path))
    monkeypatch.setenv("HF_HOME", os.environ.get("HF_HOME", str(tmp_path / "models")))
    return loaded


def write(path: Path, text: str = "x", mtime: float | None = None) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    if mtime is not None:
        os.utime(path, (mtime, mtime))
    return path


def test_missing_bundle_must_be_built(module):
    write(module.DASHBOARD / "src" / "main.tsx")
    assert module.needs_build() == (True, "dashboard/dist is missing")


def test_bundle_older_than_a_source_file_is_stale(module):
    write(module.DIST / "assets" / "index.js", mtime=1_000)
    write(module.DASHBOARD / "src" / "main.tsx", mtime=2_000)
    stale, reason = module.needs_build()
    assert stale is True
    assert "newer than the built bundle" in reason


def test_bundle_newer_than_every_source_is_fresh(module):
    write(module.DASHBOARD / "src" / "main.tsx", mtime=1_000)
    write(module.DIST / "assets" / "index.js", mtime=2_000)
    assert module.needs_build() == (False, "dashboard/dist is newer than every source file")


def test_a_stale_asset_is_enough_to_rebuild(module):
    # The bundle as a whole is only as new as its OLDEST artifact: a half-written build must
    # not pass for a complete one.
    write(module.DIST / "index.html", mtime=500)
    write(module.DIST / "assets" / "index.js", mtime=2_000)
    write(module.DASHBOARD / "src" / "main.tsx", mtime=1_000)
    stale, _ = module.needs_build()
    assert stale is True


def test_node_modules_and_dist_are_not_sources(module):
    # Otherwise every build invalidates itself: the outputs would be newer than nothing but
    # would still be counted as inputs on the next run.
    write(module.DASHBOARD / "src" / "main.tsx", mtime=1_000)
    write(module.DIST / "assets" / "index.js", mtime=2_000)
    write(module.DASHBOARD / "node_modules" / "vite" / "index.js", mtime=9_000)
    stale, _ = module.needs_build()
    assert stale is False


def test_the_npm_guard_rejects_what_cannot_read_the_lockfile(module):
    assert module.npm_version_problem("6.14.18") is not None
    assert module.npm_version_problem("7.0.0") is None
    assert module.npm_version_problem("10.9.2") is None
    # A shim that prints nothing usable must fail closed rather than build blindly.
    assert module.npm_version_problem("") is not None
    assert module.npm_version_problem("not-a-version") is not None


def test_windows_runs_npm_through_the_command_interpreter(module, monkeypatch):
    # A .cmd cannot be executed by CreateProcess directly: npm would raise WinError 2 even
    # though `where npm` finds it.
    monkeypatch.setattr(module.shutil, "which", lambda _: r"C:\node\npm.CMD")
    monkeypatch.setattr(module.os, "name", "nt")
    command = module.npm_command("run", "build")
    assert command is not None
    assert command[1] == "/c"
    assert command[2].endswith("npm.CMD")
    assert command[3:] == ["run", "build"]


def test_missing_npm_is_reported_not_crashed(module, monkeypatch):
    monkeypatch.setattr(module.shutil, "which", lambda _: None)
    assert module.npm_command("run", "build") is None


def prepare_main(module, tmp_path, monkeypatch, initialized: bool = True):
    """Stub the heavy hivemind imports of `main` and record what it passes where."""
    data_dir = tmp_path / ".hivemind-data"
    data_dir.mkdir(parents=True, exist_ok=True)
    if initialized:
        (data_dir / "owner.json").write_text('{"token": "owner-token"}', encoding="utf-8")

    sentinel = object()
    calls: dict = {}
    api = types.ModuleType("hivemind.api")

    def create_app(*args, **kwargs):
        calls["create_app"] = (args, kwargs)
        return sentinel

    api.create_app = create_app  # type: ignore[attr-defined]
    indexes = types.ModuleType("hivemind.indexes")
    indexes.Gemma = lambda: "encoder"  # type: ignore[attr-defined]
    wiring = types.ModuleType("hivemind.model_wiring")
    wiring.integration_options = lambda value: {"options": value}  # type: ignore[attr-defined]
    serving = types.ModuleType("hivemind.serving")

    def serve(app, **kwargs):
        calls["serve"] = (app, kwargs)

    serving.serve = serve  # type: ignore[attr-defined]
    for name, fake in (("hivemind.api", api), ("hivemind.indexes", indexes),
                       ("hivemind.model_wiring", wiring), ("hivemind.serving", serving)):
        monkeypatch.setitem(sys.modules, name, fake)

    seeded: list[Path] = []
    monkeypatch.setattr(module, "seed_example_workspace", lambda directory: seeded.append(directory))
    return data_dir, sentinel, calls, seeded


def test_default_uses_trust_local_and_never_wraps_the_app(module, tmp_path, monkeypatch, capsys):
    data_dir, sentinel, calls, seeded = prepare_main(module, tmp_path, monkeypatch)

    assert module.main(["--no-open", "--no-build", "--port", "8793"]) == 0

    args, kwargs = calls["create_app"]
    assert args[0] == data_dir
    assert args[1] is None
    assert kwargs["enable_ui"] is True
    assert kwargs["trust_local"] is True
    # The served app is exactly what create_app returned: no injection middleware in front.
    app, serve_kwargs = calls["serve"]
    assert app is sentinel
    assert serve_kwargs == {"host": "127.0.0.1", "port": 8793, "log_level": "info"}
    assert seeded == [data_dir]
    out = capsys.readouterr().out
    assert "trust-local" in out
    assert "no credential is embedded in the page" in out
    assert "--no-auto-login" in out


def test_no_auto_login_turns_trust_local_off(module, tmp_path, monkeypatch, capsys):
    _, _, calls, _ = prepare_main(module, tmp_path, monkeypatch)

    assert module.main(["--no-open", "--no-build", "--no-auto-login"]) == 0

    assert calls["create_app"][1]["trust_local"] is False
    out = capsys.readouterr().out
    assert "Auto-login is OFF" in out
    assert "login screen" in out


def test_missing_owner_json_still_blocks_startup(module, tmp_path, monkeypatch, capsys):
    # owner.json is the "workspace is initialized" guard, independent of how login works.
    _, _, calls, seeded = prepare_main(module, tmp_path, monkeypatch, initialized=False)

    assert module.main(["--no-open", "--no-build"]) == 2

    assert "create_app" not in calls
    assert "serve" not in calls
    assert seeded == []
    assert "init" in capsys.readouterr().err


def test_script_contains_no_meta_credential_injection(module):
    source = SCRIPT.read_text(encoding="utf-8")
    for needle in ("InjectCredential", "hivemind-bootstrap-credential",
                   "__HIVEMIND_BOOTSTRAP_TOKEN__", "owner_token", "BOOTSTRAP_META",
                   "BOOTSTRAP_GLOBAL", "_collect"):
        assert needle not in source, needle
