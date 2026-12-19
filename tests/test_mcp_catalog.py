import asyncio

from hivemind import mcp


def tools():
    return {tool.name: tool for tool in asyncio.run(mcp.server.list_tools())}


def test_high_impact_tools_advertise_destructive_annotations():
    catalog = tools()
    for name in ("hivemind_merge_request_action", "hivemind_git_workspace_action",
                 "hivemind_handoff_task", "hivemind_create_worker"):
        assert catalog[name].annotations.destructive_hint is True, name
    for name in ("hivemind_checkpoint_task", "hivemind_post_board", "hivemind_get_task"):
        assert catalog[name].annotations.destructive_hint is False, name


def test_action_tools_use_enumerated_action_parameters():
    catalog = tools()
    expected = {
        "hivemind_git_workspace_action": ["commit", "push", "reconcile", "fetch"],
        "hivemind_merge_request_action": ["review", "check", "merge", "reconcile"],
        "hivemind_review_verification": ["update", "assign-reviewer", "check", "decide"],
        "hivemind_conversation_action": ["respond", "reconcile", "cancel", "escalate"],
        "hivemind_memory_pipeline": ["enqueue", "process", "tick", "freshness", "retrieve"],
    }
    for name, values in expected.items():
        schema = catalog[name].input_schema
        assert schema["properties"]["action"]["enum"] == values, name
