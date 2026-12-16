"""Canonical tool normalization and bounded mutation-path extraction.

Native harness tool names are mapped to the small governed vocabulary already
used by ``hivemind.control_capture._TOOL_MAP``. Host-specific product names never
enter that authority map. Unknown tools and shell/process/delegated tools are
kept fail-closed: they never resolve to a read class and never produce a bounded
mutation path list.
"""

MAX_PATHS = 64
MAX_PATCH_CHARS = 4 * 1024 * 1024

READ_TOOLS = frozenset({"read", "grep", "glob", "ls", "websearch", "fetchurl"})
WRITE_TOOLS = frozenset({"edit", "write", "create", "applypatch"})
EXECUTE_TOOLS = frozenset({"execute", "skill"})
DISCOVER_TOOLS = frozenset({"toolsearch"})
CANONICAL_TOOLS = READ_TOOLS | WRITE_TOOLS | EXECUTE_TOOLS | DISCOVER_TOOLS

DEFAULT_READ_FIELDS = {
    "read": ("file_path", "path"),
    "grep": ("path",),
    "glob": ("folder", "path"),
    "ls": ("directory_path", "path"),
    "websearch": (),
    "fetchurl": (),
}

DEFAULT_WRITE_FIELDS = {
    "edit": ("file_path", "path"),
    "write": ("file_path", "path"),
    "create": ("file_path", "path"),
    "applypatch": (),
}

DEFAULT_WRITE_EXTRACTORS = {
    "edit": "single_path",
    "write": "single_path",
    "create": "single_path",
    "applypatch": "apply_patch",
}

_BLOCKED_MESSAGE = "Controlled mode blocks tools without enforceable file paths"
_PATCH_FIELDS = ("patch", "input", "diff")
_DIFF_FIELDS = ("patch", "input", "diff", "content")
_PATCH_PREFIXES = ("*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: ")


class ToolInputError(RuntimeError):
    """Fail-closed tool input shape error (denial, never a pass-through)."""


def canonical_tool(spec, native_name):
    """Return the canonical governed tool name, or ``None`` when unknown.

    ``spec`` is a :class:`hivemind.harness.registry.HarnessSpec` (or ``None`` for
    the legacy identity mapping). Matching is case-insensitive on the native
    name only; payload content never selects the map.
    """
    if not isinstance(native_name, str):
        return None
    key = native_name.strip().lower()
    if not key:
        return None
    if spec is None:
        return key if key in CANONICAL_TOOLS else None
    mapped = spec.tool_classes.get(key)
    if not isinstance(mapped, str):
        return None
    mapped = mapped.lower()
    return mapped if mapped in CANONICAL_TOOLS else None


def is_read_tool(canonical):
    return canonical in READ_TOOLS


def is_write_tool(canonical):
    return canonical in WRITE_TOOLS


def is_execute_tool(canonical):
    return canonical in EXECUTE_TOOLS


def _first_path_field(tool_input, fields):
    for field in fields:
        value = tool_input.get(field)
        if value is None:
            continue
        if not isinstance(value, str) or not value.strip():
            raise ToolInputError("Mutation path must be a non-empty string")
        return value.strip()
    return None


def _validate_paths(paths):
    if not isinstance(paths, list) or not paths:
        raise ToolInputError(_BLOCKED_MESSAGE)
    if len(paths) > MAX_PATHS:
        raise ToolInputError(_BLOCKED_MESSAGE)
    cleaned = []
    for path in paths:
        if not isinstance(path, str) or not path.strip():
            raise ToolInputError(_BLOCKED_MESSAGE)
        cleaned.append(path.strip())
    return list(dict.fromkeys(cleaned))


def extract_single_path(tool_input, fields):
    if not isinstance(tool_input, dict):
        raise ToolInputError("Mutation input shape is not supported")
    path = _first_path_field(tool_input, fields or ())
    if path is None:
        raise ToolInputError(_BLOCKED_MESSAGE)
    return _validate_paths([path])


def extract_multi_edit(tool_input, fields):
    if not isinstance(tool_input, dict):
        raise ToolInputError("Mutation input shape is not supported")
    paths = []
    edits = tool_input.get("edits")
    if edits is not None:
        if not isinstance(edits, list):
            raise ToolInputError("Multi-edit input shape is not supported")
        if len(edits) > MAX_PATHS:
            raise ToolInputError(_BLOCKED_MESSAGE)
        for entry in edits:
            if not isinstance(entry, dict):
                raise ToolInputError("Multi-edit input shape is not supported")
            path = _first_path_field(entry, fields or ())
            if path is None:
                raise ToolInputError("Multi-edit entry requires a file path")
            paths.append(path)
    top_level = _first_path_field(tool_input, fields or ())
    if top_level is not None:
        paths.append(top_level)
    if not paths:
        raise ToolInputError(_BLOCKED_MESSAGE)
    return _validate_paths(paths)


def _patch_text(tool_input, keys):
    if isinstance(tool_input, str):
        patch = tool_input
    elif isinstance(tool_input, dict):
        patch = next((tool_input[key] for key in keys if isinstance(tool_input.get(key), str)), None)
    else:
        patch = None
    if not isinstance(patch, str):
        return None
    if len(patch) > MAX_PATCH_CHARS:
        raise ToolInputError("Patch input is too large")
    return patch


def extract_apply_patch(tool_input, fields):
    patch = _patch_text(tool_input, _PATCH_FIELDS)
    if not isinstance(patch, str):
        raise ToolInputError("Patch input shape is not supported")
    lines = patch.strip().splitlines()
    if not lines or lines[0] != "*** Begin Patch" or lines[-1] != "*** End Patch":
        raise ToolInputError("Patch envelope is not supported")
    paths = []
    for line in lines[1:-1]:
        prefix = next((item for item in _PATCH_PREFIXES if line.startswith(item)), None)
        if prefix:
            path = line[len(prefix):].strip()
            if not path:
                raise ToolInputError("Empty patch path")
            paths.append(path)
        elif line.startswith("***") and line != "*** End of File":
            raise ToolInputError("Unknown patch directive")
    if not paths:
        raise ToolInputError(_BLOCKED_MESSAGE)
    return _validate_paths(paths)


def _diff_path(line, prefix):
    token = line[len(prefix):].split("\t", 1)[0].strip()
    if not token:
        return None
    if len(token) >= 2 and token[0] == token[-1] == '"':
        token = token[1:-1].strip()
    if token == "/dev/null":
        return None
    for marker in ("a/", "b/"):
        if token.startswith(marker):
            token = token[len(marker):]
            break
    token = token.strip()
    if not token:
        return None
    return token


def extract_unified_diff(tool_input, fields):
    """Bounded extraction from unified diff headers only.

    Any non-header content is ignored for path discovery, but the input must
    carry at least one and at most 64 concrete paths or the tool is denied.
    """
    patch = _patch_text(tool_input, _DIFF_FIELDS)
    if not isinstance(patch, str):
        raise ToolInputError("Patch input shape is not supported")
    paths = []
    for line in patch.splitlines():
        if line.startswith("--- "):
            path = _diff_path(line, "--- ")
        elif line.startswith("+++ "):
            path = _diff_path(line, "+++ ")
        else:
            continue
        if path is not None:
            paths.append(path)
    if not paths:
        raise ToolInputError("Patch envelope is not supported")
    return _validate_paths(paths)


EXTRACTORS = {
    "single_path": extract_single_path,
    "multi_edit": extract_multi_edit,
    "apply_patch": extract_apply_patch,
    "unified_diff": extract_unified_diff,
}


def mutation_paths_for(spec, canonical, tool_input):
    """Resolve bounded workspace paths for a canonical write tool.

    Unknown tools, shell/delegated tools, reads, and unsupported input shapes
    raise :class:`ToolInputError` (a fail-closed denial).
    """
    if canonical not in WRITE_TOOLS:
        raise ToolInputError(_BLOCKED_MESSAGE)
    if spec is None:
        extractor_name = DEFAULT_WRITE_EXTRACTORS.get(canonical)
        fields = DEFAULT_WRITE_FIELDS.get(canonical, ())
    else:
        extractor_name = spec.write_extractors.get(canonical, DEFAULT_WRITE_EXTRACTORS.get(canonical))
        fields = spec.write_path_fields.get(canonical, DEFAULT_WRITE_FIELDS.get(canonical, ()))
    extractor = EXTRACTORS.get(extractor_name)
    if extractor is None:
        raise ToolInputError(_BLOCKED_MESSAGE)
    return extractor(tool_input, fields)


def read_target(spec, canonical, tool_input):
    """Extract the single read target path for a canonical read tool.

    Network read tools carry no local path; path-based read tools default to the
    workspace root for grep/glob/ls and require an explicit path for read.
    """
    if not isinstance(tool_input, dict):
        raise ToolInputError("Read input shape is not supported")
    if canonical not in READ_TOOLS:
        raise ToolInputError("Read path is required")
    if canonical in ("websearch", "fetchurl"):
        return None
    if spec is None:
        fields = DEFAULT_READ_FIELDS.get(canonical, ())
    else:
        fields = spec.read_path_fields.get(canonical, DEFAULT_READ_FIELDS.get(canonical, ()))
    for field in fields or ():
        value = tool_input.get(field)
        if value is None:
            continue
        if not isinstance(value, str) or not value:
            raise ToolInputError("Read path is required")
        return value
    if canonical in ("ls", "glob", "grep"):
        return "."
    raise ToolInputError("Read path is required")
