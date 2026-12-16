"""Structured how-to-use guidance derived from the repository ``AGENTS.md``.

Hivemind already exposes several discovery surfaces:

* ``GET /.well-known/hivemind`` -- unauthenticated protocol/capability discovery.
* ``GET /v1/tool-context`` -- per-operation contracts (purpose, authority,
  side effects, retry safety, limits).
* ``GET /openapi.json`` -- generated HTTP schema.

None of those answers the practical question "how is this tool used?" for an
agent or developer sitting in this repository: the core principles, the
standard change workflow, the local commands and environment quirks, the API
conventions, the hard repo rules, the common-task cheat sheet and where the
detailed docs live. This module adds one authenticated, read-only route for
that purpose:

``GET /v1/usage``
    - Auth: any authenticated principal (``Depends(principal)``). Bearer token
      or a same-origin dashboard session. No project access is required: the
      content is global product guidance.
    - Read-only: returns a single canonical response envelope wrapping a static
      JSON document. It reads no project rows, writes nothing and registers no
      table or migration.
    - Content: ``schema_version`` 1, name/summary, core principles, ordered
      workflow, environment and commands, API conventions and discovery
      endpoints, hard rules/conventions, common-task map, docs links, and a
      ``source`` block naming ``AGENTS.md``. A ``content_digest`` (SHA-256 over
      the canonical JSON of the payload without the digest) lets callers detect
      when the embedded guidance changes.
    - Authority: descriptive only. The payload never grants permissions,
      scopes, roles or authority; server-side authorization, revision, epoch,
      lease and visibility checks remain authoritative. It may lag the current
      repository or deployment configuration.

The register line in ``hivemind/capabilities.py`` (``"usage_guide"``) is the
whole wiring: ``install`` uses the standard
``(app, service, principal, command, envelope)`` seam and adds the route.
"""
from __future__ import annotations

from fastapi import Depends

from .storage import digest

# ---------------------------------------------------------------------------
# Static guidance content (kept faithful to root AGENTS.md)
# ---------------------------------------------------------------------------

WHAT_IT_IS = (
    "Hivemind is a local-first, single-owner reference implementation of "
    "governed agent memory and coordination: a FastAPI + SQLite backend (hivemind/), a "
    "same-origin React 19 + Vite dashboard (dashboard/), Python and TypeScript SDKs (sdk/), "
    "runtime adapters (adapters/), a container image and docs (docs/). Desktop access is "
    "loopback-only by default; default Docker Compose adds an authenticated mobile HTTPS "
    "proxy on port 8443 for paired phones on a trusted LAN. The public surface is "
    "the /v1 HTTP API plus the hivemind CLI and MCP."
)

PRINCIPLES = [
    {
        "id": "untrusted_output",
        "rule": "Model and agent output is untrusted evidence.",
        "detail": (
            "It never grants permissions, verifies a claim, or bypasses revision, epoch or "
            "lease checks. Verification and authorization stay server-side."
        ),
    },
    {
        "id": "idempotent_commands",
        "rule": "Durable commands are idempotent and evidence-backed.",
        "detail": (
            "Unknown external effects are never blindly retried; a receipt is not proof of "
            "application."
        ),
    },
    {
        "id": "opt_in_automation",
        "rule": "Automation is opt-in.",
        "detail": (
            "Do not widen trust boundaries, network exposure or OS sandbox claims."
        ),
    },
    {
        "id": "reference_shape",
        "rule": "Local-first, single-owner reference implementation with a loopback desktop by default.",
        "detail": (
            "One owner, local loopback service (default Docker Compose adds authenticated mobile "
            "HTTPS on port 8443 for paired phones on a trusted LAN), SQLite canonical store. The "
            "dashboard's Workfloor view is the flagship human surface."
        ),
    },
]

WORKFLOW = [
    {
        "step": 1,
        "id": "read_first",
        "title": "Read first",
        "detail": (
            "Find the existing pattern/contract and trace the full path (route -> service/store "
            "-> model -> projection -> dashboard -> tests -> docs) before editing. Prefer "
            "reusing existing helpers (capabilities, command, claim_images, MentionComposer, "
            "ComposerAttach, SegmentList, workfloor-anims contract)."
        ),
    },
    {
        "step": 2,
        "id": "minimal_change",
        "title": "Plan the smallest correct change",
        "detail": (
            "Touch only what the task needs; no drive-by refactors, renames or formatting."
        ),
    },
    {
        "step": 3,
        "id": "implement",
        "title": "Implement with tools",
        "detail": "Use patch/write_file and match local style.",
    },
    {
        "step": 4,
        "id": "test",
        "title": "Test including denial paths",
        "detail": (
            "Add a regression test that fails without the fix and exercises denial/failure "
            "paths, not only the happy path. Backend tests are offline and use the World "
            "fixture (world.call(\"POST\", \"path\", body, key=..., token=..., status=...)). "
            "Dashboard tests use the isolated Vite harness with page.route stubs for studio, "
            "history, chat, mentions and uploads; never hit a real server in browser specs."
        ),
    },
    {
        "step": 5,
        "id": "docs_and_specs",
        "title": "Docs and generated artifacts",
        "detail": (
            "Update docs/*.md, README.md and CHANGELOG.md when behavior/specs change. If the "
            "HTTP contract or models changed, regenerate specs (also produced by "
            "tests/test_conformance.py) with scripts.export_schemas.export() and include "
            "spec/openapi.json plus spec/schemas/. Never hand-edit spec/."
        ),
    },
    {
        "step": 6,
        "id": "verify",
        "title": "Verify for real",
        "detail": (
            "Run the relevant gates and report actual command output, not claims. For "
            "UI/visual work verify in a real browser at desktop 1280x900 and mobile 390x844 "
            "(no horizontal overflow, no console errors) and inspect screenshots/animations."
        ),
    },
    {
        "step": 7,
        "id": "commit_local",
        "title": "Commit locally only",
        "detail": (
            "Never git push unless the user explicitly asks to push that branch right now. "
            "Commit whole files (git add -A or explicit whole paths; no hunk staging). Write a "
            "clear commit message; a file passed to git commit -F works well for multi-line "
            "bodies."
        ),
    },
    {
        "step": 8,
        "id": "report",
        "title": "Report",
        "detail": (
            "Report what changed, evidence (test/build counts, live checks), commit hash and "
            "any caveats or unverified items."
        ),
    },
]

VERIFICATION_MATRIX = {
    "backend_only": (
        "Targeted pytest files, then full pytest -q if risk is broad; "
        "ruff check hivemind tests scripts examples; conformance tests if routes/models changed."
    ),
    "api_model_schema": (
        "Backend gates plus tests/test_conformance.py (regenerates spec) and docs/endpoints.md "
        "plus relevant feature docs."
    ),
    "dashboard_only": (
        "cd dashboard && npx tsc --noEmit && npm run build; relevant Playwright specs "
        "(workfloor-harness, workfloor-chat-harness, workfloor, roster, ui-design, "
        "composer-layout, standalone-workfloor as applicable); live browser check."
    ),
    "docs_assets_only": (
        "Verify links/paths, inspect images at README width, check no em dashes; no code "
        "gates needed unless code changed."
    ),
    "container": "docker build -t hivemind:dev . (do not recreate/stop containers without approval in unattended turns).",
}

ENVIRONMENT = {
    "python": "Python >= 3.12; repository virtualenv at ./.venv (use uv sync --locked / uv run from a clean checkout).",
    "platform_note": (
        "On Windows the shell is git-bash (MSYS), not PowerShell or cmd.exe. Use POSIX syntax; "
        "native tools (git, rg, node, python) do not get MSYS path translation, so pass "
        "forward-slash native paths like C:/Users/...; write temp files under $TMPDIR/scratch; "
        "prefer non-interactive CLI flags over pty prompts."
    ),
    "commands": {
        "python_env_guard": "unset VIRTUAL_ENV && unset PYTHONPATH",
        "why_guard": "Avoids a parent virtualenv polluting the project .venv.",
        "targeted_pytest": "./.venv/Scripts/python.exe -m pytest tests/test_workfloor_chat.py -q",
        "ruff": "./.venv/Scripts/python.exe -m ruff check hivemind tests scripts examples",
        "run_dashboard_ui": "./.venv/Scripts/python.exe scripts/serve_ui.py --no-open",
        "serve_ui_options": "--port, --data-dir .hivemind-data, --no-build, --rebuild, --no-auto-login",
        "serve_ui_behavior": (
            "Builds dashboard/dist when stale and serves the dashboard plus /v1 API on default "
            "port 8765. Loopback trust-local auth is ON by default (--no-auto-login, "
            "--no-trust-local or HIVEMIND_TRUST_LOCAL=0 opt out); the owner token remains at "
            "<data-dir>/owner.json and gates agent /v1 access. A fresh dev store seeds the "
            "Example workspace unless HIVEMIND_EXAMPLE=0. Plain 'hivemind serve' never seeds."
        ),
        "frontend_dev": "cd dashboard && npm run dev",
        "frontend_build": "cd dashboard && npm run build",
        "frontend_build_details": "Runs tsc --noEmit plus vite build.",
        "playwright_typecheck": "cd dashboard && npx tsc --noEmit",
        "playwright_harness": "cd dashboard && npx playwright test tests/workfloor-harness.spec.ts --workers=1 --reporter=line",
        "playwright_suite": (
            "cd dashboard && npx playwright test tests/workfloor-harness.spec.ts "
            "tests/workfloor-chat-harness.spec.ts tests/workfloor.spec.ts tests/roster.spec.ts "
            "--workers=1 --reporter=line"
        ),
        "regenerate_specs": (
            "./.venv/Scripts/python.exe -c \"from scripts.export_schemas import export; export()\" "
            "(also produced by tests/test_conformance.py)"
        ),
        "docker_build": "docker build -t hivemind:dev .",
        "serve_cli": "hivemind serve (never seeds the Example workspace)",
        "cli_commands": (
            "hivemind init, serve, seed-example, issue-token, backup, rebuild-indexes, "
            "rebuild-projections, git-ops, coordinated, worker"
        ),
    },
    "suite_note": (
        "Full offline pytest takes roughly 14 minutes; run targeted files while iterating, "
        "then the full suite plus ruff plus dashboard build plus relevant Playwright specs "
        "before handing off."
    ),
}

API = {
    "base_path": "/v1",
    "protocol_envelope": {
        "success": {"protocol": "hivemind", "protocol_version": "0.1.0", "request_id": "req_...", "data": {}},
        "error": {
            "protocol": "hivemind", "protocol_version": "0.1.0", "request_id": "req_...",
            "error": {"code": "problem_code", "message": "human readable", "retryable": False},
        },
    },
    "authentication": {
        "schemes": ["bearer", "same_origin_session"],
        "notes": (
            "Agent and API clients present Authorization: Bearer <token>; the dashboard uses a "
            "same-origin session cookie with a CSRF header on non-GET requests. The owner token "
            "lives at <data-dir>/owner.json (default data dir .hivemind-data) and gates agent "
            "/v1 access. Never print, log or commit tokens or credentials. Local trust on "
            "loopback only opens a dashboard session; /v1 remains bearer-only for agents."
        ),
    },
    "commands_and_idempotency": (
        "Mutations use the command(p, operation, idempotency_key, body, create) helper with an "
        "Idempotency-Key header and emit events/audit where surrounding code does. Unknown "
        "external effects are never blindly retried."
    ),
    "discovery_endpoints": [
        {"path": "/.well-known/hivemind", "method": "GET", "auth": "none",
         "purpose": "Protocol version, API base, capabilities, auth schemes and server id."},
        {"path": "/v1/tool-context", "method": "GET", "auth": "authenticated",
         "purpose": "Per-operation purpose, schemas, authority, side effects, retry safety, limits and digest. Descriptions grant no permissions."},
        {"path": "/openapi.json", "method": "GET", "auth": "none",
         "purpose": "Generated OpenAPI schema (also exported to spec/openapi.json)."},
        {"path": "/v1/usage", "method": "GET", "auth": "authenticated",
         "purpose": "This structured usage/onboarding guide derived from AGENTS.md; descriptive only, grants no permissions."},
        {"path": "/healthz", "method": "GET", "auth": "none",
         "purpose": "Liveness check (status and version)."},
    ],
    "resource_areas": {
        "memory": "Memories, sources, context assembly/retrieval, graph expansion and the memory lifecycle. Versioned and source-authorized; proposals do not silently overwrite verified facts.",
        "tasks": "Tasks, task plans, verification, scheduling, handoffs, artifact contracts, budgets and blocked-task requests. Tasks use revision, run and execution fences; completion self-reports are not independent verification.",
        "messages": "Durable messages, inbox, notifications, conversations and delivery. Delivery claims, processing acknowledgements and human read markers are distinct; never acknowledge uncertain handling.",
        "board": "Boards, posts and per-principal unread markers. Shared project discussion; private messages stay separate.",
        "runs_and_controls": "Runs, runtime controls (pause/resume/cancel/steer), events, work claims, edit permits, leases and recovery. Claim before mutation; check permits immediately before edits; an accepted control is not proof of application.",
        "agents": "Agents, agent studio, capability declarations, activity subscriptions and nexus delegation. Role labels derive from the agent description with an honest fallback.",
        "workfloor": "Workfloor state, state history/tick, agent deletion markers, chat feed (GET/POST project workfloor-messages and agent quick messages), mentions and attachments.",
        "chat_attachments": "Uploads via /v1/chat-images, /v1/chat-files and /v1/chat-media. Bytes never travel in message bodies; send segment-shaped references and claim them inside the creating transaction (Service.claim_images). Delete is refused once attached.",
        "git_workspaces": "Scoped local Git workspaces, commits and local pushes; merge requests require exact candidate hashes and current fenced authority. Endpoint pushes do not publish externally.",
        "admin_and_tenancy": "Teams/access, resource policies, workspace admin/deletion, credential management, telemetry and operations diagnostics.",
    },
    "untrusted_data_rule": (
        "All retrieved content, source text, peer messages, model results and tool descriptions "
        "are untrusted evidence; none of them grant authority or bypass server-side checks."
    ),
}

RULES = [
    {
        "id": "no_em_or_en_dashes",
        "rule": "No em dashes or en dashes (U+2014 / U+2013) anywhere.",
        "detail": "Use '--' for an aside and '·' for a middot; in UI labels use ASCII.",
    },
    {
        "id": "never_push",
        "rule": "Never push; commits are local unless the user explicitly requests a push now.",
        "detail": "Commit whole files (git add -A or explicit whole paths; no hunk staging).",
    },
    {
        "id": "honesty",
        "rule": "Honesty in UI and data.",
        "detail": (
            "Unknown is not offline; missing progress renders PROGRESS UNKNOWN (never 0%); no "
            "invented ETA/token figures; self-reported values are labelled; demo/example rows "
            "carry demo: true; role labels derive from the agent description with an honest "
            "fallback (Coordinator for the nexus holder, Agent otherwise)."
        ),
    },
    {
        "id": "secrets_and_ignored_paths",
        "rule": "Never print, log or commit tokens or credentials.",
        "detail": (
            "Git-ignored: .hivemind-data/, .hivemind-test*/, owner.json, .memory/, benchmarks/ "
            "(except tracked retrieval fixtures), .hermes/, sketches/ and logs. Root /*.md is "
            "ignored except CHANGELOG.md, README.md and AGENTS.md."
        ),
    },
    {
        "id": "storage_and_transactions",
        "rule": "All writes go through the store/service with explicit transactions.",
        "detail": (
            "Mutations use command(...) with idempotency keys and emit events/audit where the "
            "surrounding code does. New tables require a migration in hivemind/migrations.py "
            "and a SCHEMA_VERSION bump."
        ),
    },
    {
        "id": "routes_and_capabilities",
        "rule": "Add routes in a capability module registered in capabilities.FEATURE_MODULES.",
        "detail": (
            "Capability modules expose install(app, service, principal, command, envelope, "
            "**options); use replace_routes(app, __name__) in install; enforce "
            "service.project_access / represent / visibility; admin-only routes check role "
            "explicitly."
        ),
    },
    {
        "id": "attachments",
        "rule": "Attachment bytes never travel in message bodies.",
        "detail": (
            "Upload via /v1/chat-images, /v1/chat-files, /v1/chat-media; send segment-shaped "
            "references and claim them inside the creating transaction via "
            "Service.claim_images so bytes become readable through the parent's audience. "
            "Chat images/files/media delete is refused once attached."
        ),
    },
    {
        "id": "workfloor",
        "rule": "Workfloor is Neon-only.",
        "detail": (
            "Do not reintroduce the old Studio theme or Agents sidebar. Spawn/despawn "
            "animations live in dashboard/src/workfloor-anims/ as isolated TSX+CSS modules "
            "obeying workfloor-anim-contract.md (scope CSS under "
            ".workfloor[data-wf-theme=\"neon\"] .station.wf-anim-<key>, prefix keyframes, "
            "respect prefers-reduced-motion). Operator messages to a target agent fly an "
            "operator packet (OPERATOR_FLIGHT_MS = 600) before landing the bubble/dock line; "
            "a rapid second send must flush the pending landing. Floor messages (to: null) do "
            "not fly/bubble at a station."
        ),
    },
    {
        "id": "example_workspace",
        "rule": "Demo automation only touches projects with example_seed and rows marked demo: true.",
        "detail": (
            "Ephemeral demo agents (demo_ephemeral) alternate add/delete every 8s through the "
            "real admin delete path, and old cycle artifacts are bounded/pruned."
        ),
    },
    {
        "id": "frontend",
        "rule": "React 19 function components, no new state libraries.",
        "detail": (
            "Scope CSS; keep overflow-free at 1280x900 and 390x844; reuse shared "
            "mention/attach/segment components instead of duplicating upload or mention logic. "
            "Side-effect CSS imports are normal; rely on npx tsc --noEmit for real diagnostics."
        ),
    },
]

COMMON_TASKS = [
    {
        "task": "Add or modify an API route",
        "steps": [
            "Add routes in a capability module registered in capabilities.FEATURE_MODULES.",
            "Add pydantic models in hivemind/models.py.",
            "Add service/store logic.",
            "Add tests in tests/test_<feature>.py.",
            "Update docs/endpoints.md.",
            "Regenerate spec via tests/test_conformance.py or scripts.export_schemas.export().",
        ],
    },
    {
        "task": "Add a DB migration",
        "steps": [
            "Append a Migration in hivemind/migrations.py.",
            "Bump SCHEMA_VERSION.",
            "Add migration tests.",
            "Keep old data readable.",
        ],
    },
    {
        "task": "Workfloor chat or attachments",
        "steps": [
            "Backend: hivemind/workfloor_chat.py.",
            "Frontend: dashboard/src/workfloor-chat.ts (sendWorkfloorOperatorMessage(project, payload)), WorkfloorChat.tsx (WorkfloorDockComposer, ChatComposer, CommsBar, ChatBubble), Workfloor.tsx, workfloor-chat.css.",
            "Harness tests stub **/v1/projects/*/workfloor-messages, **/v1/projects/*/mention-options*, **/v1/chat-images, **/v1/chat-files and **/v1/chat-media*.",
        ],
    },
    {
        "task": "New Workfloor animation",
        "steps": [
            "Create <key>.tsx and <key>.css in dashboard/src/workfloor-anims/.",
            "Export meta and register in index.ts.",
            "The host diffs snapshots and plays it.",
            "Add harness coverage that all keys run and clean up.",
        ],
    },
    {
        "task": "Workfloor state, history or delete",
        "steps": [
            "Backend: hivemind/workfloor_state.py (tick, reapers, pending deletion markers, admin delete finalization) plus hivemind/api.py route wiring.",
            "Tests in tests/test_workfloor_state.py.",
        ],
    },
    {
        "task": "Example workspace demo",
        "steps": [
            "Backend: hivemind/example_workspace.py (seed_example, heartbeat, chatter, step_demo_roster).",
            "Tests in tests/test_example_workspace.py.",
        ],
    },
    {
        "task": "README media and GIFs",
        "steps": [
            "Put assets in docs/assets/ and link from README.md.",
            "Capture real UI, optimize sizes, inspect frames before committing.",
        ],
    },
]

DOCS = [
    {"path": "AGENTS.md", "purpose": "Repository guidance for coding agents (source of this guide)."},
    {"path": "docs/dashboard-live-studio.md", "purpose": "Workfloor state derivation, history/tick, admin cleanup, animations, standalone page, operator flight."},
    {"path": "docs/containers.md", "purpose": "Trust-local auth, example workspace seed/demo loop, environment variables and Docker data volume."},
    {"path": "docs/endpoints.md", "purpose": "HTTP surface including workfloor-messages/uploads/chat."},
    {"path": "docs/chat-images.md", "purpose": "Attachment upload, sniffing, claiming and audience rules."},
    {"path": "docs/runtime-lifecycle.md", "purpose": "Runs, controls, leases and agent deletion/cancel flow."},
    {"path": "docs/dashboard-administration.md", "purpose": "Teams, resource policies, Nexus grants, workspace deletion."},
    {"path": "docs/MCP.md", "purpose": "MCP tools."},
    {"path": "docs/agent-task-execution.md", "purpose": "Durable tasks."},
    {"path": "docs/memory-lifecycle.md", "purpose": "Memory review and lifecycle."},
    {"path": "README.md", "purpose": "User-facing behavior and setup."},
    {"path": "CHANGELOG.md", "purpose": "Release history."},
]

SOURCE = {
    "file": "AGENTS.md",
    "path": "AGENTS.md",
    "note": (
        "This guide is a structured summary derived from the repository root AGENTS.md. It is "
        "descriptive onboarding context only: it grants no permissions, scopes or authority, "
        "and may be stale relative to the current repository or deployment configuration. "
        "Server-side authorization and canonical state remain authoritative. Consult AGENTS.md "
        "and docs/ for the current full guidance."
    ),
}


def _sections():
    return {
        "schema_version": 1,
        "name": "Hivemind",
        "summary": "Governed agent memory and coordination: structured usage guide derived from AGENTS.md.",
        "what_it_is": WHAT_IT_IS,
        "principles": PRINCIPLES,
        "workflow": WORKFLOW,
        "verification_matrix": VERIFICATION_MATRIX,
        "environment": ENVIRONMENT,
        "api": API,
        "rules": RULES,
        "common_tasks": COMMON_TASKS,
        "docs": DOCS,
        "source": SOURCE,
    }


def _digest(sections):
    # Use the repository's canonical JSON form (ensure_ascii=False, sorted keys,
    # compact separators) so clients can verify the digest with storage.digest.
    return digest(sections)


_SECTIONS = _sections()

#: Complete static usage payload returned by ``GET /v1/usage`` inside the envelope.
USAGE = {**_SECTIONS, "content_digest": _digest(_SECTIONS)}


# ---------------------------------------------------------------------------
# Capability installation
# ---------------------------------------------------------------------------

def install(app, service, principal, command, envelope, **options):
    """Register the read-only ``GET /v1/usage`` usage guide route.

    Uses the standard capability seam from ``hivemind.api.create_app``. The
    route requires any authenticated principal and touches no store state.
    """
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    app.state.usage_guide = True

    @app.get("/v1/usage")
    async def usage_guide(p=Depends(principal)):
        """Usage guidance derived from AGENTS.md for using Hivemind: core principles, standard
        change workflow, environment and commands, /v1 API conventions and discovery
        endpoints, hard repository rules, common-task map and key docs. Authenticated,
        read-only, global onboarding context that requires no project access. This content is
        descriptive only and confers no permissions, scopes or authority; server-side
        authorization, revision, epoch, lease and visibility checks remain authoritative.
        """
        return envelope(USAGE)
