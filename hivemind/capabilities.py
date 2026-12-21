"""Shared registration for agent capability modules, owned by the integration layer."""
from importlib import import_module

FEATURE_MODULES = (
    "phone_pairing", "team_access",
    "nexus_delegation",
    "scheduling", "conversations", "verification", "context_assembly", "memory_pipeline",
    "runtime_lifecycle",
    "review_automation",
    "git_collaboration",
    "git_reviewer_runtime",
    "agent_automation",
    "telemetry",
    "coordination_policy",
    "control_capture",
    "memory_lifecycle_automation",
    "message_push",
    "retrieval_runtime",
    "goal_orchestration",
    "goal_board",
    "structured_handoffs",
    "runtime_bindings",
    "capability_routing",
    "task_budgets",
    "artifact_contracts",
    "activity_stream",
    "memory_event_bridge",
    "blocked_tasks",
    "worker_provisioning",
    "memory_adapters",
    "thread_pane",
    "mention_feedback",
    "board_reads",
    "credential_management",
    "context_explorer",
    "operations_dashboard",
    "task_run_workspace",
    "conflict_control_console",
    "privacy_audit",
    "agent_evidence",
    "agent_studio",
    "agent_screens",
    "workfloor_state",
    "workfloor_chat",
    "briefing_room",
    "taskboard",
    "whiteboard",
    "standup",
    "timers",
    "example_workspace",
    "workspace_admin",
    "usage_guide",
    "decision_api",
    "relations",
    "trigger_rules",
    "floor_supervisor",
    "playbooks",
    "reflection",
    "intake",
    "memory_steward",
)
INSTALLED_FEATURE_MODULES = FEATURE_MODULES


def install(app, service, principal, command, envelope, options=None):
    for name in INSTALLED_FEATURE_MODULES:
        module = import_module(f"hivemind.{name}")
        module_options = dict((options or {}).get(name, {}))
        if name == "blocked_tasks":
            # Root registration installs the capability DISABLED: no routes, no
            # blocked view. Enabling is an explicit operator opt-in
            # (blocked_tasks.explain_enabled / requests_enabled in the config).
            module_options.setdefault("policy", module.BlockedTasksPolicy(explain_enabled=False))
        if name == "memory_event_bridge":
            module.install(app, service, app.state.memory_lifecycle, principal, command,
                           envelope, **module_options)
            continue
        if name == "message_push":
            # Default-off without registering a route: an explicit later install
            # (tests, operators) must not be shadowed by a disabled placeholder.
            policy = module_options.get("policy")
            if policy is None or getattr(policy, "enabled", False) is not True:
                app.state.message_push_hub = None
                continue
        module.install(app, service, principal, command, envelope, **module_options)
    _wire_reflection_playbooks(app)


def _wire_reflection_playbooks(app):
    """Default the reflection -> playbook draft hook when both modules are installed.

    Wires only when the caller did not pass playbook_propose explicitly. No JSON config
    can supply a callable; the hook is total over malformed input and creates at most
    one draft playbook per task revision.
    """
    reflection_domain = getattr(app.state, "reflection", None)
    playbooks_domain = getattr(app.state, "playbooks", None)
    if reflection_domain is None or playbooks_domain is None:
        return
    # Never wire a hook that creates draft playbook rows the playbooks API reports as
    # disabled (and GET playbook refuses with playbooks_disabled).
    playbooks_policy = getattr(playbooks_domain, "policy", None)
    if getattr(playbooks_policy, "enabled", False) is not True:
        return
    domain = getattr(reflection_domain, "domain", None)
    hook = getattr(playbooks_domain, "propose_from_verification", None)
    if domain is not None and getattr(domain, "playbook_propose", None) is None and callable(hook):
        domain.playbook_propose = hook


def model_modules():
    return [import_module(f"hivemind.{name}") for name in (*FEATURE_MODULES, "memory_provider_sync")]


def replace_routes(app, module_name):
    """An explicit reinstall replaces its own handlers, never another module's routes."""
    app.router.routes[:] = [
        route for route in app.router.routes
        if getattr(getattr(route, "endpoint", None), "__module__", None) != module_name
    ]
    app.openapi_schema = None
