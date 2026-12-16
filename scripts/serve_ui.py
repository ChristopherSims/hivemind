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
                        help="Do not trust loopback clients (trust_local=False): require the "
                             "login screen and a credential")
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

    trust_local = not args.no_auto_login
    if trust_local:
        print("Auto-login is ON (trust-local): loopback clients on 127.0.0.1 can open a "
              "session without a token; no credential is embedded in the page.\n"
              "Pass --no-auto-login to require the login screen.", flush=True)
    else:
        print("Auto-login is OFF: the login screen will ask for the owner credential.",
              flush=True)

    # The checkout wins over an installed copy: this is a tool for iterating on the source.
    # sys.path is edited rather than PYTHONPATH because the import has to happen in this
    # process -- the serving loop runs here, not in a child. An inherited PYTHONPATH is
    # ignored on purpose: one from an unrelated venv puts its site-packages first and
    # imports a pydantic built for another interpreter.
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
    app = create_app(directory, encoder, capability_options=options, enable_ui=True,
                     trust_local=trust_local)
    if not args.no_open:
        webbrowser.open(f"http://127.0.0.1:{args.port}/")
    print(f"Serving http://127.0.0.1:{args.port}/ (Ctrl+C to stop)", flush=True)
    from hivemind.serving import serve
    serve(app, host="127.0.0.1", port=args.port, log_level="info")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
