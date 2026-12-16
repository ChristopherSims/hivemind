#!/usr/bin/env python3
"""Build the dashboard if it is stale, then serve it. One command.

    .\\.venv\\Scripts\\python.exe scripts\\serve_ui.py
    .\\.venv\\Scripts\\python.exe scripts\\serve_ui.py --port 8800 --no-open

Why this exists: `hivemind serve --enable-ui` serves `dashboard/dist`, and nothing in the
repo rebuilds it. A source edit with no `npm run build` therefore serves the PREVIOUS
bundle, which looks fine and is not what you just wrote. That has already produced one
green-looking test run against the wrong bytes, so the rebuild is not optional here -- it is
the whole point. The build is skipped only when `dist` is provably newer than every source
file, and `--rebuild` overrides even that.

This is a developer tool for a source checkout. It runs the working tree, not an installed
copy: `PYTHONPATH` is pointed at the repo root so `python -m hivemind` resolves here.
"""
from __future__ import annotations

import argparse
import html
import json
import os
import shutil
import subprocess
import sys
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DASHBOARD = ROOT / "dashboard"
DIST = DASHBOARD / "dist"

# Anything that can change the bundle. `node_modules` and `dist` are deliberately absent:
# they are outputs, and including them would make every build look stale.
SOURCE_GLOBS = ("src/**/*", "index.html", "workfloor.html", "vite.config.*", "tsconfig*.json",
                "package.json", "package-lock.json")


def source_files() -> list[Path]:
    files: list[Path] = []
    for pattern in SOURCE_GLOBS:
        files.extend(path for path in DASHBOARD.glob(pattern) if path.is_file())
    return files


def dist_artifacts() -> list[Path]:
    return [path for path in DIST.rglob("*") if path.is_file()] if DIST.is_dir() else []


def needs_build() -> tuple[bool, str]:
    """Whether `dist` must be rebuilt, and why. Pure enough to test without node."""
    artifacts = dist_artifacts()
    if not artifacts:
        return True, "dashboard/dist is missing"
    sources = source_files()
    if not sources:
        return True, "no dashboard sources found (is dashboard/ present?)"
    newest_source = max(sources, key=lambda path: path.stat().st_mtime)
    oldest_artifact = min(artifacts, key=lambda path: path.stat().st_mtime)
    if newest_source.stat().st_mtime > oldest_artifact.stat().st_mtime:
        return True, f"{newest_source.relative_to(ROOT)} is newer than the built bundle"
    return False, "dashboard/dist is newer than every source file"


def run(command: list[str], cwd: Path) -> None:
    print(f"+ {' '.join(command)}", flush=True)
    subprocess.run(command, cwd=cwd, check=True)


def owner_token(directory: Path) -> str:
    """The owner credential from `<data-dir>/owner.json`, or "" when it cannot be read.

    This file is the same secret `hivemind serve` expects you to paste. The dev script reads
    it so the credential can be delivered by the page instead of typed; it is never logged,
    never written anywhere, and never leaves this machine.
    """
    try:
        payload = json.loads((directory / "owner.json").read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        print(f"Could not read the owner credential ({error}); run without --auto-login.",
              file=sys.stderr)
        return ""
    token = payload.get("token")
    return token.strip() if isinstance(token, str) else ""


BOOTSTRAP_GLOBAL = "__HIVEMIND_BOOTSTRAP_TOKEN__"
BOOTSTRAP_META = "hivemind-bootstrap-credential"


class InjectCredential:
    """Adds the owner credential to the dashboard's own pages as they are served.

    Why a middleware and not a cookie or a logged-in API: the dashboard's rule is that the
    credential is never persisted -- not in localStorage, sessionStorage, a cookie, or the
    URL -- and the server has exactly one authorization path. Injecting it into the page the
    dev script serves keeps both: same credential, same Authorization header, delivered once
    per page load, nothing stored.

    It is delivered as a META tag, not a script: the app sends `script-src 'self'`, so an
    inline <script> is present in the DOM and never executes. That failure is silent -- the
    login screen just stays -- which is exactly the kind of thing this repo refuses to do
    (relaxing the CSP would have "fixed" it).

    The page is only ever served on 127.0.0.1 by this script. Anything that can load it can
    read the owner token, which is why this is opt-in and loudly announced.
    """

    def __init__(self, app, token: str):
        self.app = app
        self.token = token
        self.tag = (f'<meta name="{BOOTSTRAP_META}" '
                    f'content="{html.escape(token, quote=True)}">').encode()

    @staticmethod
    def _is_document(scope) -> bool:
        # Only the HTML documents that run the app: the single-page shell at "/", every deep
        # link the SPA owns (/projects/...) and the standalone Workfloor (/workfloor/...).
        # Deep links matter because reloading or reopening a project view boots the shell in
        # place; without the credential there a missing or expired session cookie would leave
        # the login screen. JSON, /docs and static assets are passed through untouched: a
        # rewritten Content-Length on a binary response corrupts it.
        path = scope.get("path") or ""
        return (path == "/" or path.startswith(("/projects/", "/workfloor/"))) and \
            scope.get("method") in ("GET", "HEAD")

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not self._is_document(scope):
            await self.app(scope, receive, send)
            return
        start: dict | None = None
        body = bytearray()
        async for message in _collect(self.app, scope, receive):
            if message["type"] == "http.response.start":
                start = dict(message)
            elif message["type"] == "http.response.body":
                body.extend(message.get("body", b""))
        if start is None:
            return
        headers = [(name, value) for name, value in start["headers"]
                   if name.lower() not in (b"content-length", b"content-encoding")]
        rewritten = self._inject(bytes(body)) if b"text/html" in dict(start["headers"]).get(
            b"content-type", b"") else bytes(body)
        headers.append((b"content-length", str(len(rewritten)).encode()))
        start["headers"] = headers
        await send(start)
        await send({"type": "http.response.body", "body": rewritten})

    def _inject(self, body: bytes) -> bytes:
        marker = b"</head>"
        if marker in body:
            return body.replace(marker, self.tag + marker, 1)
        # No head to hang it from: put it first, so the app still finds it either way.
        return self.tag + body


async def _collect(app, scope, receive):
    """Replays the wrapped app's messages; the caller needs them buffered to rewrite them."""
    messages = []

    async def send(message):
        messages.append(message)

    await app(scope, receive, send)
    for message in messages:
        yield message


MINIMUM_NPM = 7  # lockfileVersion 2+; npm older than this cannot read a modern lockfile


def npm_version_problem(version: str) -> str | None:
    """Why this npm cannot build this project, or None when it can.

    This is only about reading the lockfile. The hazard that actually bit during
    development is different and is handled where the install happens: `npm ci` deletes
    node_modules BEFORE it installs, so if the install then fails -- a locked file, no
    network, the wrong registry -- the tree is left with no dependencies at all and every
    later build fails on a module that was present a minute ago. That is why the install
    runs only when node_modules is absent and its failure is reported as the install's.
    """
    major = version.strip().split(".", 1)[0]
    if not major.isdigit():
        return f"cannot read npm version {version!r}"
    if int(major) < MINIMUM_NPM:
        return (f"npm {version} is too old for this lockfile "
                f"(needs {MINIMUM_NPM}+); put a current Node.js on PATH")
    return None


def npm_command(*args: str) -> list[str] | None:
    """`npm run ...` as an executable command line, or None when npm is missing.

    On Windows npm is `npm.cmd`, and CreateProcess cannot execute a batch file directly --
    calling it with `shell=False` raises WinError 2 even though `where npm` finds it. Going
    through the command interpreter is the documented way to run a batch shim.
    """
    npm = shutil.which("npm")
    if npm is None:
        return None
    if os.name == "nt" and npm.lower().endswith((".cmd", ".bat")):
        return [os.environ.get("COMSPEC", "cmd.exe"), "/c", npm, *args]
    return [npm, *args]


def seed_example_workspace(directory: Path) -> None:
    """Seed the example workspace on a fresh dev store unless ``HIVEMIND_EXAMPLE=0``.

    Runs before the server starts. Only a fresh store (freshly initialized: one project, no
    agents or other non-board rows, no demo marker) is seeded, so an existing dev store with
    real agents is never modified. The seed is idempotent, so a second start adds nothing. Any
    failure is reported as a warning and never blocks serving.
    """
    if os.environ.get("HIVEMIND_EXAMPLE", "1") == "0":
        return
    try:
        from hivemind.example_workspace import is_fresh_store, seed_example
        from hivemind.storage import Store
        store = Store(directory)
        try:
            if not is_fresh_store(store):
                print("Workspace is not a fresh dev store; leaving it unchanged.", flush=True)
                return
        finally:
            store.close()
        summary = seed_example(directory)
        if summary.get("seeded"):
            print(f"Seeded the example workspace ({summary.get('agents', 0)} demo agents). "
                  "Every seeded row is marked demo: true.", flush=True)
        else:
            print("Example workspace already seeded; leaving it unchanged.", flush=True)
    except Exception as error:
        print(f"Could not seed the example workspace "
              f"({type(error).__name__}: {error}); continuing without it.", file=sys.stderr)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Build the dashboard when it is stale, then serve it with the UI enabled.")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--data-dir", default=".hivemind-data",
                        help="Workspace directory (default: .hivemind-data)")
    parser.add_argument("--no-open", action="store_true", help="Do not open a browser")
    parser.add_argument("--no-build", action="store_true",
                        help="Serve whatever is in dashboard/dist, stale or not")
    parser.add_argument("--rebuild", action="store_true", help="Build even if dist looks fresh")
    parser.add_argument("--embeddings", action="store_true",
                        help="Load the semantic encoder (slower start, needs the model)")
    parser.add_argument("--agent-integrations", help="Private operator integration JSON")
    parser.add_argument("--no-auto-login", action="store_true",
                        help="Serve the login screen instead of signing in with the owner "
                             "credential from owner.json")
    args = parser.parse_args(argv)

    directory = (ROOT / args.data_dir).resolve()
    if not (directory / "owner.json").exists():
        print(f"No workspace at {directory}.\n"
              f"Create one first (this writes a credential file; it is not done for you):\n\n"
              f"  {sys.executable} -m hivemind --data-dir {args.data_dir} init\n",
              file=sys.stderr)
        return 2

    if not args.no_build:
        stale, reason = needs_build()
        if args.rebuild or stale:
            install = npm_command("--version")
            if install is None:
                print("npm is not on PATH; install Node.js 22+ or pass --no-build.", file=sys.stderr)
                return 2
            version = subprocess.run(install, cwd=DASHBOARD, capture_output=True, text=True,
                                     check=False).stdout
            problem = npm_version_problem(version or "")
            if problem:
                print(problem, file=sys.stderr)
                return 2
            if not (DASHBOARD / "node_modules").is_dir():
                # npm ci is exact and reproducible; it requires the lockfile, which is committed.
                run(npm_command("ci") or [], DASHBOARD)
            print(f"Building the dashboard: {reason}", flush=True)
            run(npm_command("run", "build") or [], DASHBOARD)
        else:
            print(f"Skipping the build: {reason}", flush=True)

    token = "" if args.no_auto_login else owner_token(directory)
    if token:
        print("Auto-login is ON: the owner credential is embedded in the page served on "
              "127.0.0.1, so anything that can load it can read it.\n"
              "Pass --no-auto-login to be asked for the credential instead.", flush=True)
    elif not args.no_auto_login:
        print("No usable owner credential; the login screen will ask for one.", file=sys.stderr)

    # The checkout wins over an installed copy: this is a tool for iterating on the source.
    # sys.path is edited rather than PYTHONPATH because the import has to happen in this
    # process -- the injection middleware wraps the app object, which a child could not hand
    # back. An inherited PYTHONPATH is ignored on purpose: one from an unrelated venv puts
    # its site-packages first and imports a pydantic built for another interpreter.
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))
    os.environ.setdefault("HF_HOME", str(directory / "models"))

    # The dev dashboard looks alive out of the box: a clearly-labelled demo roster is seeded
    # into the workspace unless HIVEMIND_EXAMPLE=0 (see seed_example_workspace above).
    seed_example_workspace(directory)

    from hivemind.api import create_app
    from hivemind.indexes import Gemma
    from hivemind.model_wiring import integration_options

    options = integration_options(args.agent_integrations) if args.agent_integrations else None
    encoder = Gemma() if args.embeddings else None
    app = create_app(directory, encoder, capability_options=options, enable_ui=True)
    if token:
        app = InjectCredential(app, token)
    if not args.no_open:
        webbrowser.open(f"http://127.0.0.1:{args.port}/")
    print(f"Serving http://127.0.0.1:{args.port}/ (Ctrl+C to stop)", flush=True)
    from hivemind.serving import serve
    serve(app, host="127.0.0.1", port=args.port, log_level="info")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
