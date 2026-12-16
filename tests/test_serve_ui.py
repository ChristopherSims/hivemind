"""The build decision behind scripts/serve_ui.py, tested without node.

The rule that matters: a bundle older than any source file is stale, because serving it
means serving code nobody just wrote. These tests pin the comparison rather than the
implementation that performs it.
"""
import asyncio
import importlib.util
import os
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
    write(module.DIST / "assets" / "index.js", mtime=3_000)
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


class Response:
    """A minimal ASGI app that answers with one body, so the middleware can be driven
    without a socket."""

    def __init__(self, body: bytes, content_type: bytes = b"text/html; charset=utf-8"):
        self.body = body
        self.content_type = content_type

    async def __call__(self, scope, receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": [
            (b"content-type", self.content_type),
            (b"content-length", str(len(self.body)).encode()),
        ]})
        await send({"type": "http.response.body", "body": self.body})


def drive(app, path: str = "/") -> tuple[dict, bytes]:
    sent: list[dict] = []

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        sent.append(message)

    asyncio.run(app({"type": "http", "path": path, "method": "GET", "headers": []},
                    receive, send))
    start = next(message for message in sent if message["type"] == "http.response.start")
    body = b"".join(message.get("body", b"") for message in sent
                    if message["type"] == "http.response.body")
    return start, body


def test_the_credential_is_injected_into_the_shell(module):
    page = b"<!doctype html><html><head><title>Hivemind</title></head><body></body></html>"
    start, body = drive(module.InjectCredential(Response(page), "owner-token-value"))
    assert b'<meta name="hivemind-bootstrap-credential" content="owner-token-value">' in body
    assert body.index(b"hivemind-bootstrap-credential") < body.index(b"</head>")
    # No script: the app sends `script-src 'self'`, so an inline one would never execute and
    # the gate would simply stay -- a silent failure.
    assert b"<script" not in body
    # The length the browser is told must be the length it receives, or the page truncates.
    assert dict(start["headers"])[b"content-length"] == str(len(body)).encode()
    assert dict(start["headers"])[b"content-type"].startswith(b"text/html")


def test_json_and_other_paths_are_passed_through(module):
    payload = b'{"csrf_token": "not-a-page"}'
    app = module.InjectCredential(Response(payload, b"application/json"), "owner-token-value")
    for path in ("/v1/session", "/", "/projects/proj-1/workfloor",
                 "/v1/projects/proj-1/workfloor-messages"):
        start, body = drive(app, path)
        assert body == payload
        assert dict(start["headers"])[b"content-length"] == str(len(payload)).encode()


def test_the_credential_is_injected_into_every_shell_deep_link(module):
    # A reload or bookmark on a project view boots the SPA shell at that path; the dev
    # auto-login must be present there too, not only on "/" and the standalone Workfloor.
    page = b"<!doctype html><html><head><title>Hivemind</title></head><body></body></html>"
    app = module.InjectCredential(Response(page), "owner-token-value")
    for path in ("/", "/projects/proj-1/board", "/projects/proj-1/workfloor",
                 "/projects/proj-1/agents/agent-1", "/projects/proj-1/runs/run-1",
                 "/workfloor/proj-1"):
        _, body = drive(app, path)
        assert b'<meta name="hivemind-bootstrap-credential" content="owner-token-value">' in body, path
    for path in ("/docs", "/openapi.json", "/assets/main-abc123.js"):
        _, body = drive(app, path)
        assert b"hivemind-bootstrap-credential" not in body, path


def test_the_credential_cannot_escape_its_attribute(module):
    # The value comes from a local file, but a quote or a bracket in it must not be able to
    # end the attribute and become markup.
    page = b"<html><head></head></html>"
    _, body = drive(module.InjectCredential(Response(page), 'a"b<c>d&e'))
    assert b'content="a&quot;b&lt;c&gt;d&amp;e"' in body
    assert b'a"b<c>' not in body


def test_a_page_without_a_head_still_gets_the_credential(module):
    _, body = drive(module.InjectCredential(Response(b"<html><body>x</body></html>"), "t"))
    assert body.startswith(b"<meta name=")
