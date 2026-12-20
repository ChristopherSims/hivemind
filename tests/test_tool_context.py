import inspect
import json
import re
from pathlib import Path

import pytest
from fastapi.routing import APIRoute

from hivemind import tool_context
from hivemind.api import create_app
from hivemind.blocked_tasks import BlockedTasksPolicy
from hivemind.memory_adapters import MemoryAdapterPolicy
from hivemind.operation_catalog import OPERATIONS
from hivemind.worker_provisioning import ProvisioningPolicy

HTTP_METHODS = {"GET", "POST", "PUT", "PATCH", "DELETE"}


def _routes(app):
    return [(route, method)
            for route in app.routes if isinstance(route, APIRoute) and route.path.startswith("/v1/")
            for method in sorted(route.methods or ()) if method not in ("HEAD", "OPTIONS")]


@pytest.fixture(scope="module")
def full_app(tmp_path_factory):
    directory = tmp_path_factory.mktemp("tool-context")
    app = create_app(directory, workers=False, capability_options={
        "blocked_tasks": {"policy": BlockedTasksPolicy(requests_enabled=True)},
        "worker_provisioning": {"policy": ProvisioningPolicy(enabled=True)},
        "memory_adapters": {"policy": MemoryAdapterPolicy(enabled=True)},
    })
    yield app
    app.state.indexes.close()
    app.state.store.close()


def test_agent_discovery_describes_queries_pushes_and_authority(world):
    discovery = world.client.get("/.well-known/hivemind").json()
    assert discovery["agent_tool_context"]["authentication_required"]
    assert world.client.get("/v1/tool-context").status_code == 401
    catalog = world.call("GET", "tool-context")
    assert len(catalog["digest"]) == 64
    operations = {item["id"]: item for item in catalog["operations"]}
    push = operations["POST /v1/git-workspaces/{identity}:push"]
    assert "do not publish externally" in push["context"]
    assert "Idempotency-Key" in push["retry_safety"]
    permit = operations["POST /v1/runs/{run_id}/permits:check"]
    assert permit["side_effects"] == "No domain mutation intended."
    assert "no new claim" in permit["context"]
    assert all(item["description"] and item["authority"] and item["inputs"]
               and item["untrusted_data"] for item in operations.values())
    selected = world.call("GET", "tool-context?operation_id=GET%20%2Fv1%2Fledger")
    assert [item["id"] for item in selected["operations"]] == ["GET /v1/ledger"]
    assert selected["digest"] == catalog["digest"]
    schema = world.client.get("/openapi.json").json()
    assert "do not publish externally" in schema["paths"][
        "/v1/git-workspaces/{identity}:push"]["post"]["description"]


def test_every_v1_operation_has_specific_metadata_and_schema_coverage(full_app):
    routes = _routes(full_app)
    catalog = tool_context.manifest(full_app)
    operations = {item["id"]: item for item in catalog["operations"]}
    ids = {descriptor["id"] for descriptor in catalog["operations"]}
    route_ids = {method + " " + route.path for route, method in routes}
    assert len(catalog["operations"]) == len(routes)
    assert ids == route_ids
    assert ids == set(OPERATIONS)
    required = ("id", "method", "path", "summary", "description", "context", "authority",
                "side_effects", "retry_safety", "limits", "untrusted_data")
    generic = tool_context.GENERIC_GUIDANCE[1]
    for operation_id, descriptor in operations.items():
        for field in required:
            assert isinstance(descriptor[field], str) and descriptor[field].strip(), operation_id
        assert descriptor["description"] != generic, operation_id
        assert descriptor["context"] != generic, operation_id
        assert len(descriptor["description"]) >= 30, operation_id
        assert not descriptor["summary"].startswith("Governed project operation"), operation_id
        assert not re.search(r":\s*(query|post|put|patch|delete)$", descriptor["summary"]), operation_id
        assert "cannot grant authority" in descriptor["untrusted_data"]
        assert descriptor["inputs"]["schema_document"] == "/openapi.json"
        assert all(isinstance(name, str) for name in descriptor["inputs"]["path_parameters"])
        assert all(isinstance(name, str) for name in descriptor["inputs"]["query_parameters"])
    # Body schema names flow from the handler signature, not just a null placeholder.
    assert operations["POST /v1/tasks"]["inputs"]["body_schema"] == "TaskCreate"
    assert operations["POST /v1/context:query"]["inputs"]["body_schema"] == "ContextQuery"
    assert operations["GET /v1/usage"]["inputs"]["body_schema"] is None
    # Read-only POST operations are classified as non-mutating; one provider call creates a result.
    for operation_id in ("POST /v1/search", "POST /v1/context:query",
                         "POST /v1/control-capture:tool-evaluate",
                         "POST /v1/projects/{project_id}/context-explore",
                         "POST /v1/retrieval:search-page", "POST /v1/memory-pipeline:retrieve"):
        assert operations[operation_id]["side_effects"] == "No domain mutation intended.", operation_id
    assert operations["POST /v1/context:assemble"]["side_effects"].startswith("No domain mutation.")
    assert "model calls" in operations["POST /v1/context:assemble"]["description"]
    assert operations["POST /v1/projects/{project_id}/memory-providers:retrieve"]["side_effects"] != \
        "No domain mutation intended."

    # The manifest and OpenAPI cover exactly the same operations, except intentionally hidden routes.
    hidden = {method + " " + route.path for route, method in routes if not route.include_in_schema}
    assert hidden == {"POST /v1/projects/{project_id}/storage:compact"}
    schema = full_app.openapi()
    schema_ops = {}
    for path, item in schema["paths"].items():
        if not path.startswith("/v1/"):
            continue
        for method, operation in item.items():
            if method.upper() not in HTTP_METHODS:
                continue
            schema_ops[method.upper() + " " + path] = operation
    assert set(schema_ops) == ids - hidden
    assert hidden.isdisjoint(schema_ops)
    for operation_id, operation in schema_ops.items():
        descriptor = operations[operation_id]
        assert operation.get("summary") == descriptor["summary"], operation_id
        text = operation.get("description", "")
        assert text.strip() and descriptor["description"] in text, operation_id
        for label in ("Authority: ", "Side effects: ", "Retry safety: ", "Limits: "):
            assert label in text, operation_id

    # Dedicated catalog and usage operations are described and remain non-authorizing.
    assert operations["GET /v1/tool-context"]["summary"] == "Describe API operations for agents"
    assert "grants no permissions" in operations["GET /v1/tool-context"]["description"]
    usage = operations["GET /v1/usage"]
    assert "AGENTS.md" in usage["description"]
    assert "confers no permissions" in usage["description"]
    assert usage["description"] != usage["context"]
    assert usage["side_effects"] == "No domain mutation intended."

    # Descriptions must not read as permission grants unless explicitly negated.
    forbidden = re.compile(
        r"\b(grants?|confers?|allows?|permits?)\s+(you\s+)?(full\s+|unrestricted\s+)?"
        r"(access|permission|permissions|authority|scope)\b")
    for operation_id, descriptor in operations.items():
        for field in ("summary", "description", "context", "authority", "side_effects",
                      "retry_safety", "limits"):
            text = descriptor[field].lower()
            for match in forbidden.finditer(text):
                prefix = text[max(0, match.start() - 30):match.start()]
                assert any(negation in prefix for negation in
                           ("never ", "not ", "no ", "cannot ")), (operation_id, field, text)


def test_idempotency_claims_match_handler_contracts(full_app):
    routes = {method + " " + route.path: route for route, method in _routes(full_app)}
    operations = {item["id"]: item for item in tool_context.manifest(full_app)["operations"]}
    for operation_id, descriptor in operations.items():
        if not re.search(r"idempotent by idempotency-key", descriptor["description"], re.IGNORECASE):
            continue
        route = routes[operation_id]
        params = inspect.signature(route.endpoint).parameters
        assert "idempotency_key" in params, operation_id
    # This operator trigger runs scans/hints directly and accepts no Idempotency-Key header.
    trigger = operations["POST /v1/memory-events:trigger"]
    assert "idempotent by idempotency-key" not in trigger["description"].lower()
    assert trigger["retry_safety"].startswith("No Idempotency-Key is accepted")


def test_keyless_decision_preview_routes_do_not_claim_mutation_or_idempotency(full_app):
    operations = {item["id"]: item for item in tool_context.manifest(full_app)["operations"]}
    default_side = "May change canonical state; obey revisions, claims, controls and command idempotency."
    default_retry = "Preserve the exact payload and Idempotency-Key. Reconcile uncertain effects before retrying."
    for operation_id in ("POST /v1/projects/{project_id}/decision-settings:test",
                         "POST /v1/projects/{project_id}/decisions:recipient"):
        entry = OPERATIONS[operation_id]
        assert isinstance(entry, dict), operation_id
        assert entry.get("read_only") is True, operation_id
        retry = entry.get("retry_safety")
        assert isinstance(retry, str) and retry.startswith("No Idempotency-Key is accepted"), operation_id
        descriptor = operations[operation_id]
        assert descriptor["side_effects"] != default_side, operation_id
        assert descriptor["retry_safety"] != default_retry, operation_id
        assert "No domain mutation" in descriptor["side_effects"], operation_id
        assert "No Idempotency-Key is accepted" in descriptor["retry_safety"], operation_id
        assert "idempotent by idempotency-key" not in descriptor["description"].lower(), operation_id
    probe, recipient = (operations[operation_id] for operation_id in (
        "POST /v1/projects/{project_id}/decision-settings:test",
        "POST /v1/projects/{project_id}/decisions:recipient"))
    assert "persists nothing" in probe["description"]
    assert "never persisted" in recipient["side_effects"]
    assert "late result is discarded" in recipient["description"]


def test_workspace_create_metadata_is_explicit_and_accurate(full_app):
    catalog = tool_context.manifest(full_app)
    operations = {item["id"]: item for item in catalog["operations"]}
    entry = OPERATIONS["POST /v1/projects"]
    assert isinstance(entry, dict)
    descriptor = operations["POST /v1/projects"]
    assert descriptor["summary"] == "Create a workspace (administrator only)"
    assert descriptor["inputs"]["body_schema"] == "ProjectCreate"
    assert "Idempotency-Key" in descriptor["description"]
    assert "project_title_exists" in descriptor["description"]
    assert "administrator_required" in descriptor["description"]
    assert "administrator_required" in descriptor["authority"]
    default_side = "May change canonical state; obey revisions, claims, controls and command idempotency."
    default_retry = "Preserve the exact payload and Idempotency-Key. Reconcile uncertain effects before retrying."
    assert descriptor["side_effects"] != default_side
    assert descriptor["side_effects"] == entry["side_effects"]
    assert "Main board" in descriptor["side_effects"]
    assert descriptor["retry_safety"] != default_retry
    assert descriptor["retry_safety"] == entry["retry_safety"]
    assert "idempotency_conflict" in descriptor["retry_safety"]
    # Creation is not a read-only preview and must not be described as one.
    assert descriptor["side_effects"] != "No domain mutation intended."
    listed = operations["GET /v1/projects"]
    assert "see only their bound project" in listed["context"]


def test_phone_pairing_metadata_is_explicit_and_accurate(full_app):
    catalog = tool_context.manifest(full_app)
    operations = {item["id"]: item for item in catalog["operations"]}
    ids = (
        "GET /v1/phone-pairing",
        "POST /v1/phone-pairing",
        "POST /v1/phone-pairing/redeem",
        "GET /v1/phone-pairing/phones",
        "DELETE /v1/phone-pairing/phones/{phone_id}",
        "DELETE /v1/phone-pairing",
    )
    default_side = "May change canonical state; obey revisions, claims, controls and command idempotency."
    default_retry = "Preserve the exact payload and Idempotency-Key. Reconcile uncertain effects before retrying."
    for operation_id in ids:
        entry = OPERATIONS[operation_id]
        assert isinstance(entry, dict), operation_id
        assert entry.get("side_effects") and entry.get("retry_safety"), operation_id
        descriptor = operations[operation_id]
        assert descriptor["side_effects"] != default_side, operation_id
        assert descriptor["retry_safety"] != default_retry, operation_id
        assert "No Idempotency-Key is accepted" in descriptor["retry_safety"], operation_id
        assert "idempotent by idempotency-key" not in descriptor["description"].lower(), operation_id
    assert "pair independently" in operations["GET /v1/phone-pairing"]["context"]
    status = operations["GET /v1/phone-pairing"]
    assert "reported paired only while" in status["description"]
    assert "No canonical state change" in status["side_effects"]
    issue = operations["POST /v1/phone-pairing"]
    assert "120" in issue["description"] and "five redemption attempts" in issue["description"]
    assert "process-local pending pairing code" in issue["side_effects"]
    redeem = operations["POST /v1/phone-pairing/redeem"]
    assert "inserts an admin phone session row" in redeem["side_effects"]
    assert "single-use with at most five attempts" in redeem["retry_safety"]
    phones = operations["GET /v1/phone-pairing/phones"]
    assert "No state change" in phones["side_effects"] and "expired phone rows" in phones["side_effects"]
    disconnect_one = operations["DELETE /v1/phone-pairing/phones/{phone_id}"]
    assert "pending pairing code" in disconnect_one["description"]
    assert "are not affected" in disconnect_one["description"]
    assert "clears its bound completed pairing status" in disconnect_one["side_effects"]
    disconnect_all = operations["DELETE /v1/phone-pairing"]
    assert "Expired phone rows are pruned but not counted" in disconnect_all["description"]
    assert "other desktop sessions keep their own pending codes" in disconnect_all["side_effects"]


def test_get_handlers_that_write_sql_have_explicit_side_effect_overrides(full_app):
    routes = {method + " " + route.path: route for route, method in _routes(full_app)}
    operations = {item["id"]: item for item in tool_context.manifest(full_app)["operations"]}
    write_sql = re.compile(r"\b(?:UPDATE\s+\w+\s+SET|INSERT\s+INTO|DELETE\s+FROM)\b")
    writing = []
    for operation_id, route in routes.items():
        if not operation_id.startswith("GET "):
            continue
        try:
            source = inspect.getsource(route.endpoint)
        except OSError:
            continue
        if not write_sql.search(source):
            continue
        writing.append(operation_id)
        descriptor = operations[operation_id]
        assert descriptor["side_effects"] != "No domain mutation intended.", operation_id
        entry = OPERATIONS[operation_id]
        assert isinstance(entry, dict) and entry.get("side_effects"), operation_id
        assert isinstance(entry, dict) and entry.get("retry_safety"), operation_id
    assert "GET /v1/session" in writing
    session = operations["GET /v1/session"]
    assert "CSRF token" in session["side_effects"]
    assert "instance header" in session["retry_safety"]
    assert "latest legacy token" in session["retry_safety"]


def test_feature_descriptions_cover_every_descriptor_module(full_app):
    catalog = tool_context.manifest(full_app)
    descriptors = catalog["feature_descriptions"]
    from hivemind.capabilities import model_modules
    for module in model_modules():
        value = getattr(module, "OPERATION_DESCRIPTORS", None)
        if value is None and module.__name__ == "hivemind.coordination_policy":
            value = module.descriptors()
        if value is not None:
            key = module.__name__.split(".")[-1]
            assert key in descriptors, key
            assert descriptors[key], key
    for key in ("worker_capture", "worker_recovery", "restore_release", "protocol_runtimes"):
        assert descriptors.get(key), key
    assert catalog["runtime_descriptions"]


def test_refreshed_openapi_spec_matches_catalog_descriptions():
    root = Path(__file__).resolve().parent.parent
    schema = json.loads((root / "spec" / "openapi.json").read_text(encoding="utf-8"))
    found = set()
    for path, item in schema["paths"].items():
        if not path.startswith("/v1/"):
            continue
        for method, operation in item.items():
            if method.upper() not in HTTP_METHODS:
                continue
            operation_id = method.upper() + " " + path
            found.add(operation_id)
            assert operation_id in OPERATIONS, operation_id
            entry = OPERATIONS[operation_id]
            if isinstance(entry, dict):
                summary, description = entry["summary"], entry["description"]
            else:
                summary, description = entry
            assert operation.get("summary") == summary, operation_id
            assert description in operation.get("description", ""), operation_id
            assert operation.get("summary", "").strip()
            assert operation.get("description", "").strip()
    assert "POST /v1/projects/{project_id}/storage:compact" not in found
    assert found == {key for key in OPERATIONS if key != "POST /v1/projects/{project_id}/storage:compact"}
