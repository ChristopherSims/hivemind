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
