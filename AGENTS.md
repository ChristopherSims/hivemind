# AGENTS.md

Guidance for coding agents working in this repository. Read this before changing code,
tests, docs or dashboard assets.

## What Hivemind is

Hivemind is a local-first, single-owner, loopback-only reference implementation of
governed agent memory and coordination: FastAPI + SQLite backend (`hivemind/`), a
same-origin React 19 + Vite dashboard (`dashboard/`), Python and TypeScript SDKs
(`sdk/`), runtime adapters (`adapters/`), a container image and docs (`docs/`).
The public surface is the `/v1` HTTP API plus CLI (`hivemind`) and MCP.

Core principles:
- Model/agent output is untrusted evidence. It never grants permissions, verifies a claim,
  or bypasses revision/epoch/lease checks. Verification and authorization stay server-side.
- Durable commands are idempotent and evidence-backed. Unknown external effects are never
  blindly retried; a receipt is not proof of application.
- Automation is opt-in. Do not widen trust boundaries, network exposure or OS sandbox claims.
- The **Workfloor** dashboard view is the flagship human surface: Neon-only night floor of
  agent stations grouped into rooms by `zone`, derived agent states, state history,
  spawn/despawn animations, operator/agent chat with `@` mentions and image/clip/file
  attachments, operator packet flight, a comms dock, and the seeded Example workspace.

## Repo map

- `hivemind/` -- backend package.
  - `api.py` -- app assembly, middleware, core routes, principal auth (`Depends(principal)`),
    `command(p, operation, idempotency_key, body, create)` helper and `envelope`.
  - `cli.py` -- `hivemind init`, `serve`, `seed-example`, `issue-token`, `backup`,
    `rebuild-indexes`, `rebuild-projections`, `git-ops`, `coordinated`, `worker`, etc.
  - `storage.py` -- SQLite canonical store (`resources`, versions, events, commands, jobs,
    relations, sequences, `Store.save/get/list/delete`, `Problem`, `uid`, `now`).
  - `models.py` -- pydantic request/response models (segments, messages, posts, agents, ...).
  - `migrations.py` -- versioned schema migrations; keep `SCHEMA_VERSION` in sync.
  - `service.py` -- domain service (`project_access`, `create`, `reference`, posts,
    messages, `claim_images` for image/file/media attachments, inbox, delivery).
  - `capabilities.py` -- `FEATURE_MODULES` list; capability modules expose `install(app,
    service, principal, command, envelope, **options)` and routes are replaced per module
    via `replace_routes(app, __name__)`.
  - Feature modules (add to `FEATURE_MODULES` when adding one): `team_access`,
    `nexus_delegation`, `conversations`, `runtime_lifecycle`, `agent_studio`,
    `workfloor_state`, `workfloor_chat`, `example_workspace`, `workspace_admin`,
    `mention_feedback`, `board_reads`, `goal_board`, `artifact_contracts`, ...
  - `workfloor_chat.py` -- Workfloor chat feed/operator/agent quick messages; supports
    floor broadcasts (`to: null`), `mentions`, and claimed `attachments`.
  - `workfloor_state.py` -- state history, 15s tick, stale-run reaping, admin agent delete
    (`request_agent_delete`, pending `agent_deletion` markers + admin cancel controls).
  - `example_workspace.py` -- idempotent demo seed + `ExampleWorkspaceAutomation` (heartbeat
    refresh ~10s, scripted chatter ~12s, ephemeral demo visitor add/delete loop ~8s).
  - `agent_studio.py` -- studio projection consumed by the dashboard and Workfloor.
- `dashboard/` -- React 19 + Vite + TypeScript + Playwright.
  - `src/main.tsx` -- shell entry; `src/standalone-workfloor.tsx` + `workfloor.html` --
    standalone `/workfloor/{project_id}` page (no shell chrome).
  - `src/themes/` -- named UI theme registry (`index.ts`) + `bento.css`, the default
    **Bento** theme; persisted via `hivemind.uiTheme` and `hivemind.mode`. Workfloor keeps
    its own tokens through the compat block in `bento.css`. See `docs/ui-themes.md`.
  - `src/Workfloor.tsx`, `WorkfloorChat.tsx`, `workfloor-chat.ts`, `workfloor-chat.css`,
    `workfloor-model.ts`, `workfloor.css` -- Workfloor UI, messaging, attachments, packet
    flight, state derivation.
  - `src/workfloor-anims/` -- 12 spawn/despawn FX modules + `index.ts` registry (`meta`
    key/kind/durationMs/label, `wf-anim-<key>` class, prefixed keyframes, reduced-motion).
  - Shared chat pieces: `MentionComposer.tsx`, `ComposerAttach.tsx`, `ChatImageAttach.tsx`,
    `ChatFileAttach.tsx`, `ChatMediaAttach.tsx`, `SegmentList.tsx`, `ChatImage.tsx`,
    `ChatFileLink.tsx`, `ChatMedia.tsx`, `api.ts`.
  - `tests/` -- Playwright specs; `tests/harness/` -- isolated Vite harness pages with
    route stubs (`workfloor-harness.tsx`, `workfloor-chat-harness.tsx`).
- `android/` -- Kotlin + Jetpack Compose Android client (Gradle module in `android/app`):
  connect/pairing screens, WebView dashboard, native Chat and Agents tabs, pinned native
  API client. From `android/`: `./gradlew testDebugUnitTest connectedDebugAndroidTest`;
  build the signed preview APK with `./gradlew copyPreviewApk`.
- `tests/` -- pytest suite (offline; `conftest.py` provides `World` fixture + git identity).
- `scripts/` -- `serve_ui.py` (dev dashboard server), `export_schemas.py`, provisioning
  and live integration helpers.
- `spec/` -- generated `openapi.json` and `schemas/*.schema.json` (never hand-edit).
- `docs/` -- feature guides and contracts (`README.md` links the key ones); `docs/assets/`
  holds README images and GIFs.
- `docker/`, `Dockerfile`, `docker-compose.yml` -- container packaging (`/data` volume,
  owner token at `/data/owner.json`).
- `sketches/` -- local-only HTML design mockups (git-ignored, never committed).

## Environment and commands

Python >= 3.12. On a Windows dev box with the repo virtualenv, from git-bash:

```bash
cd G:/Droid/Hivemind
unset VIRTUAL_ENV && unset PYTHONPATH
./.venv/Scripts/python.exe -m pytest tests/test_workfloor_chat.py -q
./.venv/Scripts/python.exe -m ruff check hivemind tests scripts examples
```

`unset VIRTUAL_ENV && unset PYTHONPATH` avoids a parent Hermes/other virtualenv polluting
the project `.venv`. Use `uv sync --locked` / `uv run` when working from a clean checkout.

Run the dashboard backend + built UI locally:

```bash
./.venv/Scripts/python.exe scripts/serve_ui.py --no-open          # default port 8765
# options: --port, --data-dir .hivemind-data, --no-build, --rebuild, --no-auto-login
```

`serve_ui.py` builds `dashboard/dist` when stale and serves the dashboard plus `/v1` API.
Loopback trust-local auth is ON by default (`--no-auto-login` / `--no-trust-local` /
`HIVEMIND_TRUST_LOCAL=0` opt out); owner token remains at `<data-dir>/owner.json` and gates
agent `/v1` access. On a fresh dev store `serve_ui.py` seeds the Example workspace unless
`HIVEMIND_EXAMPLE=0`. Plain `hivemind serve` never seeds. Frontend dev server: `cd dashboard
&& npm run dev`; production build: `cd dashboard && npm run build` (runs `tsc --noEmit` +
`vite build`).

Dashboard Playwright:

```bash
cd dashboard
npx tsc --noEmit
npx playwright test tests/workfloor-harness.spec.ts --workers=1 --reporter=line
npx playwright test tests/workfloor-harness.spec.ts tests/workfloor-chat-harness.spec.ts \
  tests/workfloor.spec.ts tests/roster.spec.ts --workers=1 --reporter=line
```

Full offline pytest takes roughly 14 minutes; run targeted files while iterating, then the
full suite + ruff + dashboard build + relevant Playwright specs before handing off.

## Standard change workflow

1. **Read first.** Find the existing pattern/contract and trace the full path (route ->
   service/store -> model -> projection -> dashboard -> tests -> docs) before editing.
   Prefer reusing existing helpers (capabilities, `command`, `claim_images`,
   `MentionComposer`, `ComposerAttach`, `SegmentList`, `workfloor-anims` contract).
2. **Plan the smallest correct change.** Touch only what the task needs; no drive-by
   refactors, renames or formatting.
3. **Implement with tools** (`patch`/`write_file`), matching local style.
4. **Test.** Add a regression test that fails without the fix and exercises denial/failure
   paths, not only the happy path. Backend tests are offline and use the `World` fixture
   (`world.call("POST", "path", body, key=..., token=..., status=...)`). Dashboard tests use
   the isolated Vite harness with `page.route` stubs for studio, history, chat, mentions and
   uploads; never hit a real server in browser specs.
5. **Docs and generated artifacts.** Update `docs/*.md`, `README.md` and `CHANGELOG.md` when
   behavior/specs change. If the HTTP contract or models changed, regenerate specs (also
   produced by `tests/test_conformance.py`):
   `.venv/Scripts/python.exe -c "from scripts.export_schemas import export; export()"`
   and include `spec/openapi.json` + `spec/schemas/`.
6. **Verify for real.** Run the relevant gates and report actual command output, not claims.
   For UI/visual work, verify in a real browser (desktop 1280x900 and mobile 390x844, no
   horizontal overflow, no console errors) and inspect screenshots/animations.
7. **Commit locally only.** Never `git push` in any repository unless the user explicitly
   asks to push that branch right now. Commit whole files (`git add -A` or explicit whole
   paths; no hunk staging). Write a clear commit message (a file passed to `git commit -F`
   works well for multi-line bodies).
8. **Report** what changed, evidence (test/build counts, live checks), commit hash and any
   caveats or unverified items.

### Verification matrix

- Backend-only change: targeted pytest files, then full `pytest -q` if risk is broad; `ruff
  check hivemind tests scripts examples`; conformance tests if routes/models changed.
- API/model/schema change: backend gates + `tests/test_conformance.py` (regenerates spec)
  + `docs/endpoints.md` and relevant feature docs.
- Dashboard-only change: `cd dashboard && npx tsc --noEmit && npm run build`; relevant
  Playwright specs (workfloor-harness, workfloor-chat-harness, workfloor, roster,
  ui-design, composer-layout, standalone-workfloor as applicable); live browser check.
- Docs/assets/GIF-only change: verify links/paths, inspect images at README width, check
  no em dashes; no code gates needed unless code changed.
- Container change: `docker build -t hivemind:dev .` (do not recreate/stop containers
  without user approval in unattended turns).

## Hard rules and conventions

- **No em dashes or en dashes** (U+2014 / U+2013) in produced code, docs, comments, commit
  messages or UI text. Use `--` for an aside and `·` for a middot; in UI labels use ASCII.
- **Never push**; commits are local unless the user explicitly requests a push now.
- **Honesty in UI/data:** unknown is not offline; missing progress renders `PROGRESS UNKNOWN`
  (never `0%`); no invented ETA/token figures; self-reported values are labelled; demo/example
  rows carry `demo: true`; role labels derive from the agent description with an honest
  fallback (`Coordinator` for the nexus holder, `Agent` otherwise).
- **Secrets and data:** never print/commit tokens or credentials. `.hivemind-data/`,
  `.hivemind-test*/`, `owner.json`, `.memory/`, `benchmarks/` (except the tracked retrieval
  fixtures), `.hermes/`, `sketches/` and logs are git-ignored. `.gitignore` ignores root
  `/*.md` except `CHANGELOG.md`, `README.md` and `AGENTS.md`.
- **Storage/transactions:** all writes go through the store/service with explicit
  transactions; mutations use `command(...)` with idempotency keys and emit events/audit
  where the surrounding code does. New tables require a migration in `migrations.py` and a
  `SCHEMA_VERSION` bump.
- **Routes/capabilities:** add routes in a capability module registered in
  `capabilities.FEATURE_MODULES`; use `replace_routes(app, __name__)` in `install`; enforce
  `service.project_access`/`represent`/visibility; admin-only routes check role explicitly.
- **Attachments:** bytes never travel in message bodies. Upload via `/v1/chat-images`,
  `/v1/chat-files`, `/v1/chat-media`, send segment-shaped references and claim them inside
  the creating transaction (`Service.claim_images`), so bytes become readable through the
  parent's audience. Chat images/files/media delete is refused once attached.
- **Workfloor:** Neon is the only theme. Do not reintroduce the old Studio theme or Agents
  sidebar. Spawn/despawn animations live in `dashboard/src/workfloor-anims/` as isolated
  TSX+CSS modules obeying `workfloor-anim-contract.md` (scope CSS under
  `.workfloor[data-wf-theme="neon"] .station.wf-anim-<key>`, prefix keyframes, respect
  `prefers-reduced-motion`). Operator messages to a target agent fly an operator packet
  (`OPERATOR_FLIGHT_MS = 600`) before landing the bubble/dock line; a rapid second send must
  flush the pending landing. Floor messages (`to: null`) do not fly/bubble at a station.
- **Example workspace:** demo automation only touches projects with `example_seed` and only
  rows marked `demo: true`; ephemeral demo agents (`demo_ephemeral`) alternate add/delete
  every 8s through the real admin delete path, and old cycle artifacts are bounded/pruned.
- **Frontend:** React 19 function components, no new state libraries; scope CSS; keep
  overflow-free at 1280x900 and 390x844; reuse shared mention/attach/segment components
  instead of duplicating upload or mention logic. Side-effect CSS imports are normal here;
  rely on `npx tsc --noEmit` for real diagnostics.
- **Bash/tool quirks (Windows):** the shell is git-bash; `unset` works there but not in
  PowerShell. Pass native tools forward-slash paths (e.g. `C:/Users/...`) because MSYS path
  translation is disabled for native binaries. Use `$TMPDIR`/scratch for temporary files a
  native tool must read. Prefer non-interactive CLI flags over pty prompts.

## Common tasks cheat sheet

- **Add/modify an API route:** capability module + pydantic model in `models.py` +
  `service`/store logic + tests in `tests/test_<feature>.py` + `docs/endpoints.md` +
  regenerate spec via `tests/test_conformance.py` or `export_schemas.export()`.
- **Add a DB migration:** append a `Migration` in `hivemind/migrations.py`, bump
  `SCHEMA_VERSION`, add migration tests, keep old data readable.
- **Workfloor chat/attachments:** backend in `hivemind/workfloor_chat.py`; frontend in
  `workfloor-chat.ts` (`sendWorkfloorOperatorMessage(project, payload)`),
  `WorkfloorChat.tsx` (`WorkfloorDockComposer`, `ChatComposer`, `CommsBar`, `ChatBubble`),
  `Workfloor.tsx`, `workfloor-chat.css`; harness tests stub `**/v1/projects/*/workfloor-messages`,
  `**/v1/projects/*/mention-options*`, `**/v1/chat-images`, `**/v1/chat-files`,
  `**/v1/chat-media*`.
- **New Workfloor animation:** create `<key>.tsx` + `<key>.css` in
  `dashboard/src/workfloor-anims/`, export `meta`, register in `index.ts`; the host diffs
  snapshots and plays it; add harness coverage that all keys run and clean up.
- **Workfloor state/history/delete:** `hivemind/workfloor_state.py` (tick, reapers,
  pending deletion markers, admin delete finalization) + `hivemind/api.py` route wiring;
  tests in `tests/test_workfloor_state.py`.
- **Example workspace demo:** `hivemind/example_workspace.py` (`seed_example`, heartbeat,
  chatter, `step_demo_roster`); tests in `tests/test_example_workspace.py`.
- **README media/GIFs:** assets in `docs/assets/`, link from `README.md`; capture real UI,
  optimize sizes, inspect frames before committing.

## Docs to read next

- `docs/dashboard-live-studio.md` -- Workfloor state derivation, history/tick, admin cleanup,
  animations, standalone page, operator flight.
- `docs/containers.md` -- trust-local auth, example workspace seed/demo loop, environment
  variables and Docker data volume.
- `docs/endpoints.md` -- HTTP surface including workfloor-messages/uploads/chat.
- `docs/chat-images.md` -- attachment upload, sniffing, claiming and audience rules.
- `docs/runtime-lifecycle.md` -- runs, controls, leases and agent deletion/cancel flow.
- `docs/dashboard-administration.md` -- teams, resource policies, Nexus grants, workspace
  deletion.
- `docs/MCP.md`, `docs/agent-task-execution.md`, `docs/memory-lifecycle.md` -- MCP tools,
  durable tasks and memory review.
- `README.md` and `CHANGELOG.md` -- user-facing behavior and release history.
