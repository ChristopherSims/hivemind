import json
from pathlib import Path

import pytest

from hivemind.harness import HARNESSES, WRITE_TOOLS, canonical_tool, mutation_paths_for, read_target
from hivemind.harness.dialects import normalize_event
from hivemind.harness.tools import (
    EXECUTE_TOOLS,
    MAX_PATCH_CHARS,
    MAX_PATHS,
    ToolInputError,
    canonical_tool as direct_canonical_tool,
    extract_apply_patch,
    extract_multi_edit,
    extract_single_path,
    extract_unified_diff,
)

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "harness_payloads"
HARNESS_IDS = tuple(HARNESSES)


def fixture(harness_id, name):
    if not name.endswith(".json"):
        name += ".json"
    return json.loads((FIXTURES / harness_id / name).read_text(encoding="utf-8"))


def test_canonical_tool_maps_documented_native_names():
    cases = {
        "droid": {"Read": "read", "Grep": "grep", "Glob": "glob", "LS": "ls",
                  "WebSearch": "websearch", "FetchUrl": "fetchurl", "Edit": "edit",
                  "Write": "write", "Create": "create", "ApplyPatch": "applypatch",
                  "Execute": "execute", "CustomTool": None},
        "oh_my_pi": {"read": "read", "write": "write", "edit": "edit",
                     "apply_patch": "applypatch", "Execute": "execute", "custom": None},
        "claude_code": {"Read": "read", "Grep": "grep", "Glob": "glob", "LS": "ls",
                        "WebFetch": "fetchurl", "WebSearch": "websearch", "Write": "write",
                        "Edit": "edit", "MultiEdit": "edit", "NotebookEdit": "edit",
                        "Bash": "execute", "KillShell": "execute", "Task": "execute",
                        "CustomMutation": None},
        "codex": {"apply_patch": "applypatch", "shell": "execute", "shell_command": "execute",
                  "exec_command": "execute", "read_file": "read", "view_image": "read",
                  "CustomMutation": None},
        "cursor": {"Edit": "edit", "Write": "write", "Shell": "execute", "Bash": "execute",
                   "str_replace": "edit", "CustomMutation": None},
        "copilot_cli": {"view": "read", "edit": "edit", "str_replace_editor": "edit",
                        "bash": "execute", "powershell": "execute", "CustomMutation": None},
        "cline": {"read_file": "read", "list_files": "ls", "search_files": "grep",
                  "write_to_file": "write", "replace_in_file": "edit",
                  "execute_command": "execute", "browser_action": "execute",
                  "use_mcp_tool": None, "attempt_completion": None},
        "pi": {"read": "read", "edit": "edit", "write": "write", "bash": "execute",
               "CustomMutation": None},
        "opencode": {"read": "read", "edit": "edit", "write": "write", "bash": "execute",
                     "patch": "applypatch", "CustomMutation": None},
        "deepseek_harness": {"Read": "read", "Edit": "edit", "Bash": "execute",
                             "write_file": "write", "apply_patch": "applypatch",
                             "CustomMutation": None},
        "hermes": {"read_file": "read", "write_file": "write", "patch": "applypatch",
                   "terminal": "execute", "execute_code": "execute", "CustomMutation": None},
        "antigravity": {"read_file": "read", "write_file": "write", "edit_file": "edit",
                        "run_command": "execute", "call_mcp_tool": None,
                        "CustomMutation": None},
    }
    for harness_id, mapping in cases.items():
        spec = HARNESSES[harness_id]
        for native, expected in mapping.items():
            assert canonical_tool(spec, native) == expected, (harness_id, native)
            assert canonical_tool(spec, native.upper()) == expected, (harness_id, native)


def test_canonical_tool_never_guesses_or_maps_non_strings():
    spec = HARNESSES["claude_code"]
    for value in ("", "   ", None, 5, ["Read"], {"name": "Read"}):
        assert canonical_tool(spec, value) is None
    assert direct_canonical_tool(None, "Read") == "read"
    assert direct_canonical_tool(None, "Execute") == "execute"
    assert direct_canonical_tool(None, "AnythingElse") is None


@pytest.mark.parametrize("harness_id", HARNESS_IDS)
def test_fixture_write_tools_extract_bounded_paths(harness_id):
    spec = HARNESSES[harness_id]
    event = normalize_event(spec, fixture(harness_id, "pre_edit.json"))
    canonical = canonical_tool(spec, event.tool_name)
    assert canonical in WRITE_TOOLS
    paths = mutation_paths_for(spec, canonical, event.tool_input)
    assert isinstance(paths, list) and paths
    assert any(path.endswith("src/header/index.ts") for path in paths)
    assert len(paths) <= MAX_PATHS


@pytest.mark.parametrize("harness_id", HARNESS_IDS)
def test_fixture_read_tools_resolve_workspace_paths(harness_id):
    spec = HARNESSES[harness_id]
    event = normalize_event(spec, fixture(harness_id, "pre_read.json"))
    canonical = canonical_tool(spec, event.tool_name)
    assert canonical == "read"
    path = read_target(spec, canonical, event.tool_input)
    assert isinstance(path, str)
    assert path.endswith("src/header/index.ts")


@pytest.mark.parametrize("harness_id", HARNESS_IDS)
def test_fixture_shell_and_unknown_tools_are_fail_closed(harness_id):
    spec = HARNESSES[harness_id]
    shell_event = normalize_event(spec, fixture(harness_id, "pre_shell.json"))
    shell_tool = canonical_tool(spec, shell_event.tool_name)
    assert shell_tool in EXECUTE_TOOLS
    with pytest.raises(ToolInputError):
        mutation_paths_for(spec, shell_tool, shell_event.tool_input)
    unknown_event = normalize_event(spec, fixture(harness_id, "unknown_tool.json"))
    assert canonical_tool(spec, unknown_event.tool_name) is None
    with pytest.raises(ToolInputError):
        mutation_paths_for(spec, None, unknown_event.tool_input)
    with pytest.raises(ToolInputError):
        mutation_paths_for(spec, "read", {"file_path": "a"})


def test_single_path_extractor_bounds_and_rejects_bad_shapes():
    assert extract_single_path({"file_path": " src/a.ts "}, ("file_path", "path")) == ["src/a.ts"]
    assert extract_single_path({"path": "src/b.ts"}, ("file_path", "path")) == ["src/b.ts"]
    for value in ({}, {"file_path": ""}, {"file_path": "   "}, {"file_path": 5},
                  {"file_path": None}, "raw", None, ["x"]):
        with pytest.raises(ToolInputError):
            extract_single_path(value, ("file_path", "path"))


def test_multi_edit_extractor_collects_and_bounds_every_path():
    value = {"file_path": "src/a.ts", "edits": [
        {"file_path": "src/a.ts"}, {"file_path": "src/b.ts"}]}
    assert extract_multi_edit(value, ("file_path", "path")) == ["src/a.ts", "src/b.ts"]
    assert extract_multi_edit({"edits": [{"path": "src/c.ts"}]}, ("file_path", "path")) == ["src/c.ts"]
    assert extract_multi_edit({"file_path": "src/only.ts"}, ("file_path", "path")) == ["src/only.ts"]
    too_many = {"edits": [{"file_path": f"src/f{index}.ts"} for index in range(MAX_PATHS + 1)]}
    for bad in (too_many, {"edits": "not-a-list"}, {"edits": ["not-an-object"]},
                {"edits": [{}]}, {"edits": [{"file_path": 5}]}, {"file_path": 5}, {}, "raw"):
        with pytest.raises(ToolInputError):
            extract_multi_edit(bad, ("file_path", "path"))


def test_apply_patch_extractor_requires_bounded_envelope():
    patch = ("*** Begin Patch\n*** Update File: src/a.ts\n*** Move to: src/b.ts\n@@\n"
             "-old\n+new\n*** Add File: src/c.ts\n+x\n*** Delete File: src/d.ts\n"
             "*** End Patch")
    expected = ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"]
    for value in (patch, {"patch": patch}, {"input": patch}):
        assert extract_apply_patch(value, ()) == expected
    too_many = ("*** Begin Patch\n" + "".join(
        f"*** Add File: src/f{index}.ts\n" for index in range(MAX_PATHS + 1)) + "*** End Patch")
    for bad in ("not a patch", {"patch": "*** Begin Patch\n*** Run: x\n*** End Patch"},
                "*** Begin Patch\n*** End Patch", {"unknown": patch}, {"patch": 5},
                "*** Begin Patch\n*** Add File: \n*** End Patch",
                "*** Begin Patch\n*** Update File: src/a.ts\n*** End Patch extra",
                too_many):
        with pytest.raises(ToolInputError):
            extract_apply_patch(bad, ())
    with pytest.raises(ToolInputError):
        extract_apply_patch("*** Begin Patch\n" + "x" * MAX_PATCH_CHARS + "\n*** End Patch", ())


def test_unified_diff_extractor_uses_bounded_headers_only():
    diff = ("--- a/src/a.ts\t2026-01-01\n+++ b/src/a.ts\t2026-01-02\n@@ -1 +1 @@\n"
            "-old\n+new\n--- /dev/null\n+++ b/src/new.ts\n--- a/src/deleted.ts\n+++ /dev/null\n")
    assert extract_unified_diff(diff, ()) == ["src/a.ts", "src/new.ts", "src/deleted.ts"]
    assert extract_unified_diff({"diff": "--- a/x.ts\n+++ b/x.ts\n"}, ()) == ["x.ts"]
    assert extract_unified_diff({"content": "--- old/path.ts\n+++ new/path.ts\n"}, ()) == [
        "old/path.ts", "new/path.ts"]
    many = "".join(f"--- a/src/f{index}.ts\n+++ b/src/f{index}.ts\n" for index in range(MAX_PATHS + 1))
    for bad in ("garbage", {}, {"patch": 5}, "--- \n+++ \n", many):
        with pytest.raises(ToolInputError):
            extract_unified_diff(bad, ())


def test_read_target_defaults_and_rejections():
    for harness_id in HARNESS_IDS:
        spec = HARNESSES[harness_id]
        assert read_target(spec, "grep", {}) == "."
        assert read_target(spec, "glob", {}) == "."
        assert read_target(spec, "ls", {}) == "."
        assert read_target(spec, "websearch", {"query": "x"}) is None
        assert read_target(spec, "fetchurl", {"url": "https://example.com"}) is None
        with pytest.raises(ToolInputError):
            read_target(spec, "read", {})
        with pytest.raises(ToolInputError):
            read_target(spec, "read", {"file_path": 5})
        with pytest.raises(ToolInputError):
            read_target(spec, "read", "not-a-dict")
        with pytest.raises(ToolInputError):
            read_target(spec, "execute", {"command": "x"})
