"""Shared harness kernel: registry, hook dialects, tool normalization, templates.

This package is data plus pure functions. Importing it performs no I/O and
configures no host. ``hivemind.hooks`` is the process entry point that uses it.
"""

from .dialects import HookEvent, normalize_event
from .registry import (
    ALIASES,
    HARNESSES,
    LEGACY_RUNTIME_ALIASES,
    HarnessSpec,
    canonical_harness_id,
    get_harness,
    harness_ids,
    list_harnesses,
    resolve_harness,
)
from .templates import adapter_dir, adapters_root, render_template, template_path
from .tools import (
    CANONICAL_TOOLS,
    EXECUTE_TOOLS,
    READ_TOOLS,
    WRITE_TOOLS,
    canonical_tool,
    mutation_paths_for,
    read_target,
)

__all__ = [
    "ALIASES", "HARNESSES", "LEGACY_RUNTIME_ALIASES", "HarnessSpec",
    "canonical_harness_id", "get_harness", "harness_ids", "list_harnesses",
    "resolve_harness", "HookEvent", "normalize_event",
    "adapter_dir", "adapters_root", "render_template", "template_path",
    "CANONICAL_TOOLS", "EXECUTE_TOOLS", "READ_TOOLS", "WRITE_TOOLS",
    "canonical_tool", "mutation_paths_for", "read_target",
]
