import json
import re
import tomllib
from pathlib import Path

import pytest

from hivemind.harness import HARNESSES, get_harness
from hivemind.harness.templates import (
    adapter_dir,
    adapter_roots,
    adapters_root,
    list_templates,
    read_template,
    render_adapter_template,
    render_template,
    template_path,
)

ROOT = Path(__file__).resolve().parent.parent
NEW_COMMAND_HOOK_IDS = ("claude_code", "codex", "cursor", "copilot_cli", "cline")
OWNED_ADAPTER_DIRS = ("droid", "oh-my-pi", "claude_code", "codex", "cursor", "copilot_cli", "cline")
HARNESS_IDS = tuple(HARNESSES)


def owned_text_files():
    root = adapters_root()
    for name in OWNED_ADAPTER_DIRS:
        directory = root / name
        if directory.is_dir():
            for path in sorted(directory.iterdir()):
                if path.is_file():
                    yield path


@pytest.mark.parametrize("harness_id", HARNESS_IDS)
def test_adapter_templates_exist_and_resolve(harness_id):
    spec = get_harness(harness_id)
    base = adapters_root() / spec.template_dir
    assert adapter_dir(spec) == base
    assert base.is_dir()
    names = list_templates(spec)
    for filename in spec.template_files:
        path = template_path(spec, filename)
        assert path.is_file(), f"missing template {filename} for {harness_id}"
        assert filename in names
        assert read_template(spec, filename)
    readme = read_template(spec, "README.md")
    assert spec.id in readme or spec.display_name in readme
    assert "Hivemind" in readme
    assert "Verification status" in readme or "VERIFY" in readme


@pytest.mark.parametrize("harness_id", NEW_COMMAND_HOOK_IDS)
def test_new_command_hook_readmes_state_limitations_and_verify_items(harness_id):
    spec = get_harness(harness_id)
    readme = read_template(spec, "README.md")
    assert "VERIFY" in readme
    assert "not validated" in readme.lower()
    assert "What is NOT covered" in readme or "NOT covered" in readme
    assert "never emits" in readme or "never prints" in readme
    assert "exit code `2`" in readme or "exit code 2" in readme


@pytest.mark.parametrize("harness_id", HARNESS_IDS)
def test_adapter_config_examples_are_valid_and_never_embed_secrets(harness_id):
    spec = get_harness(harness_id)
    config = json.loads(read_template(spec, "config.example.json"))
    assert config["harness"] == spec.id
    assert "<project id>" in config["project_id"]
    assert "<agent id>" in config["agent_id"]
    assert config["workspace_root"].startswith("<") and config["state_dir"].startswith("<")
    assert "<" in config["token"] and "never commit" in config["token"]
    assert "Bearer" not in json.dumps(config)
    for filename in spec.template_files:
        if filename.endswith(".json"):
            parsed = json.loads(read_template(spec, filename))
            assert isinstance(parsed, dict)
            if filename in ("hooks.example.json", "settings.example.json"):
                if spec.id == "droid":
                    assert "SessionStart" in parsed and "PreToolUse" in parsed
                else:
                    assert "hooks" in parsed
            if spec.id in ("cursor", "copilot_cli") and filename == "hooks.example.json":
                assert parsed["version"] == 1
                assert parsed["hooks"]


def test_command_templates_render_placeholders():
    values = {"HIVEMIND_PYTHON": "/opt/venv/bin/python"}
    for harness_id in ("claude_code", "codex", "cursor", "copilot_cli"):
        spec = get_harness(harness_id)
        filename = "settings.example.json" if harness_id == "claude_code" else "hooks.example.json"
        raw = read_template(spec, filename)
        assert "{{HIVEMIND_PYTHON}}" in raw
        rendered = render_adapter_template(spec, filename, values)
        assert "{{" not in rendered
        parsed = json.loads(rendered)
        assert values["HIVEMIND_PYTHON"] in json.dumps(parsed)
        assert harness_id in json.dumps(parsed)
    cline_manifest = json.loads(read_template("cline", "hooks.example.json"))
    assert "PreToolUse" in cline_manifest["hooks"]
    cline_script = render_adapter_template(
        "cline", "hivemind-hook.example.sh", values)
    assert "/opt/venv/bin/python" in cline_script
    assert "--harness cline" in cline_script
    assert "{{" not in cline_script
    droid_raw = read_template("droid", "hooks.example.json")
    assert "ABSOLUTE_VENV_PYTHON" in droid_raw
    assert "SessionStart" in droid_raw
    omp_extension = read_template("oh_my_pi", "hivemind.ts")
    assert "HIVEMIND_CONFIG" in omp_extension and "HIVEMIND_PYTHON" in omp_extension


def test_codex_toml_example_renders_and_parses():
    values = {"HIVEMIND_PYTHON": "/opt/venv/bin/python"}
    raw = read_template("codex", "config.example.toml")
    assert "{{HIVEMIND_PYTHON}}" in raw
    rendered = render_template(raw, values)
    parsed = tomllib.loads(rendered)
    server = parsed["mcp_servers"]["hivemind"]
    assert server["command"] == "/opt/venv/bin/python"
    assert server["args"] == ["-m", "hivemind.worker_mcp"]
    assert "HIVEMIND_CONFIG" in server["env"]


def test_render_template_contract_and_path_validation():
    assert render_template("run {{HIVEMIND_PYTHON}} now", {"HIVEMIND_PYTHON": "ps"}) == "run ps now"
    with pytest.raises(ValueError):
        render_template("run {{HIVEMIND_PYTHON}}", {})
    with pytest.raises(ValueError):
        render_template("{{HIVEMIND_PYTHON}}", {"HIVEMIND_PYTHON": 5})
    with pytest.raises(ValueError):
        render_template("text", "not-a-mapping")
    with pytest.raises(ValueError):
        render_template(5, {})
    for bad in ("", ".", "..", "../x", "a/b", "a\\b", None, 5):
        with pytest.raises(ValueError):
            template_path("droid", bad)
    with pytest.raises(FileNotFoundError):
        read_template("droid", "does-not-exist.json")
    with pytest.raises(ValueError):
        get_harness("unknown_harness")
    if not (adapters_root() / "pi").is_dir():
        with pytest.raises(FileNotFoundError):
            adapter_dir("pi")


def test_no_em_or_en_dashes_and_no_embedded_local_paths_in_owned_assets():
    dash = re.compile("[\u2013\u2014]")
    drive_path = re.compile(r"(?<![A-Za-z0-9])[A-Za-z]:[\\/]")
    secret_token = re.compile(r"[0-9a-fA-F]{32,}")
    for path in owned_text_files():
        text = path.read_text(encoding="utf-8")
        assert not dash.search(text), f"em/en dash in {path}"
        assert not drive_path.search(text), f"absolute drive path in {path}"
        assert "/Users/" not in text and "/home/" not in text, f"user path in {path}"
        assert "Bearer " not in text, f"bearer token in {path}"
        assert not secret_token.search(text), f"token-like value in {path}"


def test_fixture_json_has_no_em_or_en_dashes():
    dash = re.compile("[\u2013\u2014]")
    fixtures = ROOT / "tests" / "fixtures" / "harness_payloads"
    for path in fixtures.rglob("*.json"):
        text = path.read_text(encoding="utf-8")
        assert not dash.search(text), f"em/en dash in {path}"
        json.loads(text)


def test_packaging_ships_adapter_assets_and_lookup_order():
    pyproject = (ROOT / "pyproject.toml").read_text(encoding="utf-8")
    assert "[tool.hatch.build.targets.wheel.force-include]" in pyproject
    assert '"adapters" = "hivemind/adapters_assets"' in pyproject
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    assert "COPY adapters/ ./adapters/" in dockerfile
    roots = adapter_roots()
    assert roots, "adapter lookup must have candidate roots"
    package_assets = roots[0]
    assert package_assets.name == "adapters_assets"
    assert package_assets.parent.name == "hivemind"
    assert any(root.name == "adapters" and (root / "droid").is_dir() for root in roots)
    assert adapters_root().is_dir()
    for harness_id in HARNESS_IDS:
        spec = get_harness(harness_id)
        base = adapters_root() / spec.template_dir
        for filename in spec.template_files:
            assert (base / filename).is_file()
