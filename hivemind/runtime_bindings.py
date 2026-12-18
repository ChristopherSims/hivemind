"""Strict runtime binding contract for interactive harnesses and managed runtimes.

A binding names either an interactive harness (canonicalized through the harness
registry) or an explicitly configured managed runtime factory. Module import has
no FastAPI or store side effects; routes arrive in a later task.
"""
from collections.abc import Mapping

from .harness.registry import canonical_harness_id, harness_ids
from .models import RuntimeBinding
from .runtime_registry import RUNTIME_FACTORIES

INTERACTIVE = frozenset(harness_ids())
MANAGED = frozenset(RUNTIME_FACTORIES)


def validate_runtime_binding(binding):
    """Validate and normalize a runtime binding or binding mapping."""
    if isinstance(binding, RuntimeBinding):
        model = binding
    elif isinstance(binding, Mapping):
        model = RuntimeBinding.model_validate(dict(binding))
    else:
        raise ValueError("Runtime binding must be a RuntimeBinding or mapping")
    if model.mode == "interactive":
        runtime = canonical_harness_id(model.runtime)
        if runtime not in INTERACTIVE:
            raise ValueError("Unknown interactive runtime binding")
        if runtime == model.runtime:
            return model
        return model.model_copy(update={"runtime": runtime})
    if model.mode == "managed":
        if model.runtime not in MANAGED:
            raise ValueError("Unknown managed runtime binding")
        return model
    raise ValueError("Unknown runtime binding mode")


def binding_runtime_ids():
    """Return sorted unique runtime ids accepted by interactive or managed bindings."""
    return sorted(INTERACTIVE | MANAGED)


def active_writer_run_id(store, project_id, agent_id, limit=200):
    """Return an active managed writer run id for this agent, or None.

    Bounded lookup over the project/agent run slice. Legacy unbound runs and
    terminal runs never count as active writers.
    """
    row = store.db.execute(
        "SELECT id FROM resources WHERE project=? AND kind='run' AND deleted=0"
        " AND json_extract(body,'$.agent_id')=?"
        " AND json_extract(body,'$.runtime_binding.role')='writer'"
        " AND json_extract(body,'$.runtime_binding.state')='active'"
        " AND json_extract(body,'$.status') NOT IN ('completed','failed','cancelled')"
        " ORDER BY seq DESC LIMIT ?",
        (project_id, agent_id, max(1, min(int(limit), 1000))),
    ).fetchone()
    return row["id"] if row else None


def install(app, service, principal, command, envelope, **options):
    """Reserved capability module entry point; routes are added by a later task."""
    return None
