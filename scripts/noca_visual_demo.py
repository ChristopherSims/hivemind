#!/usr/bin/env python3
"""NOCA live-screens visual demo: seed -> Hivemind server -> NOCA container -> UI screenshots.

One command for the whole loopback demo:

    ./.venv/Scripts/python.exe scripts/noca_visual_demo.py up --fresh
    ./.venv/Scripts/python.exe scripts/noca_visual_demo.py down

`up` does, in order:
  1. initializes a scratch Hivemind store under `.hermes/noca-visual/data` and seeds
     8 NOCA agents (zone `NOCA`, runtime `noca`) with running tasks, progress, agent
     principals and runs through the ordinary HTTP API;
  2. writes `.hermes/noca-visual/agents.json` (private, 0600) for the container bridge;
  3. starts `scripts/serve_ui.py --no-build --port <port>` (loopback trust-local
     auto-login, so the dashboard opens without a token);
  4. creates and starts the `hivemind-noca` container from `ghcr.io/nvidia/noca:latest`
     with `scripts/noca_agent_bridge.py` copied in; the container renders frames with
     the image's own Pillow and PUTs them to the real `agent_screens` route;
  5. waits for 8 screens and a sha change (frames are really refreshing);
  6. runs `node scripts/noca_visual_test.mjs` to capture Playwright screenshots of the
     Workfloor screens wall, station panel and main-shell Agent screens tab.

The server and the NOCA container are left running for manual review; `down` stops both.
This is a visual-test harness: frames are rendered by the NOCA container image, not
captured from `noca task view` on a target VM (that needs a linked Lite sandbox).
"""
from __future__ import annotations

import argparse
import json
import os
import secrets
import shutil
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

AGENT_COUNT = 8
# Normal agent names, roles and task names in the style of the Example workspace.
NAMES = ("Ada", "Bram", "Cleo", "Dax", "Elin", "Fay", "Gus", "Hana")
ROLES = ("Backend Engineer", "Frontend Engineer", "Platform Engineer", "Test Engineer",
         "Release Manager", "Data Engineer", "Security Reviewer", "Technical Writer")
SCENES = ("terminal", "design", "browser", "terminal", "latex", "browser", "latex", "latex")
ACCENTS = ((56, 189, 248), (52, 211, 153), (251, 191, 36), (244, 114, 182),
           (167, 139, 250), (251, 146, 60), (34, 211, 238), (163, 230, 53))
TASKS = (
    ("Token rotation endpoint",
     "Add the token rotation endpoint with replay protection and tests."),
    ("Workfloor tab layout",
     "Keep the station grid readable on desktop, tablet and phone."),
    ("Triage flaky CI phone pairing test",
     "Rerun the failing phone pairing test and fix the stale fixture."),
    ("Harden attachment sniffing",
     "Check that image sniffing rejects mismatched media types."),
    ("Document memory review labels",
     "Document the memory review labels and evidence links."),
    ("Backfill demo release metrics",
     "Refresh the demo release metrics before the cut."),
    ("Review phone pairing threat model",
     "Walk the phone pairing threat model and record findings."),
    ("Publish release notes draft",
     "Draft release notes with rollback steps and checks."),
)
PROGRESSS = (12, 24, 33, 45, 57, 66, 76, 85)
SUMMARIES = (
    "Implementing the rotation endpoint; replay tests running",
    "Adjusting the station grid layout across breakpoints",
    "Rerunning the phone pairing CI test",
    "Checking attachment sniffing edge cases",
    "Updating the memory review label docs",
    "Refreshing the release metrics table",
    "Reviewing the phone pairing threat model",
    "Drafting release notes and rollback steps",
)


def log(message: str) -> None:
    print(f"[noca-demo] {message}", flush=True)


def http_json(url: str, token: str | None = None, method: str = "GET", body: dict | None = None,
              timeout: float = 10.0):
    data = None if body is None else json.dumps(body).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    request = urllib.request.Request(url, data=data, method=method, headers=headers)
    with urllib.request.urlopen(request, timeout=timeout) as response:
        raw = response.read()
    return json.loads(raw) if raw else {}


def wait_http(url: str, timeout: float = 45.0, token: str | None = None) -> None:
    deadline = time.time() + timeout
    last = ""
    while time.time() < deadline:
        try:
            http_json(url, token=token, timeout=3.0)
            return
        except Exception as error:  # noqa: BLE001 - polling startup
            last = f"{type(error).__name__}: {error}"
            time.sleep(0.5)
    raise RuntimeError(f"Timed out waiting for {url} ({last})")


def seed(directory: Path, workdir: Path, count: int) -> dict:
    from fastapi.testclient import TestClient

    from hivemind.api import create_app, hash_token
    from hivemind.cli import initialize
    from hivemind.storage import uid

    directory.mkdir(parents=True, exist_ok=True)
    owner_path = directory / "owner.json"
    if not owner_path.exists():
        initialize(directory, "NOCA live screens")
    owner = json.loads(owner_path.read_text(encoding="utf-8"))
    project_id = owner["project_id"]
    app = create_app(directory, workers=False, enable_ui=False)

    def call(client, method, path, body=None, token=None, key=None):
        response = client.request(method, "/v1/" + path, json=body, headers={
            "Authorization": "Bearer " + (token or owner["token"]),
            "Idempotency-Key": key or uid("key")})
        if not 200 <= response.status_code < 300:
            raise RuntimeError(f"{method} {path} -> {response.status_code}: {response.text[:400]}")
        payload = response.json()
        return payload.get("data", payload)

    entries = []
    with TestClient(app) as client:
        store = app.state.store
        for index in range(1, count + 1):
            name = NAMES[(index - 1) % len(NAMES)]
            role = ROLES[(index - 1) % len(ROLES)]
            title, description = TASKS[(index - 1) % len(TASKS)]
            scene = SCENES[(index - 1) % len(SCENES)]
            agent = call(client, "POST", "agents", {
                "project_id": project_id, "display_name": name,
                "description": f"{role} · NOCA computer-use agent for the task queue",
                "runtime": "noca", "supported_actions": ["pause", "cancel"], "zone": "NOCA"})
            task = call(client, "POST", "tasks", {
                "project_id": project_id, "title": title, "description": description})
            run = call(client, "POST", "runs", {
                "project_id": project_id, "agent_id": agent["id"], "task_id": task["id"],
                "purpose": "task_worker", "runtime": "noca"})
            token = secrets.token_urlsafe(32)
            with store.transaction():
                store.db.execute(
                    "INSERT INTO principals VALUES(?,?,?,?,?,?,?)",
                    (uid("principal"), hash_token(token), "agent", project_id, agent["id"], 0, 1))
            progress = PROGRESSS[(index - 1) % len(PROGRESSS)]
            started = call(client, "POST", f"tasks/{task['id']}:start", {
                "expected_revision": task["revision"], "run_id": run["id"]}, token=token)
            call(client, "POST", f"tasks/{task['id']}:checkpoint", {
                "expected_revision": started["revision"], "run_id": run["id"],
                "execution_id": started["execution"]["id"], "checkpoint_id": uid("checkpoint"),
                "status": "running", "progress": progress,
                "summary": SUMMARIES[(index - 1) % len(SUMMARIES)]}, token=token)
            call(client, "POST", f"runs/{run['id']}/heartbeat", {}, token=token)
            entries.append({
                "name": name, "agent_id": agent["id"], "task_id": task["id"],
                "run_id": run["id"], "token": token, "target": f"noca-{index}", "title": title,
                "scene": scene, "progress": progress, "accent": list(ACCENTS[(index - 1) % len(ACCENTS)])})

    agents_file = workdir / "agents.json"
    agents_file.parent.mkdir(parents=True, exist_ok=True)
    payload = {"project_id": project_id, "agents": entries}
    fd = os.open(agents_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, indent=2)
    meta = {"project_id": project_id, "project_title": "NOCA live screens",
            "agents": [{key: entry[key] for key in
                        ("name", "agent_id", "run_id", "task_id", "target", "title")}
                       for entry in entries]}
    (workdir / "run.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    log(f"seeded {len(entries)} NOCA agents in {directory}")
    return owner


def server_ready(port: int) -> bool:
    try:
        http_json(f"http://127.0.0.1:{port}/healthz", timeout=2.0)
        return True
    except Exception:  # noqa: BLE001
        return False


def start_server(directory: Path, workdir: Path, port: int) -> str:
    url = f"http://127.0.0.1:{port}"
    if server_ready(port):
        log(f"reusing server already listening on {url}")
        return url
    env = os.environ.copy()
    env.pop("PYTHONPATH", None)
    env.pop("VIRTUAL_ENV", None)
    env["HIVEMIND_EXAMPLE"] = "0"
    log_file = open(workdir / "server.log", "ab")
    flags = 0
    if os.name == "nt":
        flags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0) | getattr(subprocess, "DETACHED_PROCESS", 0)
    process = subprocess.Popen(
        [sys.executable, str(ROOT / "scripts" / "serve_ui.py"), "--no-build", "--no-open",
         "--port", str(port), "--data-dir", str(directory)],
        cwd=str(ROOT), env=env, stdout=log_file, stderr=subprocess.STDOUT,
        stdin=subprocess.DEVNULL, creationflags=flags, start_new_session=(os.name != "nt"))
    (workdir / "server.pid").write_text(str(process.pid), encoding="utf-8")
    try:
        wait_http(f"{url}/healthz", timeout=60.0)
    except Exception as error:
        log_file.flush()
        tail = (workdir / "server.log").read_text(encoding="utf-8", errors="replace")[-1500:]
        raise RuntimeError(f"server failed to start (pid {process.pid}):\n{tail}") from error
    log(f"server listening on {url} (pid {process.pid})")
    return url


def docker(*args: str, check: bool = True) -> subprocess.CompletedProcess:
    result = subprocess.run(["docker", *args], capture_output=True, text=True, encoding="utf-8",
                            errors="replace")
    if check and result.returncode != 0:
        raise RuntimeError(f"docker {' '.join(args)} failed: {result.stderr.strip() or result.stdout.strip()}")
    return result


def start_container(image: str, name: str, project_id: str, base_url: str, agents_file: Path) -> None:
    docker("rm", "-f", name, check=False)
    if docker("image", "inspect", image, check=False).returncode != 0:
        log(f"pulling {image}")
        docker("pull", image)
    docker("create", "--name", name, "--add-host=host.docker.internal:host-gateway",
           "-e", "HIVEMIND_URL=http://host.docker.internal:" + base_url.rsplit(":", 1)[-1],
           "-e", "PROJECT_ID=" + project_id, "-e", "AGENTS_FILE=/home/agent/agents.json",
           "-e", "FRAME_INTERVAL=1.0", "--entrypoint", "python3", image,
           "/home/agent/noca_agent_bridge.py")
    docker("cp", str(ROOT / "scripts" / "noca_agent_bridge.py"), f"{name}:/home/agent/noca_agent_bridge.py")
    # docker cp preserves modes and root ownership; the image runs as user `agent`,
    # so the container gets a readable copy (the host original stays 0600).
    container_copy = agents_file.with_name("container-agents.json")
    container_copy.write_text(agents_file.read_text(encoding="utf-8"), encoding="utf-8")
    os.chmod(container_copy, 0o644)
    docker("cp", str(container_copy), f"{name}:/home/agent/agents.json")
    docker("start", name)
    deadline = time.time() + 30.0
    while time.time() < deadline:
        logs = docker("logs", name, check=False)
        if "bridge: host=" in (logs.stdout or "") + (logs.stderr or ""):
            first = next(line for line in ((logs.stdout or "") + (logs.stderr or "")).splitlines()
                         if "bridge: host=" in line)
            log(f"container {name}: {first.strip()}")
            return
        time.sleep(0.5)
    logs = docker("logs", name, check=False)
    raise RuntimeError("NOCA bridge container did not start:\n" + ((logs.stdout or "") + (logs.stderr or ""))[-1500:])


def wait_for_screens(base_url: str, project_id: str, token: str, count: int) -> dict:
    index_url = f"{base_url}/v1/projects/{project_id}/screens"
    wait_http(index_url, timeout=30.0, token=token)
    deadline = time.time() + 30.0
    first: dict[str, str] = {}
    changed: list[str] = []
    while time.time() < deadline:
        screens = http_json(index_url, token=token)["data"]["screens"]
        hashes = {item["agent_id"]: item["sha256"] for item in screens}
        if len(hashes) >= count:
            if not first:
                first = hashes
            else:
                changed = [agent for agent, sha in hashes.items() if first.get(agent) != sha]
                if changed:
                    log(f"{len(hashes)} screens present, {len(changed)} refreshed within a frame interval")
                    return {"screens": len(hashes), "refreshed": len(changed)}
        time.sleep(0.5)
    raise RuntimeError(f"expected {count} refreshing screens; got {len(first)} with {len(changed)} changed")


def stop_all(workdir: Path, container: str) -> None:
    pid_file = workdir / "server.pid"
    if pid_file.exists():
        try:
            pid = int(pid_file.read_text(encoding="utf-8").strip())
            if os.name == "nt":
                subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], capture_output=True)
            else:
                os.kill(pid, signal.SIGTERM)
            log(f"stopped server pid {pid}")
        except (ValueError, ProcessLookupError, OSError) as error:
            log(f"server pid stop skipped ({error})")
        pid_file.unlink(missing_ok=True)
    result = docker("rm", "-f", container, check=False)
    log("removed container " + container if result.returncode == 0 else "container was not running")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run the NOCA live-screen visual demo")
    parser.add_argument("command", nargs="?", default="up", choices=("up", "down"))
    parser.add_argument("--workdir", default=str(ROOT / ".hermes" / "noca-visual"))
    parser.add_argument("--port", type=int, default=8799)
    parser.add_argument("--container", default="hivemind-noca")
    parser.add_argument("--image", default="ghcr.io/nvidia/noca:latest")
    parser.add_argument("--fresh", action="store_true", help="wipe the scratch store before seeding")
    parser.add_argument("--no-container", action="store_true", help="skip the NOCA container (reuse frames)")
    args = parser.parse_args(argv)

    workdir = Path(args.workdir).resolve()
    directory = workdir / "data"
    if args.command == "down":
        stop_all(workdir, args.container)
        return 0

    if args.fresh:
        stop_all(workdir, args.container)
        for path in (directory, workdir / "agents.json", workdir / "run.json", workdir / "screenshots"):
            if path.is_dir():
                shutil.rmtree(path, ignore_errors=True)
            elif path.exists():
                path.unlink()
    workdir.mkdir(parents=True, exist_ok=True)
    owner = seed(directory, workdir, AGENT_COUNT) if not (workdir / "agents.json").exists() \
        else json.loads((directory / "owner.json").read_text(encoding="utf-8"))
    project_id, token = owner["project_id"], owner["token"]
    base_url = start_server(directory, workdir, args.port)
    if not args.no_container:
        start_container(args.image, args.container, project_id, base_url, workdir / "agents.json")
    refreshed = wait_for_screens(base_url, project_id, token, AGENT_COUNT)

    screenshots = workdir / "screenshots"
    screenshots.mkdir(parents=True, exist_ok=True)
    env = os.environ.copy()
    env["HIVEMIND_OWNER_TOKEN"] = token
    node = shutil.which("node")
    if node is None:
        raise RuntimeError("node is required to run scripts/noca_visual_test.mjs")
    visual = subprocess.run(
        [node, str(ROOT / "scripts" / "noca_visual_test.mjs"), "--base-url", base_url,
         "--project", project_id, "--out", str(screenshots)],
        cwd=str(ROOT), env=env, capture_output=True, text=True, encoding="utf-8", errors="replace")
    print(visual.stdout, end="")
    if visual.returncode != 0:
        print(visual.stderr[-3000:], file=sys.stderr)
        raise RuntimeError(f"visual test failed with exit code {visual.returncode}")

    report = {
        "server": base_url,
        "project_id": project_id,
        "workfloor_url": f"{base_url}/projects/{project_id}/workfloor",
        "screens_tab_url": f"{base_url}/projects/{project_id}/screens",
        "container": args.container,
        "image": args.image,
        "screens": refreshed,
        "screenshots": sorted(str(path) for path in screenshots.glob("*.png")),
        "log": str(workdir / "server.log"),
    }
    print(json.dumps(report, indent=2))
    log("left running for review; stop with: python scripts/noca_visual_demo.py down")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
