import importlib.util
import json
from pathlib import Path

from hivemind.harness import harness_ids

ROOT = Path(__file__).resolve().parent.parent


def load():
    spec = importlib.util.spec_from_file_location("connect_example", ROOT / "examples" / "connect.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_connect_accepts_every_canonical_harness_id():
    module = load()
    for harness_id in harness_ids():
        args = module.parse_args(["--owner", "owner.json", "--name", "N", "--harness", harness_id,
                                  "--scope-key", "k", "--allowed-path", "src"])
        assert args.harness_id == harness_id
    legacy = module.parse_args(["--owner", "owner.json", "--name", "N", "--runtime", "oh-my-pi",
                                "--scope-key", "k", "--allowed-path", "src"])
    assert legacy.harness_id == "oh_my_pi"


def test_connect_sends_canonical_harness_id_and_prints_next_steps(tmp_path, capsys):
    module = load()
    calls = []

    class FakeClient:
        def __init__(self, base, token):
            pass

        def request(self, method, path, body=None, key=None):
            calls.append((method, path, body))
            return {"id": path + "-id"}

        def close(self):
            pass

    module.Client = FakeClient
    owner = tmp_path / "owner.json"
    owner.write_text(json.dumps({"base_url": "http://127.0.0.1:8765", "token": "fixture",
                                 "project_id": "project_1"}), encoding="utf-8")
    code = module.main(["--owner", str(owner), "--name", "Builder", "--harness", "claude_code",
                        "--scope-key", "src-header", "--allowed-path", "src/header"])
    assert code == 0
    assert calls[0][2]["runtime"] == "claude_code"
    output = capsys.readouterr().out
    assert "issue-token" in output and "claude_code" in output
