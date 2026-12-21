"""NOCA fleet operator helper: create Hivemind agents/tasks and launch NOCA workers.

One private fleet JSON describes N agents, each bound to one linked Lite NOCA
sandbox target. This module preflights every target with ``noca sandbox status``
before creating anything, creates canonical agents/tasks/runs through the
ordinary API, issues one agent principal token per worker, writes private worker
configs outside every workspace, and spawns one ``hivemind worker --runtime noca``
process per agent. No token is printed or returned in the report.
"""
from __future__ import annotations

import json
import os
import re
import secrets
import subprocess
import sys
from pathlib import Path

from .api import hash_token
from .noca_runtime import NocaCli
from .storage import Store, uid

TARGET_PATTERN = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,17}[a-z0-9])?$")
SLUG_PATTERN = re.compile(r"[^a-z0-9]+")
MAX_FLEET_AGENTS = 32
RUNTIME_DEFAULTS = {
    "poll_interval_seconds": 5.0,
    "screen_interval_seconds": 5.0,
    "checkpoint_interval_seconds": 10.0,
    "timeout_seconds": 1800,
    "awaiting_input_grace_seconds": 30.0,
    "control_wait_seconds": 30.0,
    "approve_tools": True,
    "task_prefix": "hm",
}


def _slug(value, index):
    slug = SLUG_PATTERN.sub("-", str(value).lower()).strip("-")[:40]
    return slug or f"agent-{index}"


def _preflight(runner, target, screens):
    try:
        result = runner(["sandbox", "status", target, "--output", "json"], 60.0)
    except Exception:
        return f"noca sandbox status could not run for {target}"
    if not isinstance(result, dict) or not result.get("ok"):
        return f"noca sandbox status failed for {target}"
    try:
        payload = json.loads(str(result.get("stdout") or ""))
    except ValueError:
        return f"noca sandbox status is not JSON for {target}"
    sandbox = payload.get("sandbox") if isinstance(payload, dict) else None
    if not isinstance(sandbox, dict):
        return f"noca sandbox status has no sandbox record for {target}"
    if not str(sandbox.get("linked_vm") or "").strip():
        return f"{target} is not linked to a VM (run: noca sandbox link {target} <vm>)"
    if screens and sandbox.get("interface") != "lite":
        return (f"{target} must be a Lite sandbox for live screens "
                f"(recreate with: noca sandbox create --lite --name {target})")
    return None


def _load_fleet(config_path):
    config_path = Path(config_path)
    config = json.loads(config_path.read_text(encoding="utf-8"))
    if not isinstance(config, dict):
        raise ValueError("Fleet configuration must be a JSON object")
    data_dir_value = config.get("data_dir")
    if not isinstance(data_dir_value, str) or not data_dir_value.strip():
        raise ValueError("Fleet configuration needs an existing data_dir")
    data_dir = Path(data_dir_value).resolve()
    if not data_dir.is_dir():
        raise ValueError("Fleet configuration needs an existing data_dir")
    project_id = config.get("project_id")
    if not isinstance(project_id, str) or not project_id:
        raise ValueError("Fleet configuration needs project_id")
    agents = config.get("agents")
    if not isinstance(agents, list) or not 1 <= len(agents) <= MAX_FLEET_AGENTS:
        raise ValueError(f"Fleet configuration needs 1 to {MAX_FLEET_AGENTS} agents")
    entries, seen_targets, seen_names, seen_slugs = [], set(), set(), set()
    for index, raw in enumerate(agents, start=1):
        if not isinstance(raw, dict):
            raise ValueError("Every fleet agent must be a JSON object")
        name = str(raw.get("name") or "").strip()
        target = str(raw.get("target") or "").strip()
        title = str(raw.get("title") or "").strip()
        description = str(raw.get("description") or "")
        if not 1 <= len(name) <= 120 or name in seen_names:
            raise ValueError(f"Fleet agent {index} needs a unique name (1..120 characters)")
        if not TARGET_PATTERN.fullmatch(target) or target in seen_targets:
            raise ValueError(f"Fleet agent {index} needs a unique NOCA sandbox target name")
        if not 1 <= len(title) <= 512 or len(description) > 65536:
            raise ValueError(f"Fleet agent {index} needs a title and a bounded description")
        zone_value = str(raw.get("zone") or "").strip() or "NOCA"
        if len(zone_value) > 64:
            raise ValueError(f"Fleet agent {index} zone must be at most 64 characters")
        slug = _slug(name, index)
        if slug in seen_slugs:
            raise ValueError(f"Fleet agent {index} slug {slug!r} collides with an earlier agent")
        seen_names.add(name)
        seen_targets.add(target)
        seen_slugs.add(slug)
        entries.append({"name": name, "slug": slug, "target": target,
                        "title": title, "description": description, "zone": zone_value})
    return config, config_path, data_dir, project_id, entries


def start_fleet(config_path, *, client=None, spawn=None, store=None, runner=None, dry_run=False,
                python=None):
    config, config_path, data_dir, project_id, entries = _load_fleet(config_path)
    owner = json.loads((data_dir / "owner.json").read_text(encoding="utf-8"))
    base_url = str(config.get("base_url") or owner.get("base_url") or "http://127.0.0.1:8765")
    private_root = Path(str(config.get("private_root") or (data_dir / "noca-fleet"))).resolve()
    screens = float(config.get("screen_interval_seconds",
                               RUNTIME_DEFAULTS["screen_interval_seconds"]) or 0) > 0
    runner = runner or NocaCli(config.get("noca_command", ["noca"]), config.get("noca_environment"))
    failures = [problem for problem in
                (_preflight(runner, entry["target"], screens) for entry in entries) if problem]
    if failures:
        raise ValueError("NOCA fleet preflight failed: " + "; ".join(failures))
    if dry_run:
        return {"fleet": str(config_path), "project_id": project_id, "dry_run": True,
                "agents": [{"name": e["name"], "slug": e["slug"], "target": e["target"]}
                           for e in entries]}
    owned_client = None
    if client is None:
        from .sdk import Client
        owned_client = client = Client(base_url, owner["token"])
    owned_store = None
    if store is None:
        owned_store = Store(data_dir)
        store = owned_store
    spawn = spawn or subprocess.Popen
    python = python or sys.executable
    try:
        private_root.mkdir(parents=True, exist_ok=True)
        report = []
        for entry in entries:
            slug = entry["slug"]
            private = private_root / slug
            workspace = private / "workspace"
            private.mkdir(mode=0o700, parents=True, exist_ok=True)
            workspace.mkdir(mode=0o700, parents=True, exist_ok=True)
            agent = client.request("POST", "agents", {
                "project_id": project_id, "display_name": entry["name"],
                "description": "NOCA computer-use agent on sandbox target " + entry["target"],
                "runtime": "noca", "supported_actions": ["pause", "cancel"],
                "zone": entry["zone"],
            }, key=f"noca-fleet-agent-{slug}")
            task = client.request("POST", "tasks", {
                "project_id": project_id, "title": entry["title"],
                "description": entry["description"],
            }, key=f"noca-fleet-task-{slug}")
            run = client.request("POST", "runs", {
                "project_id": project_id, "agent_id": agent["id"], "task_id": task["id"],
                "purpose": "task_worker", "runtime": "noca",
            }, key=f"noca-fleet-run-{slug}")
            worker_config_path = private / "worker.json"
            journal = private / "worker.sqlite3"
            log = private / "worker.log"
            reused = worker_config_path.exists()
            if not reused:
                token = secrets.token_urlsafe(32)
                with store.transaction():
                    store.db.execute(
                        "INSERT INTO principals VALUES(?,?,?,?,?,?,?)",
                        (uid("principal"), hash_token(token), "agent", project_id, agent["id"],
                         0, 0))
                runtime_options = {
                    **RUNTIME_DEFAULTS,
                    **{key: config[key] for key in RUNTIME_DEFAULTS if key in config},
                    "enabled": True, "allow_model_calls": True, "allow_execution": True,
                    "workspace": str(workspace), "config": str(worker_config_path),
                    "state_file": str(private / "runtime.json"),
                    "noca_command": list(config.get("noca_command", ["noca"])),
                    "target": entry["target"], "screen_target": entry["target"],
                }
                if config.get("noca_environment") is not None:
                    runtime_options["noca_environment"] = dict(config["noca_environment"])
                worker_config = {
                    "base_url": base_url, "token": token, "project_id": project_id,
                    "agent_id": agent["id"], "run_id": run["id"],
                    "assemble_context": True, "runtime_options": runtime_options,
                }
                fd = os.open(worker_config_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(fd, "w", encoding="utf-8") as stream:
                    json.dump(worker_config, stream, indent=2)
            pid = None
            if not reused:
                with log.open("a", encoding="utf-8") as log_stream:
                    process = spawn([
                        python, "-m", "hivemind", "worker", "--config", str(worker_config_path),
                        "--runtime", "noca", "--journal", str(journal),
                        "--workspace", str(workspace), "--enable",
                    ], cwd=str(private), stdin=subprocess.DEVNULL, stdout=log_stream,
                        stderr=subprocess.STDOUT)
                pid = getattr(process, "pid", None)
            report.append({"name": entry["name"], "slug": slug, "target": entry["target"],
                           "agent_id": agent["id"], "task_id": task["id"], "run_id": run["id"],
                           "pid": pid, "reused": reused, "private": str(private),
                           "log": str(log)})
        return {"fleet": str(config_path), "project_id": project_id, "dry_run": False,
                "count": len(report), "agents": report}
    finally:
        if owned_store is not None:
            owned_store.close()
        if owned_client is not None:
            owned_client.close()
