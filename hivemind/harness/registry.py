"""Harness registry: canonical ids, aliases, and per-host adapter contracts.

A harness is a host agent product that exposes a hook/extension/plugin surface
for cooperative tool-boundary capture and guarding. A harness is NOT a worker
runtime: only harnesses with a real ``execute`` adapter may reference a
``worker_runtime``. Hook-only harnesses are never added to
``hivemind.runtime_registry.RUNTIME_FACTORIES``.
"""

from dataclasses import dataclass, field
from types import MappingProxyType

from . import tools

TRANSPORTS = frozenset({"command_hook", "extension", "plugin", "acp_client", "mcp_only"})
OUTPUT_FORMATS = frozenset({
    "droid_hook_specific", "claude_hook_specific", "raw_context",
    "hermes_context", "cline_stdout", "none",
})
DENY_OUTPUT_FORMATS = frozenset({"exit2", "cline_cancel", "cursor_deny", "antigravity_deny"})
CONTEXT_EVENTS = frozenset({"pre", "post", "session_start", "session_end"})
EVENT_KINDS = frozenset({"pre", "post", "session_start", "session_end"})

FLAG_KEYS = frozenset({
    "hook_interception", "session_start", "os_sandbox", "content_capture",
    "pause_resume", "tool_result_error_flag", "require_session_id", "live_validation",
})

# Explicit legacy alias table. Exactly one canonical snake_case id per harness.
ALIASES = {
    "oh-my-pi": "oh_my_pi",
}
# Hook configs historically used ``runtime`` values; both remain accepted and are
# mapped through this table (never guessed from payload content).
LEGACY_RUNTIME_ALIASES = {
    "droid": "droid",
    "oh-my-pi": "oh_my_pi",
    "oh_my_pi": "oh_my_pi",
}


def _freeze_map(mapping, name):
    if not isinstance(mapping, dict):
        raise ValueError(f"{name} must be a mapping")
    frozen = {}
    for key, value in mapping.items():
        if not isinstance(key, str) or not key:
            raise ValueError(f"{name} keys must be non-empty strings")
        frozen[key] = value
    return MappingProxyType(frozen)


def _freeze_tuple_map(mapping, name):
    if not isinstance(mapping, dict):
        raise ValueError(f"{name} must be a mapping")
    result = {}
    for key, value in mapping.items():
        if not isinstance(key, str) or not key:
            raise ValueError(f"{name} keys must be non-empty strings")
        if not isinstance(value, (tuple, list)) or any(
                not isinstance(item, str) or not item for item in value):
            raise ValueError(f"{name} values must be tuples of non-empty strings")
        result[key] = tuple(value)
    return MappingProxyType(result)


def _flags(**values):
    unknown = set(values) - FLAG_KEYS
    if unknown:
        raise ValueError("Unknown harness flags: " + ",".join(sorted(unknown)))
    merged = {key: False for key in FLAG_KEYS}
    for key, value in values.items():
        if type(value) is not bool:
            raise ValueError(f"Flag {key} must be a strict boolean")
        merged[key] = value
    return MappingProxyType(merged)


@dataclass(frozen=True)
class HarnessSpec:
    """Data-only contract for one host harness integration."""

    id: str
    display_name: str
    transport: str
    dialect: str
    output_format: str
    deny_output_format: str
    context_events: frozenset
    event_names: object
    event_fields: tuple
    field_aliases: object
    tool_classes: object
    read_path_fields: object
    write_extractors: object
    write_path_fields: object
    error_events: object
    install_target: str
    template_dir: str
    template_files: tuple
    mcp_support: str
    verified_versions: tuple
    flags: object
    worker_runtime: str | None = None
    notes: str = ""
    display_order: int = field(default=0, compare=False)

    def __post_init__(self):
        _validate_spec(self)


def _validate_spec(spec):
    if not isinstance(spec.id, str) or not spec.id or spec.id != spec.id.lower():
        raise ValueError("Harness id must be lowercase")
    if spec.transport not in TRANSPORTS:
        raise ValueError(f"Unknown transport for {spec.id}: {spec.transport}")
    if spec.output_format not in OUTPUT_FORMATS:
        raise ValueError(f"Unknown output format for {spec.id}: {spec.output_format}")
    if spec.deny_output_format not in DENY_OUTPUT_FORMATS:
        raise ValueError(f"Unknown deny output format for {spec.id}: {spec.deny_output_format}")
    if not spec.event_names:
        raise ValueError(f"Harness {spec.id} requires event_names")
    for kind, names in spec.event_names.items():
        if kind not in EVENT_KINDS:
            raise ValueError(f"Unknown event kind {kind} for {spec.id}")
        if not isinstance(names, tuple) or not names:
            raise ValueError(f"Event kind {kind} for {spec.id} needs native names")
    for kind in ("pre", "post", "session_start"):
        if kind not in spec.event_names:
            raise ValueError(f"Harness {spec.id} must map {kind}")
    if not isinstance(spec.event_fields, tuple) or not spec.event_fields:
        raise ValueError(f"Harness {spec.id} requires event_fields")
    for key in ("session_id", "tool_name", "tool_input", "call_id", "is_error", "cwd"):
        if key not in spec.field_aliases:
            raise ValueError(f"Harness {spec.id} missing field alias {key}")
    for native, canonical in spec.tool_classes.items():
        if not isinstance(native, str) or native != native.lower():
            raise ValueError(f"Tool class keys must be lowercase: {native}")
        if canonical not in tools.CANONICAL_TOOLS:
            raise ValueError(f"Unknown canonical tool {canonical} for {spec.id}")
    for canonical, extractor in spec.write_extractors.items():
        if canonical not in tools.WRITE_TOOLS:
            raise ValueError(f"Extractor key must be a canonical write tool: {canonical}")
        if extractor not in tools.EXTRACTORS:
            raise ValueError(f"Unknown extractor {extractor}")
    for canonical in spec.read_path_fields:
        if canonical not in tools.READ_TOOLS:
            raise ValueError(f"Read path fields key must be a canonical read tool: {canonical}")
    for native, value in spec.error_events.items():
        if type(value) is not bool:
            raise ValueError(f"error_events values must be strict booleans: {native}")
    if not spec.context_events <= CONTEXT_EVENTS:
        raise ValueError(f"Unknown context event for {spec.id}")
    if not isinstance(spec.verified_versions, tuple) or any(
            not isinstance(item, str) or not item for item in spec.verified_versions):
        raise ValueError("verified_versions must be a tuple of non-empty strings")
    if not isinstance(spec.template_files, tuple) or not spec.template_files:
        raise ValueError(f"Harness {spec.id} requires template_files")
    if any(not isinstance(name, str) or not name or "/" in name or "\\" in name or name in (".", "..")
           for name in spec.template_files):
        raise ValueError(f"Invalid template file name for {spec.id}")
    if not isinstance(spec.display_name, str) or not spec.display_name:
        raise ValueError("display_name is required")
    if not isinstance(spec.install_target, str) or not spec.install_target:
        raise ValueError("install_target is required")
    if not isinstance(spec.template_dir, str) or not spec.template_dir or "/" in spec.template_dir:
        raise ValueError("template_dir must be a single directory name")
    if not isinstance(spec.mcp_support, str) or not spec.mcp_support:
        raise ValueError("mcp_support is required")
    # Fail-closed safety invariants for every harness in the registry.
    if spec.flags.get("os_sandbox") is not False:
        raise ValueError("Harness specs may not claim an OS sandbox")
    if spec.flags.get("content_capture") is not False:
        raise ValueError("Harness specs may not claim file content capture")
    if spec.flags.get("live_validation") and not spec.verified_versions:
        raise ValueError("Verified versions are required for a live-validated harness")
    if not spec.flags.get("live_validation") and spec.verified_versions:
        raise ValueError("Unverified harness must not list verified versions")


def _spec(**kwargs):
    """Construct a normalized HarnessSpec with frozen nested mappings."""
    kwargs["event_names"] = _freeze_tuple_map(kwargs["event_names"], "event_names")
    kwargs["event_fields"] = tuple(kwargs["event_fields"])
    kwargs["field_aliases"] = _freeze_tuple_map(kwargs["field_aliases"], "field_aliases")
    kwargs["tool_classes"] = _freeze_map(
        {key.lower(): value for key, value in kwargs["tool_classes"].items()}, "tool_classes")
    kwargs["read_path_fields"] = _freeze_tuple_map(kwargs["read_path_fields"], "read_path_fields")
    kwargs["write_extractors"] = _freeze_map(kwargs["write_extractors"], "write_extractors")
    kwargs["write_path_fields"] = _freeze_tuple_map(kwargs["write_path_fields"], "write_path_fields")
    kwargs["error_events"] = _freeze_map(kwargs["error_events"], "error_events")
    kwargs["template_files"] = tuple(kwargs["template_files"])
    kwargs["verified_versions"] = tuple(kwargs["verified_versions"])
    kwargs["context_events"] = frozenset(kwargs["context_events"])
    if "flags" not in kwargs:
        kwargs["flags"] = _flags()
    elif not isinstance(kwargs["flags"], MappingProxyType):
        kwargs["flags"] = _flags(**kwargs["flags"])
    return HarnessSpec(**kwargs)


_DROID_READ = {"read": ("file_path", "path"), "grep": ("path",), "glob": ("folder",),
               "ls": ("directory_path",), "websearch": (), "fetchurl": ()}
_OMP_READ = {"read": ("file_path", "path"), "grep": ("path",), "glob": ("folder", "path"),
             "ls": ("directory_path", "path"), "websearch": (), "fetchurl": ()}
_CLAUDE_READ = {"read": ("file_path", "path"), "grep": ("path",), "glob": ("path", "folder"),
                "ls": ("path",), "websearch": (), "fetchurl": ()}
_CODEX_READ = {"read": ("path", "file_path"), "grep": ("path",), "glob": ("path",),
               "ls": ("path",), "websearch": (), "fetchurl": ()}
_CURSOR_READ = {"read": ("file_path", "path"), "grep": ("path",), "glob": ("path",),
                "ls": ("path",), "websearch": (), "fetchurl": ()}
_COPILOT_READ = {"read": ("file_path", "path"), "grep": ("path",), "glob": ("path",),
                 "ls": ("path",), "websearch": (), "fetchurl": ()}
_CLINE_READ = {"read": ("path", "file_path"), "grep": ("path",), "glob": ("path",),
               "ls": ("path",), "websearch": (), "fetchurl": ()}
_PI_READ = {"read": ("file_path", "path", "filePath"), "grep": ("path",), "glob": ("path",),
            "ls": ("path",), "websearch": (), "fetchurl": ()}
_OPENCODE_READ = {"read": ("filePath", "file_path", "path"), "grep": ("path", "filePath"),
                  "glob": ("path", "filePath"), "ls": ("path", "filePath"),
                  "websearch": (), "fetchurl": ()}
_HERMES_READ = {"read": ("path", "file_path"), "grep": ("path",), "glob": ("path",),
                "ls": ("path",), "websearch": (), "fetchurl": ()}
_ANTIGRAVITY_READ = {"read": ("Path", "path", "file_path"), "grep": ("Path", "path"),
                     "glob": ("Path", "path"), "ls": ("Path", "path"),
                     "websearch": (), "fetchurl": ()}

_DROID_WRITE = {"edit": ("file_path", "path"), "write": ("file_path", "path"),
                "create": ("file_path", "path"), "applypatch": ()}
_CLAUDE_WRITE = {"edit": ("file_path", "notebook_path", "path"), "write": ("file_path", "path"),
                 "create": ("file_path", "path"), "applypatch": ()}
_CURSOR_WRITE = {"edit": ("file_path", "path"), "write": ("file_path", "path"),
                 "create": ("file_path", "path"), "applypatch": ()}
_CLINE_WRITE = {"edit": ("path", "file_path"), "write": ("path", "file_path"),
                "create": ("path", "file_path"), "applypatch": ()}
_OPENCODE_WRITE = {"edit": ("filePath", "file_path", "path"), "write": ("filePath", "file_path", "path"),
                   "create": ("filePath", "file_path", "path"), "applypatch": ()}
_ANTIGRAVITY_WRITE = {"edit": ("Path", "path", "file_path"), "write": ("Path", "path", "file_path"),
                      "create": ("Path", "path", "file_path"), "applypatch": ()}

_DROID_EVENTS = {"pre": ("PreToolUse", "tool_call"), "post": ("PostToolUse", "tool_result"),
                 "session_start": ("SessionStart", "session_start")}
_CLAUDE_EVENTS = {"pre": ("PreToolUse",), "post": ("PostToolUse", "PostToolUseFailure"),
                  "session_start": ("SessionStart",), "session_end": ("SessionEnd",)}
_CODEX_EVENTS = {"pre": ("PreToolUse",), "post": ("PostToolUse",),
                 "session_start": ("SessionStart",), "session_end": ("SessionEnd",)}
_CURSOR_EVENTS = {"pre": ("preToolUse", "beforeShellExecution", "beforeReadFile"),
                  "post": ("postToolUse", "postToolUseFailure", "afterFileEdit"),
                  "session_start": ("sessionStart",), "session_end": ("sessionEnd",)}
_COPILOT_EVENTS = {
    "pre": ("preToolUse", "PreToolUse"),
    "post": ("postToolUse", "PostToolUse", "postToolUseFailure", "PostToolUseFailure"),
    "session_start": ("sessionStart", "SessionStart"),
    "session_end": ("sessionEnd", "SessionEnd"),
}
_CLINE_EVENTS = {
    "pre": ("PreToolUse", "preToolUse"),
    "post": ("PostToolUse", "postToolUse"),
    "session_start": ("TaskStart", "taskStart", "TaskResume", "taskResume"),
    "session_end": ("TaskComplete", "taskComplete", "TaskCancel", "taskCancel"),
}
_PI_EVENTS = {"pre": ("tool_call",), "post": ("tool_result",),
              "session_start": ("session_start",), "session_end": ("session_shutdown", "session_end")}
_OPENCODE_EVENTS = {
    "pre": ("tool.execute.before", "execute.before"),
    "post": ("tool.execute.after", "execute.after"),
    "session_start": ("session.start", "session.created", "session_start"),
    "session_end": ("session.end", "session.deleted"),
}
_DEEPSEEK_EVENTS = {"pre": ("PreToolUse", "tools/pre-execute"),
                    "post": ("PostToolUse", "tools/result"),
                    "session_start": ("SessionStart",), "session_end": ("SessionEnd",)}
_HERMES_EVENTS = {
    "pre": ("pre_tool_call", "PreToolUse"),
    "post": ("post_tool_call", "PostToolUse"),
    "session_start": ("session_start", "on_session_start", "SessionStart"),
    "session_end": ("session_end", "on_session_end", "SessionEnd"),
}
_ANTIGRAVITY_EVENTS = {"pre": ("PreToolUse",), "post": ("PostToolUse",),
                       "session_start": ("SessionStart",)}

_DROID_TOOLS = {
    "read": "read", "grep": "grep", "glob": "glob", "ls": "ls",
    "websearch": "websearch", "fetchurl": "fetchurl", "toolsearch": "toolsearch",
    "edit": "edit", "write": "write", "create": "create",
    "applypatch": "applypatch", "apply_patch": "applypatch", "execute": "execute", "skill": "skill",
}
_CLAUDE_TOOLS = {
    "read": "read", "read_file": "read", "grep": "grep", "glob": "glob", "ls": "ls",
    "websearch": "websearch", "webfetch": "fetchurl", "fetchurl": "fetchurl",
    "toolsearch": "toolsearch",
    "write": "write", "edit": "edit", "multiedit": "edit", "notebookedit": "edit",
    "create": "create", "applypatch": "applypatch", "apply_patch": "applypatch",
    "bash": "execute", "killshell": "execute", "task": "execute", "skill": "skill",
}
_CODEX_TOOLS = {
    "read_file": "read", "read": "read", "view_image": "read",
    "grep": "grep", "glob": "glob", "ls": "ls",
    "web_search": "websearch", "websearch": "websearch", "web_fetch": "fetchurl",
    "write_file": "write", "write": "write", "edit_file": "edit", "edit": "edit",
    "create_file": "create", "apply_patch": "applypatch", "applypatch": "applypatch",
    "shell": "execute", "shell_command": "execute", "exec_command": "execute",
    "local_shell": "execute", "unified_exec": "execute", "container.exec": "execute",
}
_CURSOR_TOOLS = {
    "read": "read", "read_file": "read", "grep": "grep", "grep_search": "grep",
    "glob": "glob", "glob_file_search": "glob", "ls": "ls", "list_dir": "ls",
    "webfetch": "fetchurl", "web_fetch": "fetchurl", "websearch": "websearch", "web_search": "websearch",
    "write": "write", "write_file": "write", "edit": "edit", "edit_file": "edit",
    "str_replace": "edit", "create": "create", "applypatch": "applypatch", "apply_patch": "applypatch",
    "shell": "execute", "bash": "execute", "terminal": "execute", "run_terminal_cmd": "execute",
}
_COPILOT_TOOLS = {
    "view": "read", "read": "read", "read_file": "read", "grep": "grep", "grep_search": "grep",
    "glob": "glob", "ls": "ls", "list_dir": "ls",
    "web_fetch": "fetchurl", "fetch": "fetchurl", "webfetch": "fetchurl",
    "web_search": "websearch", "websearch": "websearch",
    "write": "write", "write_file": "write", "create": "create",
    "edit": "edit", "edit_file": "edit", "str_replace_editor": "edit",
    "apply_patch": "applypatch", "applypatch": "applypatch",
    "bash": "execute", "shell": "execute", "powershell": "execute", "run_in_terminal": "execute",
}
_CLINE_TOOLS = {
    "read_file": "read", "list_files": "ls", "search_files": "grep",
    "list_code_definition_names": "grep",
    "write_to_file": "write", "replace_in_file": "edit", "edit_file": "edit",
    "execute_command": "execute", "browser_action": "execute",
}
_PI_TOOLS = {
    "read": "read", "grep": "grep", "glob": "glob", "ls": "ls",
    "web_fetch": "fetchurl", "fetch": "fetchurl", "webfetch": "fetchurl",
    "web_search": "websearch", "websearch": "websearch",
    "write": "write", "edit": "edit", "create": "create",
    "apply_patch": "applypatch", "applypatch": "applypatch",
    "bash": "execute", "shell": "execute", "task": "execute",
}
_OPENCODE_TOOLS = {
    "read": "read", "grep": "grep", "glob": "glob", "ls": "ls", "list": "ls",
    "webfetch": "fetchurl", "web_fetch": "fetchurl", "websearch": "websearch", "web_search": "websearch",
    "write": "write", "edit": "edit", "patch": "applypatch", "apply_patch": "applypatch",
    "bash": "execute", "shell": "execute", "task": "execute",
}
_DEEPSEEK_TOOLS = {**_CLAUDE_TOOLS, "write_file": "write", "edit_file": "edit", "shell": "execute"}
_HERMES_TOOLS = {
    "read_file": "read", "read": "read", "search_files": "grep", "grep": "grep",
    "glob": "glob", "ls": "ls", "web_search": "websearch", "websearch": "websearch",
    "web_extract": "fetchurl", "web_fetch": "fetchurl",
    "write_file": "write", "write": "write", "edit_file": "edit", "edit": "edit",
    "patch": "applypatch", "apply_patch": "applypatch",
    "terminal": "execute", "bash": "execute", "execute_code": "execute",
}
_ANTIGRAVITY_TOOLS = {
    "read_file": "read", "search_web": "websearch", "websearch": "websearch",
    "write_file": "write", "edit_file": "edit",
    "run_command": "execute", "manage_task": "execute", "schedule": "execute",
}

HARNESSES = {}


def _register(spec):
    if spec.id in HARNESSES:
        raise ValueError(f"Duplicate harness id: {spec.id}")
    HARNESSES[spec.id] = spec


_register(_spec(
    id="droid", display_name="Factory Droid", transport="command_hook", dialect="droid",
    output_format="droid_hook_specific", deny_output_format="exit2", context_events={"pre"},
    event_names=_DROID_EVENTS, event_fields=("hook_event_name", "type"),
    field_aliases={"session_id": ("session_id",), "tool_name": ("tool_name", "toolName"),
                   "tool_input": ("tool_input", "input"), "call_id": ("toolCallId", "tool_use_id"),
                   "is_error": ("isError",), "cwd": ("cwd",)},
    tool_classes=_DROID_TOOLS, read_path_fields=_DROID_READ,
    write_extractors={"edit": "single_path", "write": "single_path",
                      "create": "single_path", "applypatch": "apply_patch"},
    write_path_fields=_DROID_WRITE, error_events={},
    install_target=".factory/settings.json (merge through Droid's /hooks manager)",
    template_dir="droid", template_files=("README.md", "config.example.json", "hooks.example.json"),
    mcp_support="none", verified_versions=("0.233.0",),
    flags=_flags(hook_interception=True, session_start=True, pause_resume=True,
                 tool_result_error_flag=False, require_session_id=False, live_validation=True),
    worker_runtime="factory",
    notes="Legacy Droid command hook contract. isError is not a reliable success flag.",
))

_register(_spec(
    id="oh_my_pi", display_name="Oh my Pi", transport="extension", dialect="oh_my_pi",
    output_format="raw_context", deny_output_format="exit2", context_events={"pre"},
    event_names=_DROID_EVENTS, event_fields=("type", "hook_event_name"),
    field_aliases={"session_id": ("session_id",), "tool_name": ("toolName", "tool_name"),
                   "tool_input": ("input", "tool_input"), "call_id": ("toolCallId", "tool_call_id", "tool_use_id"),
                   "is_error": ("isError",), "cwd": ("cwd",)},
    tool_classes={**_DROID_TOOLS, "write": "write", "edit": "edit"},
    read_path_fields=_OMP_READ,
    write_extractors={"edit": "single_path", "write": "single_path",
                      "create": "single_path", "applypatch": "apply_patch"},
    write_path_fields=_DROID_WRITE, error_events={},
    install_target="omp --extension <path>/adapters/oh-my-pi/hivemind.ts",
    template_dir="oh-my-pi", template_files=("README.md", "config.example.json", "hivemind.ts"),
    mcp_support="json", verified_versions=("18.3.2",),
    flags=_flags(hook_interception=True, session_start=True, pause_resume=True,
                 tool_result_error_flag=True, require_session_id=False, live_validation=True),
    worker_runtime="oh_my_pi",
    notes="Legacy Oh my Pi extension contract; tool_result isError is a reliable success flag.",
))

_register(_spec(
    id="claude_code", display_name="Claude Code", transport="command_hook", dialect="claude",
    output_format="claude_hook_specific", deny_output_format="exit2", context_events={"pre"},
    event_names=_CLAUDE_EVENTS, event_fields=("hook_event_name",),
    field_aliases={"session_id": ("session_id",), "tool_name": ("tool_name",),
                   "tool_input": ("tool_input",), "call_id": ("tool_use_id", "tool_call_id"),
                   "is_error": ("is_error",), "cwd": ("cwd",)},
    tool_classes=_CLAUDE_TOOLS, read_path_fields=_CLAUDE_READ,
    write_extractors={"edit": "multi_edit", "write": "single_path",
                      "create": "single_path", "applypatch": "apply_patch"},
    write_path_fields=_CLAUDE_WRITE,
    error_events={"PostToolUse": False, "PostToolUseFailure": True},
    install_target=".claude/settings.json (project) or ~/.claude/settings.json (user)",
    template_dir="claude_code",
    template_files=("README.md", "config.example.json", "settings.example.json"),
    mcp_support="json", verified_versions=(),
    flags=_flags(hook_interception=True, session_start=True, pause_resume=True,
                 tool_result_error_flag=False, require_session_id=True, live_validation=False),
    notes="Documented hook contract only; not validated against a live Claude Code install.",
))

_register(_spec(
    id="codex", display_name="Codex CLI", transport="command_hook", dialect="codex",
    output_format="claude_hook_specific", deny_output_format="exit2", context_events={"pre"},
    event_names=_CODEX_EVENTS, event_fields=("hook_event_name", "type"),
    field_aliases={"session_id": ("session_id",), "tool_name": ("tool_name",),
                   "tool_input": ("tool_input",), "call_id": ("tool_use_id", "tool_call_id", "call_id"),
                   "is_error": ("is_error",), "cwd": ("cwd",)},
    tool_classes=_CODEX_TOOLS, read_path_fields=_CODEX_READ,
    write_extractors={"edit": "multi_edit", "write": "single_path",
                      "create": "single_path", "applypatch": "apply_patch"},
    write_path_fields=_CLAUDE_WRITE, error_events={},
    install_target=".codex/hooks.json (trusted project) or $CODEX_HOME/hooks.json (~/.codex/hooks.json)",
    template_dir="codex", template_files=("README.md", "config.example.json",
                                          "hooks.example.json", "config.example.toml"),
    mcp_support="toml", verified_versions=(),
    flags=_flags(hook_interception=True, session_start=True, pause_resume=True,
                 tool_result_error_flag=True, require_session_id=True, live_validation=False),
    notes="Documented hook contract only; exact structured output fields and native tool names VERIFY.",
))

_register(_spec(
    id="cursor", display_name="Cursor / Grok Build", transport="command_hook", dialect="cursor",
    output_format="none", deny_output_format="cursor_deny", context_events=set(),
    event_names=_CURSOR_EVENTS, event_fields=("hook_event_name", "type", "event"),
    field_aliases={"session_id": ("conversation_id", "session_id", "sessionId"),
                   "tool_name": ("tool_name", "toolName"), "tool_input": ("tool_input", "toolInput"),
                   "call_id": ("tool_use_id", "toolUseId", "toolCallId", "call_id"),
                   "is_error": ("is_error", "isError"), "cwd": ("cwd",)},
    tool_classes=_CURSOR_TOOLS, read_path_fields=_CURSOR_READ,
    write_extractors={"edit": "multi_edit", "write": "single_path",
                      "create": "single_path", "applypatch": "apply_patch"},
    write_path_fields=_CURSOR_WRITE,
    error_events={"postToolUse": False, "postToolUseFailure": True},
    install_target=".cursor/hooks.json (project) or ~/.cursor/hooks.json (user)",
    template_dir="cursor", template_files=("README.md", "config.example.json", "hooks.example.json"),
    mcp_support="json", verified_versions=(),
    flags=_flags(hook_interception=True, session_start=True, pause_resume=True,
                 tool_result_error_flag=False, require_session_id=True, live_validation=False),
    notes="Editor/CLI hooks.json contract only; exact response schema and context injection VERIFY.",
))

_register(_spec(
    id="copilot_cli", display_name="GitHub Copilot CLI", transport="command_hook", dialect="copilot_cli",
    output_format="claude_hook_specific", deny_output_format="exit2", context_events={"pre"},
    event_names=_COPILOT_EVENTS, event_fields=("hook_event_name", "type", "event"),
    field_aliases={"session_id": ("session_id", "sessionId", "sessionID"),
                   "tool_name": ("tool_name", "toolName"), "tool_input": ("tool_input", "toolInput"),
                   "call_id": ("tool_use_id", "toolUseId", "toolCallId", "tool_call_id"),
                   "is_error": ("is_error", "isError"), "cwd": ("cwd", "workingDirectory")},
    tool_classes=_COPILOT_TOOLS, read_path_fields=_COPILOT_READ,
    write_extractors={"edit": "multi_edit", "write": "single_path",
                      "create": "single_path", "applypatch": "apply_patch"},
    write_path_fields=_CLAUDE_WRITE,
    error_events={"postToolUse": False, "postToolUseFailure": True,
                  "PostToolUse": False, "PostToolUseFailure": True},
    install_target=".github/hooks/hivemind.json (repository) or ~/.copilot/hooks/*.json (user)",
    template_dir="copilot_cli", template_files=("README.md", "config.example.json", "hooks.example.json"),
    mcp_support="json", verified_versions=(),
    flags=_flags(hook_interception=True, session_start=True, pause_resume=True,
                 tool_result_error_flag=False, require_session_id=True, live_validation=False),
    notes="Documented hooks.json contract only; full outcome JSON schema and plugin hook reliability VERIFY.",
))

_register(_spec(
    id="cline", display_name="Cline", transport="command_hook", dialect="cline",
    output_format="cline_stdout", deny_output_format="cline_cancel", context_events={"pre"},
    event_names=_CLINE_EVENTS, event_fields=("hookName", "hook_event_name", "event", "type"),
    field_aliases={"session_id": ("taskId", "task_id", "session_id", "sessionId"),
                   "tool_name": ("tool", "tool_name", "toolName"),
                   "tool_input": ("parameters", "tool_input", "toolInput", "input"),
                   "call_id": ("toolUseId", "tool_use_id", "toolCallId", "call_id"),
                   "is_error": ("is_error",), "cwd": ("workspacePath", "cwd")},
    tool_classes=_CLINE_TOOLS, read_path_fields=_CLINE_READ,
    write_extractors={"edit": "multi_edit", "write": "single_path",
                      "create": "single_path", "applypatch": "apply_patch"},
    write_path_fields=_CLINE_WRITE, error_events={},
    install_target=".clinerules/hooks/ (project) or ~/.cline/hooks (CLI --hooks-dir)",
    template_dir="cline",
    template_files=("README.md", "config.example.json", "hooks.example.json", "hivemind-hook.example.sh"),
    mcp_support="json", verified_versions=(),
    flags=_flags(hook_interception=True, session_start=True, pause_resume=True,
                 tool_result_error_flag=False, require_session_id=True, live_validation=False),
    notes="Hook scripts read a nested camelCase hook object; subagent hook coverage VERIFY.",
))

_register(_spec(
    id="pi", display_name="Pi (Earendil)", transport="extension", dialect="pi",
    output_format="raw_context", deny_output_format="exit2", context_events={"pre"},
    event_names=_PI_EVENTS, event_fields=("type", "hook_event_name"),
    field_aliases={"session_id": ("session_id", "sessionId"),
                   "tool_name": ("toolName", "tool_name", "name"),
                   "tool_input": ("input", "tool_input", "arguments", "args"),
                   "call_id": ("toolCallId", "tool_call_id", "call_id", "tool_use_id"),
                   "is_error": ("isError", "is_error"), "cwd": ("cwd",)},
    tool_classes=_PI_TOOLS, read_path_fields=_PI_READ,
    write_extractors={"edit": "multi_edit", "write": "single_path",
                      "create": "single_path", "applypatch": "apply_patch"},
    write_path_fields=_CURSOR_WRITE, error_events={},
    install_target="~/.pi/agent/extensions/ or .pi/extensions/",
    template_dir="pi", template_files=("README.md",), mcp_support="json", verified_versions=(),
    flags=_flags(hook_interception=True, session_start=True, pause_resume=True,
                 tool_result_error_flag=True, require_session_id=True, live_validation=False),
    notes="Kernel and fixtures only; adapter extension is owned by a parallel batch.",
))

_register(_spec(
    id="opencode", display_name="OpenCode", transport="plugin", dialect="opencode",
    output_format="none", deny_output_format="exit2", context_events=set(),
    event_names=_OPENCODE_EVENTS, event_fields=("type", "event", "hook", "hook_event_name"),
    field_aliases={"session_id": ("sessionID", "session_id", "sessionId"),
                   "tool_name": ("tool", "toolName", "tool_name", "name"),
                   "tool_input": ("args", "input", "tool_input", "arguments"),
                   "call_id": ("callID", "call_id", "toolCallId", "tool_use_id"),
                   "is_error": ("isError", "is_error"), "cwd": ("cwd", "directory")},
    tool_classes=_OPENCODE_TOOLS, read_path_fields=_OPENCODE_READ,
    write_extractors={"edit": "multi_edit", "write": "single_path",
                      "create": "single_path", "applypatch": "apply_patch"},
    write_path_fields=_OPENCODE_WRITE, error_events={},
    install_target=".opencode/plugins/ declared in opencode.json(c)",
    template_dir="opencode", template_files=("README.md",), mcp_support="json", verified_versions=(),
    flags=_flags(hook_interception=True, session_start=True, pause_resume=True,
                 tool_result_error_flag=True, require_session_id=True, live_validation=False),
    notes="Kernel and fixtures only; V2 plugin hook names VERIFY.",
))

_register(_spec(
    id="deepseek_harness", display_name="DeepSeek Harness (dsh)", transport="plugin", dialect="claude",
    output_format="claude_hook_specific", deny_output_format="exit2", context_events={"pre"},
    event_names=_DEEPSEEK_EVENTS, event_fields=("hook_event_name", "type"),
    field_aliases={"session_id": ("session_id",), "tool_name": ("tool_name",),
                   "tool_input": ("tool_input",),
                   "call_id": ("tool_use_id", "tool_call_id", "call_id", "toolCallId"),
                   "is_error": ("is_error", "isError"), "cwd": ("cwd",)},
    tool_classes=_DEEPSEEK_TOOLS, read_path_fields=_CLAUDE_READ,
    write_extractors={"edit": "multi_edit", "write": "single_path",
                      "create": "single_path", "applypatch": "apply_patch"},
    write_path_fields=_CLAUDE_WRITE, error_events={},
    install_target="@deepseek-ai/dsh-hooks-claude-code hooks.json or native Cordis plugin",
    template_dir="deepseek_harness", template_files=("README.md",), mcp_support="plugin",
    verified_versions=(),
    flags=_flags(hook_interception=True, session_start=True, pause_resume=True,
                 tool_result_error_flag=True, require_session_id=True, live_validation=False),
    notes="Kernel and fixtures only; fixtures follow the Claude-compatible hook bridge shape.",
))

_register(_spec(
    id="hermes", display_name="Hermes Agent", transport="plugin", dialect="hermes",
    output_format="hermes_context", deny_output_format="exit2", context_events={"pre"},
    event_names=_HERMES_EVENTS, event_fields=("hook_event_name", "event", "type", "hook"),
    field_aliases={"session_id": ("session_id", "conversation_id", "sessionId"),
                   "tool_name": ("tool_name", "toolName"), "tool_input": ("tool_input", "toolInput", "arguments"),
                   "call_id": ("tool_call_id", "call_id", "tool_use_id", "toolCallId"),
                   "is_error": ("is_error", "isError"), "cwd": ("cwd", "working_directory")},
    tool_classes=_HERMES_TOOLS, read_path_fields=_HERMES_READ,
    write_extractors={"edit": "multi_edit", "write": "single_path",
                      "create": "single_path", "applypatch": "apply_patch"},
    write_path_fields=_CLINE_WRITE, error_events={},
    install_target="~/.hermes/config.yaml hooks: block or ~/.hermes/plugins/<name>/",
    template_dir="hermes", template_files=("README.md",), mcp_support="yaml", verified_versions=(),
    flags=_flags(hook_interception=True, session_start=True, pause_resume=True,
                 tool_result_error_flag=False, require_session_id=True, live_validation=False),
    notes="Kernel and fixtures only; shell hook contract fails open unless fail_closed is set.",
))

_register(_spec(
    id="antigravity", display_name="Antigravity CLI (+ Antigravity)", transport="command_hook",
    dialect="antigravity", output_format="none", deny_output_format="antigravity_deny",
    context_events=set(),
    event_names=_ANTIGRAVITY_EVENTS, event_fields=("hookEventName", "hook_event_name", "type"),
    field_aliases={"session_id": ("conversationId", "conversation_id", "session_id"),
                   "tool_name": ("name", "tool_name", "toolName"), "tool_input": ("args", "tool_input"),
                   "call_id": ("id", "tool_use_id"), "is_error": ("isError", "is_error"),
                   "cwd": ("cwd",)},
    tool_classes=_ANTIGRAVITY_TOOLS, read_path_fields=_ANTIGRAVITY_READ,
    write_extractors={"edit": "multi_edit", "write": "single_path",
                      "create": "single_path", "applypatch": "apply_patch"},
    write_path_fields=_ANTIGRAVITY_WRITE, error_events={},
    install_target=".agents/hooks.json (workspace) or ~/.gemini/config/hooks.json (global)",
    template_dir="antigravity", template_files=("README.md",), mcp_support="plugin",
    verified_versions=(),
    flags=_flags(hook_interception=True, session_start=True, pause_resume=True,
                 tool_result_error_flag=False, require_session_id=True, live_validation=False),
    notes="Kernel and fixtures only; nested toolCall args use PascalCase keys.",
))

# Preserve explicit batch display order in a stable, testable list.
_HARNESS_ORDER = (
    "droid", "oh_my_pi", "claude_code", "codex", "cursor", "copilot_cli", "cline",
    "pi", "opencode", "deepseek_harness", "hermes", "antigravity",
)
HARNESSES = {harness_id: HARNESSES[harness_id] for harness_id in _HARNESS_ORDER}


def canonical_harness_id(value):
    """Resolve an id or explicit legacy alias; never guesses from payload data."""
    if not isinstance(value, str) or not value.strip():
        raise ValueError("Harness must be a non-empty string")
    key = value.strip()
    return ALIASES.get(key, key)


def get_harness(harness_id):
    key = canonical_harness_id(harness_id)
    spec = HARNESSES.get(key)
    if spec is None:
        raise ValueError("Unknown harness")
    return spec


def harness_ids():
    return tuple(HARNESSES)


def list_harnesses(transport=None):
    specs = list(HARNESSES.values())
    if transport is not None:
        specs = [spec for spec in specs if spec.transport == transport]
    return tuple(specs)


def resolve_harness(config, override=None):
    """Resolve the trusted harness selection from config and optional CLI override.

    Precedence: explicit ``config["harness"]`` over legacy ``config["runtime"]``.
    Selecting two different harnesses (including via a conflicting CLI override)
    fails closed. Payload data is never an input to this function.
    """
    if not isinstance(config, dict):
        raise ValueError("Hook config must be an object")
    selected = None
    if config.get("harness") is not None:
        selected = canonical_harness_id(config["harness"])
        get_harness(selected)
    if config.get("runtime") is not None:
        runtime_id = canonical_harness_id(config["runtime"])
        get_harness(runtime_id)
        if selected is None:
            selected = runtime_id
        elif selected != runtime_id:
            raise ValueError("Conflicting harness and legacy runtime configuration")
    if override is not None:
        override_id = canonical_harness_id(override)
        get_harness(override_id)
        if selected is None:
            selected = override_id
        elif selected != override_id:
            raise ValueError("Conflicting harness configuration")
    if selected is None:
        selected = "droid"
    return get_harness(selected)
