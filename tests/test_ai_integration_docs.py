from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def doc(path):
    return (ROOT / path).read_text(encoding="utf-8")


def test_mcp_guide_counts_and_worker_catalog_match_code():
    text = doc("docs/MCP.md")
    assert "**58 tools**" in text
    main_table = text.split("## 2. Main tool catalog", 1)[1].split("## 3.", 1)[0]
    assert "hivemind_wait_unblocked" in main_table
    worker = text.split("## 4. Worker read-only surface", 1)[1].split("Launch:", 1)[0]
    for name in ("hivemind_describe_tools", "hivemind_get_ledger", "hivemind_query_context",
                 "hivemind_get_inbox", "hivemind_search", "hivemind_get_task",
                 "hivemind_wait_unblocked", "hivemind_get_notifications",
                 "hivemind_get_conflicts", "hivemind_list_timers",
                 "hivemind_list_standups", "hivemind_list_goals",
                 "hivemind_get_goal", "hivemind_get_budget"):
        assert name in worker, name
    assert "fourteen read-only tools" in worker
    provisioning = doc("docs/worker-provisioning.md")
    assert "nine-tool" not in provisioning
    assert "eight tools" not in provisioning.lower()


def test_runtime_lifecycle_docs_describe_default_installation():
    text = doc("docs/runtime-lifecycle.md")
    assert "nothing is registered implicitly" not in text
    assert "capability_options" in text
    assert "/v1/runtime:reconcile" in text and "/v1/runtime:state" in text


def test_memory_pipeline_docs_describe_default_installation():
    text = doc("docs/memory-pipeline.md")
    assert "after the integrator wires" not in text
    assert "Regenerate the published contract (`scripts/export_schemas.py`) after wiring." not in text
    assert 'capability_options={"memory_pipeline"' in text


def test_limitations_interoperability_bullet_matches_implemented_surfaces():
    text = doc("docs/limitations.md")
    bullet = text.split("- **Interoperability:**", 1)[1].split("- **Operations:**", 1)[0]
    assert "have not been implemented" not in bullet
    assert "contract-tested" in bullet
    for token in ("A2A", "Agent Client Protocol", "OpenTelemetry", "vendor-hosted", "memory product"):
        assert token in bullet, token


def test_runtime_messaging_docs_read_as_current_usage():
    text = doc("docs/runtime-messaging.md")
    assert "owned by the `agent_worker` checkpoint" not in text
    assert "checkpoint owner" not in text
    assert "Two small patches wire the gateway in" not in text
    assert "messaging_policy" in text and "messaging_delegate" in text
    assert "result_contract" in text


def test_mcp_guide_documents_http_transport_guard():
    text = doc("docs/MCP.md")
    assert "Streamable HTTP" in text
    assert "HIVEMIND_MCP_HOST" in text and "HIVEMIND_MCP_ALLOW_REMOTE" in text
    assert "HIVEMIND_MCP_ALLOW_REMOTE=1" in doc("docs/containers.md")


def test_adapters_doc_lists_context_discarding_harnesses():
    text = doc("docs/adapters.md")
    paragraph = text.split("Harnesses whose templates do not emit context", 1)[1].split("##", 1)[0]
    for name in ("Pi", "DeepSeek Harness", "Hermes"):
        assert name in paragraph, name


def test_readme_faq_mentions_vscode_extension():
    assert "VS Code" in doc("README.md")


def test_task_budget_docs_describe_advisory_mode():
    text = doc("docs/task-budgets.md")
    assert "enforcement" in text and "advisory" in text
    assert "untrusted" in text.lower()
    assert "advisory-settle" in doc("docs/endpoints.md")
