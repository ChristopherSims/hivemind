"""Offline tests for the NOCA fleet operator helper (fake spawn and fake CLI)."""
import json
from pathlib import Path

import pytest

from hivemind.noca_fleet import _load_fleet, start_fleet


class WorldClient:
    def __init__(self, world):
        self.world = world
        self.calls = 0

    def request(self, method, path, body=None, key=None):
        self.calls += 1
        return self.world.call(method, path, body, key=key or f"fleet-test-{self.calls}")


def fake_runner(interface="lite", linked="vm-1"):
    payload = {"sandbox": {"id": "target", "state": "running", "interface": interface,
                           "linked_vm": linked, "agent_runtime": "native"}}

    def run(args, timeout):
        assert args[:2] == ["sandbox", "status"]
        return {"ok": True, "returncode": 0, "stdout": json.dumps(payload), "stderr": ""}

    return run


class FakeProcess:
    def __init__(self):
        self.pid = 4242


def fake_spawn(record):
    def spawn(argv, **kwargs):
        record.append({"argv": list(argv), **kwargs})
        return FakeProcess()

    return spawn


def fleet_config(tmp_path, project_id, agents=2, **overrides):
    config = {
        "data_dir": str(tmp_path),
        "project_id": project_id,
        "base_url": "http://testserver",
        "private_root": str(tmp_path / "fleet"),
        "noca_command": ["noca"],
        "timeout_seconds": 600,
        "agents": [
            {"name": f"NOCA {index}", "target": f"noca-{index}", "zone": "NOCA",
             "title": f"Task {index}", "description": f"Drive sandbox {index}"}
            for index in range(1, agents + 1)
        ],
    }
    config.update(overrides)
    path = tmp_path / "fleet.json"
    path.write_text(json.dumps(config), encoding="utf-8")
    return path, config


def test_fleet_preflights_targets_before_creating_anything(world, tmp_path):
    path, _ = fleet_config(tmp_path, world.project)
    with pytest.raises(ValueError) as failure:
        start_fleet(path, client=WorldClient(world), spawn=fake_spawn([]),
                    store=world.app.state.store, runner=fake_runner(interface="regular"))
    assert "noca-1" in str(failure.value) and "Lite" in str(failure.value)
    assert world.call("GET", f"agents?project_id={world.project}") == []

    with pytest.raises(ValueError) as unlinked:
        start_fleet(path, client=WorldClient(world), spawn=fake_spawn([]),
                    store=world.app.state.store, runner=fake_runner(linked=""))
    assert "not linked" in str(unlinked.value)


def test_fleet_creates_agents_workers_and_is_idempotent(world, tmp_path):
    path, config = fleet_config(tmp_path, world.project)
    before = world.app.state.store.db.execute(
        "SELECT COUNT(*) FROM principals WHERE role='agent'").fetchone()[0]
    spawns = []
    report = start_fleet(path, client=WorldClient(world), spawn=fake_spawn(spawns),
                         store=world.app.state.store, runner=fake_runner())
    assert report["count"] == 2 and len(spawns) == 2
    assert report["fleet"] == str(path)
    assert "token" not in json.dumps(report)
    for entry in spawns:
        argv = entry["argv"]
        assert "worker" in argv and "--runtime" in argv and "noca" in argv and "--enable" in argv

    agents = world.call("GET", f"agents?project_id={world.project}")
    assert len(agents) == 2 and {agent["runtime"] for agent in agents} == {"noca"}
    after = world.app.state.store.db.execute(
        "SELECT COUNT(*) FROM principals WHERE role='agent'").fetchone()[0]
    assert after == before + 2

    for index in (1, 2):
        private = tmp_path / "fleet" / f"noca-{index}"
        worker = json.loads((private / "worker.json").read_text(encoding="utf-8"))
        options = worker["runtime_options"]
        assert options["target"] == f"noca-{index}" and options["screen_target"] == f"noca-{index}"
        assert options["enabled"] is True and options["allow_execution"] is True
        assert options["state_file"] == str(private / "runtime.json")
        assert not Path(options["state_file"]).is_relative_to(Path(options["workspace"]))
        assert worker["token"] and worker["run_id"] and worker["agent_id"]

    replay = start_fleet(path, client=WorldClient(world), spawn=fake_spawn(spawns),
                         store=world.app.state.store, runner=fake_runner())
    assert all(item["reused"] for item in replay["agents"])
    assert len(spawns) == 2
    assert len(world.call("GET", f"agents?project_id={world.project}")) == 2


def test_fleet_dry_run_reads_targets_without_creating(world, tmp_path):
    path, _ = fleet_config(tmp_path, world.project)
    spawns = []
    report = start_fleet(path, client=WorldClient(world), spawn=fake_spawn(spawns),
                         store=world.app.state.store, runner=fake_runner(), dry_run=True)
    assert report["dry_run"] is True and report["agents"][0]["target"] == "noca-1"
    assert spawns == [] and world.call("GET", f"agents?project_id={world.project}") == []


def test_fleet_rejects_invalid_configurations(tmp_path):
    path, config = fleet_config(tmp_path, "project")
    for broken in ({"agents": []},
                   {"data_dir": ""},
                   {"agents": [{"name": "A", "target": "Bad Target", "title": "T"}]},
                   {"agents": [{"name": "A", "target": "noca-1", "title": "T"},
                               {"name": "A", "target": "noca-2", "title": "T"}]},
                   {"agents": [{"name": "A", "target": "noca-1", "title": "T"},
                               {"name": "A!", "target": "noca-2", "title": "T"}]},
                   {"agents": [{"name": "A", "target": "noca-1", "title": "T",
                                "zone": "x" * 65}]}):
        path.write_text(json.dumps({**config, **broken}), encoding="utf-8")
        with pytest.raises(ValueError):
            _load_fleet(path)
