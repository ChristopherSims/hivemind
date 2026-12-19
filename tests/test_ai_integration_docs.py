from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def doc(path):
    return (ROOT / path).read_text(encoding="utf-8")


def test_mcp_guide_counts_and_worker_catalog_match_code():
    text = doc("docs/MCP.md")
    assert "**48 tools**" in text
    main_table = text.split("## 2. Main tool catalog", 1)[1].split("## 3.", 1)[0]
    assert "hivemind_wait_unblocked" in main_table
    worker = text.split("## 4. Worker read-only surface", 1)[1].split("Launch:", 1)[0]
    for name in ("hivemind_describe_tools", "hivemind_get_ledger", "hivemind_query_context",
                 "hivemind_get_inbox", "hivemind_search", "hivemind_get_task",
                 "hivemind_wait_unblocked", "hivemind_get_notifications",
                 "hivemind_get_conflicts"):
        assert name in worker, name
    assert "exactly nine" not in worker
    provisioning = doc("docs/worker-provisioning.md")
    assert "nine-tool" not in provisioning
    assert "eight tools" not in provisioning.lower()
