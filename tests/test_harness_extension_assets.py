"""Standalone asset tests for the five native-plugin/extension harness adapters.

Covers adapter files, README/config templates, golden native payload fixtures,
Antigravity's exit-0 JSON normalizer, the optional Hermes plugin shim, and
syntax checks for TS/JS/Python assets when toolchains are available. It does not
duplicate core hook dialect tests in ``tests/test_harness_*.py``.
"""
from __future__ import annotations

import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
FIXTURES = REPO / "tests" / "fixtures" / "harness_payloads"
HARNESS_IDS = ("pi", "opencode", "deepseek_harness", "hermes", "antigravity")
FIXTURE_FILES = (
    "session_start.json",
    "pre_edit.json",
    "post_edit.json",
    "post_failure.json",
    "pre_read.json",
    "pre_shell.json",
    "unknown_tool.json",
    "malformed.json",
    "meta.json",
)
FIXTURE_PLACEHOLDERS = ("<WORKSPACE>", "<CALL_ID>")
PLACEHOLDER_TOKEN = re.compile(r"<[A-Z][A-Z0-9_]*>")
ADAPTER_FILES = {
    "pi": (
        "README.md",
        "hivemind.ts",
        "config.example.json",
        "settings.example.json",
        "bridge.smoke.test.mjs",
    ),
    "opencode": (
        "README.md",
        "hivemind.ts",
        "bridge.ts",
        "opencode.jsonc.example",
        "config.example.json",
        "bridge.smoke.test.mjs",
    ),
    "deepseek_harness": (
        "README.md",
        "claude-hooks.example.json",
        "codex-hooks.example.json",
        "cordis.config.example.yaml",
        "cordis-plugin.ts",
        "config.example.json",
    ),
    "hermes": (
        "README.md",
        "config.hooks.example.yaml",
        "config.example.json",
        "mcp.example.yaml",
        "plugin/plugin.yaml",
        "plugin/__init__.py",
    ),
    "antigravity": (
        "README.md",
        "hooks.example.json",
        "normalize_hook.py",
        "config.example.json",
    ),
}
ALLOWED_PLACEHOLDERS = {
    "ABSOLUTE_VENV_PYTHON",
    "ABSOLUTE_PRIVATE_CONFIG",
    "ABSOLUTE_PATH_TO_NORMALIZE_HOOK_PY",
    "ABSOLUTE_PATH_TO_HIVEMIND_PI_EXTENSION",
}
SECRET_PATTERNS = (
    re.compile(r"ghp_[A-Za-z0-9]{20,}"),
    re.compile(r"sk-[A-Za-z0-9]{16,}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"BEGIN PRIVATE KEY"),
    re.compile(r"Bearer\s+[A-Za-z0-9._-]{10,}"),
)

FAKE_HOOKS_MODULE = """\
import json, os, sys
payload = json.load(sys.stdin)
mode = os.environ.get("FAKE_MODE", "allow")
if mode == "deny":
    print("denied", file=sys.stderr)
    sys.exit(2)
if mode == "garbage":
    print("not json")
    sys.exit(0)
print(json.dumps({"additionalContext": "bridge-context"}))
"""


def _produced_text_files():
    files = []
    for adapter, entries in ADAPTER_FILES.items():
        files.extend(REPO / "adapters" / adapter / relative for relative in entries)
    for harness in HARNESS_IDS:
        files.extend(FIXTURES / harness / name for name in FIXTURE_FILES)
    return files


@pytest.mark.parametrize("adapter", HARNESS_IDS)
def test_adapter_assets_exist(adapter):
    base = REPO / "adapters" / adapter
    for relative in ADAPTER_FILES[adapter]:
        path = base / relative
        assert path.is_file(), f"missing adapter asset: {path}"
        assert path.stat().st_size > 0, f"empty adapter asset: {path}"
    readme = (base / "README.md").read_text(encoding="utf-8")
    assert "Verified" in readme or "verified" in readme
    assert "VERIFY" in readme


@pytest.mark.parametrize("adapter", HARNESS_IDS)
def test_fixture_json_parses_and_meta_matches(adapter):
    base = FIXTURES / adapter
    for name in FIXTURE_FILES:
        path = base / name
        assert path.is_file(), f"missing fixture: {path}"
        payload = json.loads(path.read_text(encoding="utf-8"))
        # malformed.json is deliberately valid JSON with the wrong shape (for
        # example a JSON array); every other fixture must be an object.
        if name != "malformed.json":
            assert isinstance(payload, dict), f"fixture must be a JSON object: {path}"
        raw = path.read_text(encoding="utf-8")
        assert "ABSOLUTE_" not in raw, f"unresolved placeholder in fixture: {path}"
        assert "C:\\\\Users" not in raw and "C:/Users" not in raw, f"local user path in fixture: {path}"
        tokens = set(PLACEHOLDER_TOKEN.findall(raw))
        assert tokens <= set(FIXTURE_PLACEHOLDERS), f"unexpected placeholder tokens {tokens} in {path}"
    meta = json.loads((base / "meta.json").read_text(encoding="utf-8"))
    assert meta["harness"] == adapter
    assert meta["source"]
    assert meta["notes"]
    assert meta["live_validation"] is False
    assert isinstance(meta["verified_versions"], list)
    fixtures = meta["fixtures"]
    assert isinstance(fixtures, dict)
    for key in ("session_start", "pre_edit", "post_edit", "post_failure",
                "pre_read", "pre_shell", "unknown_tool"):
        assert key in fixtures, f"meta missing fixture expectation {key} for {adapter}"
        assert (base / f"{key}.json").is_file(), f"meta refers to missing {key}.json"
        assert fixtures[key]["kind"] in ("pre", "post", "session_start")
    # malformed.json parses as JSON but is never a mapping.
    malformed = json.loads((base / "malformed.json").read_text(encoding="utf-8"))
    assert not isinstance(malformed, dict)


@pytest.mark.parametrize("adapter", ("pi", "opencode", "deepseek_harness", "hermes", "antigravity"))
def test_adapter_config_examples_parse_and_match_id(adapter):
    path = REPO / "adapters" / adapter / "config.example.json"
    config = json.loads(path.read_text(encoding="utf-8"))
    assert config["harness"] == adapter
    assert isinstance(config["scope_ids"], list) and config["scope_ids"]
    assert config["token"].startswith("<"), "token must be a placeholder, never a value"
    assert "ABSOLUTE_" not in json.dumps(config)


def test_hook_and_hook_group_examples_parse():
    hermes_hooks = json.loads(
        (REPO / "adapters" / "hermes" / "config.example.json").read_text(encoding="utf-8"))
    assert hermes_hooks["harness"] == "hermes"

    claude = json.loads(
        (REPO / "adapters" / "deepseek_harness" / "claude-hooks.example.json").read_text(encoding="utf-8"))
    for event in ("SessionStart", "PreToolUse", "PostToolUse", "Stop"):
        assert event in claude
        assert any(handler["type"] == "command" for group in claude[event] for handler in group["hooks"])

    codex = json.loads(
        (REPO / "adapters" / "deepseek_harness" / "codex-hooks.example.json").read_text(encoding="utf-8"))
    assert "hooks" in codex and "PreToolUse" in codex["hooks"]

    antigravity = json.loads(
        (REPO / "adapters" / "antigravity" / "hooks.example.json").read_text(encoding="utf-8"))
    group = antigravity["hivemind"]
    assert group["enabled"] is True
    for event in ("SessionStart", "PreToolUse", "PostToolUse", "Stop"):
        assert event in group
    pre_handlers = [handler for matcher in group["PreToolUse"] for handler in matcher["hooks"]]
    assert pre_handlers and all(handler["type"] == "command" for handler in pre_handlers)


def test_placeholders_are_known_and_no_secrets_or_user_paths_leak():
    for path in _produced_text_files():
        text = path.read_text(encoding="utf-8")
        for pattern in SECRET_PATTERNS:
            assert pattern.search(text) is None, f"secret-like pattern {pattern.pattern!r} in {path}"
        assert "C:\\\\Users" not in text and "C:/Users" not in text, f"local user path in {path}"
        for token in ("ABSOLUTE_VENV_PYTHON", "ABSOLUTE_PRIVATE_CONFIG",
                      "ABSOLUTE_PATH_TO_NORMALIZE_HOOK_PY", "ABSOLUTE_PATH_TO_HIVEMIND_PI_EXTENSION"):
            if token in text:
                assert token in ALLOWED_PLACEHOLDERS
        tokens = set(PLACEHOLDER_TOKEN.findall(text))
        for token in tokens:
            assert token in ALLOWED_PLACEHOLDERS or token in FIXTURE_PLACEHOLDERS, (
                f"unknown placeholder {token} in {path}"
            )
        assert "\u2013" not in text and "\u2014" not in text, f"en/em dash in {path}"


def test_antigravity_readme_documents_fail_open_and_exit_zero_json():
    readme = (REPO / "adapters" / "antigravity" / "README.md").read_text(encoding="utf-8")
    assert "fail open" in readme.lower()
    assert "exit" in readme.lower() and "0" in readme
    assert "auto_approve" in readme
    assert "overwrite" in readme
    assert "decision" in readme


def test_yaml_examples_parse_when_pyyaml_available():
    yaml = pytest.importorskip("yaml")
    paths = (
        REPO / "adapters" / "hermes" / "config.hooks.example.yaml",
        REPO / "adapters" / "hermes" / "mcp.example.yaml",
        REPO / "adapters" / "hermes" / "plugin" / "plugin.yaml",
        REPO / "adapters" / "deepseek_harness" / "cordis.config.example.yaml",
    )
    for path in paths:
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
        assert data is not None, path
    hooks = yaml.safe_load((REPO / "adapters" / "hermes" / "config.hooks.example.yaml").read_text(encoding="utf-8"))
    assert hooks["hooks"]["pre_tool_call"][0]["fail_closed"] is True
    assert "command" in hooks["hooks"]["post_tool_call"][0]
    mcp = yaml.safe_load((REPO / "adapters" / "hermes" / "mcp.example.yaml").read_text(encoding="utf-8"))
    assert mcp["mcp_servers"]["hivemind"]["args"] == ["-m", "hivemind.worker_mcp"]


def test_python_adapter_assets_compile():
    for path in (
        REPO / "adapters" / "antigravity" / "normalize_hook.py",
        REPO / "adapters" / "hermes" / "plugin" / "__init__.py",
    ):
        compile(path.read_text(encoding="utf-8"), str(path), "exec")


def _fake_module(tmp_path: Path) -> Path:
    module = tmp_path / "fake_site" / "hivemind"
    module.mkdir(parents=True, exist_ok=True)
    (module / "__init__.py").write_text("", encoding="utf-8")
    (module / "hooks.py").write_text(FAKE_HOOKS_MODULE, encoding="utf-8")
    return tmp_path / "fake_site"


def _run_normalizer(tmp_path: Path, payload, mode: str):
    site = _fake_module(tmp_path)
    env = dict(os.environ)
    env["PYTHONPATH"] = str(site) + os.pathsep + env.get("PYTHONPATH", "")
    env["FAKE_MODE"] = mode
    env.pop("HIVEMIND_CONFIG", None)
    env.pop("HIVEMIND_PYTHON", None)
    script = REPO / "adapters" / "antigravity" / "normalize_hook.py"
    return subprocess.run(
        [sys.executable, str(script), "--config", str(tmp_path / "config.json"), "--python", sys.executable],
        input=json.dumps(payload),
        capture_output=True,
        text=True,
        env=env,
        cwd=str(tmp_path),
        timeout=30,
        check=False,
    )


def test_antigravity_normalizer_always_exits_zero_with_deny_or_empty(tmp_path):
    pre = json.loads((FIXTURES / "antigravity" / "pre_edit.json").read_text(encoding="utf-8"))
    post = json.loads((FIXTURES / "antigravity" / "post_edit.json").read_text(encoding="utf-8"))

    denied = _run_normalizer(tmp_path, pre, "deny")
    assert denied.returncode == 0
    assert json.loads(denied.stdout)["decision"] == "deny"
    assert "Hivemind blocked" in json.loads(denied.stdout)["reason"]

    allowed = _run_normalizer(tmp_path, pre, "allow")
    assert allowed.returncode == 0
    assert json.loads(allowed.stdout) == {}

    garbage = _run_normalizer(tmp_path, pre, "garbage")
    assert garbage.returncode == 0
    assert json.loads(garbage.stdout)["decision"] == "deny"

    post_denied = _run_normalizer(tmp_path, post, "deny")
    assert post_denied.returncode == 0
    assert json.loads(post_denied.stdout) == {}

    malformed = subprocess.run(
        [sys.executable, str(REPO / "adapters" / "antigravity" / "normalize_hook.py"),
         "--config", str(tmp_path / "config.json"), "--python", sys.executable],
        input="not json",
        capture_output=True,
        text=True,
        env={**os.environ, "FAKE_MODE": "deny"},
        cwd=str(tmp_path),
        timeout=30,
        check=False,
    )
    assert malformed.returncode == 0
    assert json.loads(malformed.stdout)["decision"] == "deny"


def test_antigravity_normalizer_never_emits_approval_decisions(tmp_path):
    pre = json.loads((FIXTURES / "antigravity" / "pre_edit.json").read_text(encoding="utf-8"))
    for mode in ("allow", "deny", "garbage"):
        result = _run_normalizer(tmp_path, pre, mode)
        assert result.returncode == 0
        data = json.loads(result.stdout)
        decision = data.get("decision")
        assert decision in (None, "deny")
        for forbidden in ("auto_approve", "allow", "ask", "force_ask",
                          "deny_unless_prior_grant", "overwrite", "permissionOverrides"):
            assert forbidden not in data


def test_hermes_plugin_shim_blocks_on_bridge_failure(tmp_path, monkeypatch):
    site = _fake_module(tmp_path)
    monkeypatch.setenv("PYTHONPATH", str(site) + os.pathsep + os.environ.get("PYTHONPATH", ""))
    monkeypatch.setenv("HIVEMIND_CONFIG", str(tmp_path / "config.json"))
    monkeypatch.setenv("HIVEMIND_PYTHON", sys.executable)
    monkeypatch.chdir(tmp_path)

    plugin_path = REPO / "adapters" / "hermes" / "plugin" / "__init__.py"
    spec = importlib.util.spec_from_file_location("hivemind_hermes_plugin_asset", plugin_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setattr(sys, "dont_write_bytecode", True)
    spec.loader.exec_module(module)

    class Context:
        def __init__(self):
            self.hooks = {}

        def register_hook(self, name, callback):
            self.hooks[name] = callback

    ctx = Context()
    module.register(ctx)
    assert set(ctx.hooks) == {"pre_tool_call", "post_tool_call", "on_session_start"}

    monkeypatch.setenv("FAKE_MODE", "allow")
    assert module.pre_tool_call("write_file", {"path": "a.ts"}, task_id="t") is None
    assert module.post_tool_call("write_file", {"path": "a.ts"}, result="secret", task_id="t") is None
    assert module.on_session_start(session_id="s") is None

    monkeypatch.setenv("FAKE_MODE", "deny")
    denied = module.pre_tool_call("write_file", {"path": "a.ts"}, task_id="t")
    assert denied["action"] == "block"
    assert denied["message"]
    assert "approve" not in denied and "modify" not in denied


def _typescript_check(tmp_path):
    node = shutil.which("node")
    ts_dir = REPO / "dashboard" / "node_modules" / "typescript"
    if not node or not ts_dir.is_dir():
        return None
    files = [
        REPO / "adapters" / "pi" / "hivemind.ts",
        REPO / "adapters" / "opencode" / "bridge.ts",
        REPO / "adapters" / "opencode" / "hivemind.ts",
        REPO / "adapters" / "deepseek_harness" / "cordis-plugin.ts",
    ]
    script = (
        "const fs = require('fs');"
        "const [tsPath, ...files] = process.argv.slice(1);"
        "const ts = require(tsPath);"
        "let failed = 0;"
        "for (const file of files) {"
        "  const source = fs.readFileSync(file, 'utf8');"
        "  const result = ts.transpileModule(source, {reportDiagnostics: true,"
        "    compilerOptions: {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022}});"
        "  for (const diag of result.diagnostics || []) {"
        "    if (diag.category === ts.DiagnosticCategory.Error) {"
        "      console.error(file + ': ' + ts.flattenDiagnosticMessageText(diag.messageText, '\\n'));"
        "      failed = 1;"
        "    }"
        "  }"
        "}"
        "process.exit(failed);"
    )
    return subprocess.run(
        [node, "-e", script, str(ts_dir), *[str(f) for f in files]],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )


def test_typescript_assets_have_valid_syntax_when_typescript_available(tmp_path):
    result = _typescript_check(tmp_path)
    if result is None:
        pytest.skip("Node or dashboard TypeScript package unavailable")
    assert result.returncode == 0, result.stdout + result.stderr


def test_js_assets_pass_node_check_when_node_available():
    node = shutil.which("node")
    if not node:
        pytest.skip("Node unavailable")
    for path in (
        REPO / "adapters" / "pi" / "bridge.smoke.test.mjs",
        REPO / "adapters" / "opencode" / "bridge.smoke.test.mjs",
    ):
        result = subprocess.run([node, "--check", str(path)], capture_output=True, text=True,
                                timeout=30, check=False)
        assert result.returncode == 0, result.stdout + result.stderr


def test_node_bridge_smoke_tests_when_toolchain_available():
    node = shutil.which("node")
    ts_dir = REPO / "dashboard" / "node_modules" / "typescript"
    if not node or not ts_dir.is_dir():
        pytest.skip("Node or dashboard TypeScript package unavailable")
    env = dict(os.environ)
    env["HIVEMIND_TEST_PYTHON"] = sys.executable
    for name in ("adapters/pi/bridge.smoke.test.mjs", "adapters/opencode/bridge.smoke.test.mjs"):
        result = subprocess.run(
            [node, "--test", str(REPO / name)],
            cwd=str(REPO),
            capture_output=True,
            text=True,
            env=env,
            timeout=90,
            check=False,
        )
        assert result.returncode == 0, f"{name}\n{result.stdout}\n{result.stderr}"
