"""Adapter template asset resolution and rendering.

Assets live in the repository-level ``adapters/<harness>/`` directories. The
wheel force-includes those files under ``hivemind/adapters_assets`` so the same
lookup works for source checkouts and installed packages (plus the Docker image
which copies ``adapters/`` next to the package).
"""

import os
import re
from pathlib import Path

PLACEHOLDER_PATTERN = re.compile(r"\{\{([A-Z0-9_]+)\}\}")
PLACEHOLDERS = frozenset({
    "HIVEMIND_PYTHON", "HIVEMIND_CONFIG", "HARNESS_ID",
    "WORKSPACE_ROOT", "STATE_DIR", "PROJECT_ID", "AGENT_ID",
})


def adapter_roots():
    """Candidate adapter roots in lookup order."""
    candidates = []
    override = os.environ.get("HIVEMIND_ADAPTERS_DIR")
    if override:
        candidates.append(Path(override))
    candidates.append(Path(__file__).resolve().parent.parent / "adapters_assets")
    candidates.append(Path(__file__).resolve().parents[2] / "adapters")
    return tuple(candidates)


def adapters_root():
    for candidate in adapter_roots():
        if candidate.is_dir():
            return candidate
    raise FileNotFoundError("Adapter template directory not found")


def _spec(spec_or_id):
    from .registry import HarnessSpec, get_harness
    if isinstance(spec_or_id, HarnessSpec):
        return spec_or_id
    return get_harness(spec_or_id)


def adapter_dir(spec_or_id):
    spec = _spec(spec_or_id)
    directory = adapters_root() / spec.template_dir
    if not directory.is_dir():
        raise FileNotFoundError("Adapter directory not found for " + spec.id)
    return directory


def template_path(spec_or_id, filename):
    if (not isinstance(filename, str) or not filename or filename in (".", "..")
            or "/" in filename or "\\" in filename):
        raise ValueError("Invalid template filename")
    return adapter_dir(spec_or_id) / filename


def read_template(spec_or_id, filename):
    path = template_path(spec_or_id, filename)
    if not path.is_file():
        raise FileNotFoundError("Adapter template not found: " + filename)
    return path.read_text(encoding="utf-8")


def list_templates(spec_or_id):
    directory = adapter_dir(spec_or_id)
    return tuple(sorted(path.name for path in directory.iterdir() if path.is_file()))


def render_template(text, values):
    """Replace ``{{NAME}}`` placeholders; every placeholder must have a value."""
    if not isinstance(text, str):
        raise ValueError("Template text must be a string")
    if not isinstance(values, dict):
        raise ValueError("Template values must be a mapping")

    def replace(match):
        key = match.group(1)
        if key not in values:
            raise ValueError("Missing template value: " + key)
        value = values[key]
        if not isinstance(value, str):
            raise ValueError("Template values must be strings")
        return value

    return PLACEHOLDER_PATTERN.sub(replace, text)


def render_adapter_template(spec_or_id, filename, values):
    return render_template(read_template(spec_or_id, filename), values)
