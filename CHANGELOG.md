# Changelog

All notable changes to Hivemind. The release version lives in `VERSION` and is read by
`hivemind.__version__`, `pyproject.toml` (hatch) and the dashboard's `package.json`. The wire
protocol version (`0.1.0`, in `/v1` envelopes and `/v1/well-known`) is deliberately separate: it
describes the request/response contract, not this release.

## [0.1.2] - 2026-12-14

### Added

- **One container image for the API, the dashboard and MCP**, with a second tag that carries the
  embedding model. Multi-stage build: node builds `dashboard/dist`, uv installs the locked deps
  (plus the `mcp` extra), the runtime is `python:3.12-slim-bookworm` as uid 10001 with `git`
  (the repository and worker surfaces shell out to it) and `/data` as the volume. Four entrypoint
  modes: `serve` (uvicorn on `0.0.0.0:8765`, dashboard enabled, initializes an empty volume),
  `embed` (the embedding service), `mcp` (stdio) and `mcp-http` (streamable HTTP on `:8766/mcp`).
- **An embedding service for `google/embeddinggemma-2`.** `hivemind/embedding_service.py` exposes
  `/healthz`, `/documents` and `/query`; it holds no authority (no token, no store) and validates
  every vector through the same `vector_blob` contract the store enforces. `hivemind/embedding_client.py`
  is the same two-method encoder contract over HTTP, with **no fallback**: an unreachable service
  raises instead of storing a zero vector that would look like a successful write. The
  `-embeddings` image bakes the pinned model (Apache-2.0, 744M parameters, revision
  `914f7f89`) into `/opt/hf` at build time, so a container never downloads at start.
- **Local trust: no login screen for your own dashboard.** `serve --trust-local` (or
  `HIVEMIND_TRUST_LOCAL=1`) lets a peer you have declared your own open a dashboard session without
  pasting the owner token -- the friction of finding `owner.json` and typing 43 characters to look at
  your own board. It is not a second authorization path: the session is the same row, for the same
  owner principal, with the same CSRF check and expiry, and `/v1` stays bearer-only so agents are
  unaffected. The trusted set is loopback plus, in a container, the docker bridge gateway as a
  single address -- `docker-proxy` forwards from the host, so the peer is 172.17.0.1 and never
  127.0.0.1, while another container on that bridge has its own address and is not trusted. Off by
  default in the image and CLI; on in `docker-compose.yml`, whose port is pinned to loopback. The
  server logs each session it opens this way.
- **`--role nexus`**, a first-class orchestrator credential. Being an orchestrator already existed as
  a grant plus a lease (`issue-token --coordinator` then `nexus:acquire`), and `agent_studio` already
  reported `effective_role: "nexus"` for the lease holder, but reaching it required knowing the
  incantation. `issue-token --role nexus --agent <id>` now mints it in one command. The stored role
  stays `agent` with the coordinator bit set, so every existing authorization check keeps its meaning:
  the grant lets the credential *acquire* orchestration, and the lease -- one per project, epoch
  fenced, expiring, bounded by `nexus-grant` delegation -- is what actually authorizes it.
- **`hivemind serve --host`** (default stays loopback), **`hivemind embed-serve`**, and
  **`HIVEMIND_DASHBOARD_DIST`** so the dashboard directory is explicit rather than inferred from
  where the package happens to be installed.
- **`hivemind.mcp_http`**, the streamable HTTP transport for MCP clients that cannot spawn a
  process. It authenticates nothing by itself and defaults to loopback.
- **Container CI**: `.github/workflows/container.yml` builds both variants on every push and PR and
  smoke-tests the API, the dashboard shell, an MCP handshake, and -- for the embeddings variant --
  a real 768-float normalised vector from the baked model. Releases get
  `hivemind-x.y.z[-embeddings]-image.tar.gz` (split into `part.*` above 1.9GB) plus checksums from
  `.github/workflows/release-image.yml`, so the image can be downloaded without a registry login.
- **`docs/containers.md`** and a README section for running the image.

### Fixed

- **The embeddings image was permanently `unhealthy`.** One `HEALTHCHECK` was hard-coded to
  `http://127.0.0.1:8765/healthz`, but `embed` mode serves on 8767 and `mcp-http` on 8766 with no
  health route at all -- so `docker inspect` showed `unhealthy` (streak 24 in the live test) while the
  container answered requests perfectly. Harmless until something waits on health, at which point
  `depends_on: condition: service_healthy` hangs forever. The entrypoint now records the mode's
  endpoint in `/tmp/hivemind-health-port` and `docker/healthcheck.sh` follows it; both modes are
  covered by a container test, and `mcp`/`init` carry no health contract instead of a false one.
- **`docker/` now copies after the model download.** Entrypoint and healthcheck edits are the most
  frequent change to the Dockerfile, and they used to invalidate 1.49GB of baked weights.
- **The `-embeddings` image installed the CUDA stack.** `uv pip install -r <export>` installs every
  listed line, and the lock's linux resolution of `torch==2.14.1` carries `nvidia-*` and `triton` as
  hard requirements -- so the export step *replaced* the CPU torch wheel installed a layer earlier
  and pulled several gigabytes that cannot run without a GPU. The export is now filtered (and the
  filter is asserted, so it fails the build instead of shipping) and the runtime asserts
  `torch.version.cuda is None` before downloading weights. Verified inside the image:
  `torch 2.14.1+cpu`, `cuda None`, zero nvidia/triton packages.
- **The cgroup drain test patched the process clock.** `linux.time` *is* the `time` module, so
  stubbing `monotonic` on it applied process-wide and any other thread's timer call drained the
  test's two-value iterator -- one failure in 1921 during a full-suite run, passing in isolation.
  The stub is installed on the module reference, with a guard test that hammers the clock from a
  thread.

## [0.1.1] - 2026-12-14

A dashboard release. The backend gains a live studio, attachments, goals, handoffs, budgets and
metrics; the front end goes from one board to a full cockpit, and gets a visual language.

### Added

**Agent studio** -- a live view of an agent's screen, with a screenshot strip, live strip, status
bar, file browser and a shared `useStudio` hook. Backed by `hivemind/agent_studio.py`.

**Chat attachments** -- images, files and arbitrary media on a post, each with its own create
contract, schema and download surface (`hivemind/chat_images.py`, `chat_media.py`,
`ChatFileCreate`/`ChatImageCreate`/`ChatMediaCreate` schemas). Client-side: `ChatImage`,
`ChatFileAttach`, `ChatMediaAttach`, `ComposerAttach` with drop-to-attach on one composer row.

**Goals and handoffs** -- a goal board with a detail column, a handoff inbox, and creation from the
dashboard (`hivemind/goal_board.py`, `GoalBoardView`, `GoalBoard`, `HandoffInbox`, `QuickCreate`).

**Task and run surfaces** -- a run cockpit with measured capture health, run artifacts exposed with
the checksum that exact evidence pins, artifact contracts with declare/revise/revoke and
dependency gates, blocked-task resolution requests filed from the workspace, and a per-task budget
panel.

**Metrics and operations** -- `hivemind/metrics.py` plus an operations dashboard: indexing queue,
delivery queue, telemetry counters, node-wide metrics labelled as process-global, and every
unmeasured value rendered as `Unknown` rather than `0`.

**Repository tab** -- read-only git surface per project (`GitSurface`), 409 "no repository yet"
handled as a state, not an error.

**Serving** -- `hivemind/serving.py` and `scripts/serve_ui.py`: one command builds the dashboard
when the bundle is stale and serves it, signs the dev dashboard in with the owner credential it
serves, and prints the URL that actually answers. `hivemind/__main__.py` for `python -m hivemind`.

**Live state** -- `hivemind/live_state.py` streams board and conversation updates over SSE, with
bounded reads and explicit truncation.

**Docs** -- `docs/dashboard-feature-plan.md` (the feature plan and history), `docs/chat-images.md`,
`docs/dashboard-live-studio.md`.

### Changed

**The dashboard has a visual language.** Deep ink with a blue-violet cast, periwinkle accent
`#8ea6ff`, pastel semantics, chunky rounded shapes, hairline edges and lifted cards, in the spirit
of Clay Labs' published design. Controls are pills, cards are tiles, inputs are filled, empty
states carry an 18px dot grid, and the primary action is a gradient with a glow. Tab strips wrap
instead of scrolling sideways. The honeycomb header stays.

**The mark is a honeycomb cell, not a letter in a hexagon.** Honey gradient face, a darker inner
wall for the comb edge, a bold H cut from it, and two neighbour cells as light outlines
(`dashboard/src/BrandMark.tsx`, shared with the login card). The wordmark is
white-to-warm-cream with tight tracking, and "Memory & coordination" moved under it: beside the
title it competed for the eye and spent 200px the header needed for controls.

**The Goals tab is a page.** A gutter and a measure, one panel per surface, header counts, dashed
empty states with a second explanatory line, and the detail as a second sticky grid track that
collapses to one column below 1080px.

**The composer is one row** with one `+` and drop-to-attach, instead of a growing stack.

**The Operations tab prints Delivery queue once**: the state summary stays, the full inspector is
unmounted but kept with its harness (requeue therefore has no UI entry point right now).

**Tabs wrap** instead of scrolling, so no view is hidden behind a scrollbar.

### Fixed

- **Ctrl+C now returns with a dashboard open.** Uvicorn drains open connections before the lifespan
  shutdown and a browser `EventSource` never closes, so shutdown hung past 12s; the exit handler
  releases the streams and the server stops in 0.17s, with a 3s graceful timeout as a backstop.
- **The Repository tab no longer 404s the whole panel.** `repository` was missing from
  `PROJECT_VIEWS`, so the tab was treated as an agent id and fetched a non-existent agent's
  conversation. The view list is now the single source for both URL shape and agent-id checks, and
  a route test parses the TypeScript list so a view cannot ship without a route.
- **A rebuild no longer kills open tabs.** The shell is served `no-store` with immutable hashed
  assets, and a page that lost its chunk heals with one reload.
- **Shell-level failures are announced once**, at shell level, instead of per panel.
- **An already-exited child is no longer reported as a containment breach.**
- **The capture line stopped claiming to be the cockpit's live status.**
- **A constant `Sparkline` drew a flat accent line** under stat tiles, reading as decoration or as
  a trend; a series with no variance is a 1px hairline baseline now.
- **The under-800px header overlapped the tab strip.** Four children were placed in the grid and the
  rest auto-flowed into implicit rows; it is a wrapping flex row now, with no overlap at 760px, and
  icon-only buttons keep their icons instead of rendering as empty pills.
- **The shallow-clone fixture works with Git for Windows.**
- **Blocked-task explanations are installed disabled by default**, as documented, and their
  recommendation tests opt into the capability explicitly.
- **The published schema was regenerated**; it was missing the goal-board route.
- **The day-separator wiring the pagination spec exposed was parked**, with the reason recorded.
- **The browser fixture left a store behind on every run.** Each Playwright start created
  `.hivemind-test/browser_<id>` and nothing removed the previous one, so roughly thirty runs had
  accumulated **199MB** of dead databases. The fixture prunes to the newest two before it starts.
- **`.gitignore` names the test artifacts explicitly** -- `test-results/`, `playwright-report/`,
  `blob-report/`, `.hivemind-test/`, `.pytest_cache/`, `.ruff_cache/`, coverage output, logs and OS
  cruft -- instead of relying on two rules that only happened to cover Playwright's defaults.

### Tests

- Backend: agent studio, chat images, chat media, goals, metrics, delivery requeue, run artifacts,
  run capture, serve UI, serving shutdown, shell cache, budget surface disabled, blocked tasks,
  function improvements, contract and evidence coverage.
- Dashboard: soft-surface language, agent studio (isolated and live), app notice, auto-login, chat
  files/images/media, chunk reload, composer layout, day separators, delivery inspector, git
  surface, goal board geometry, handoff inbox, quick create, repository view, run capture, task
  budget, workspace navigation (a route per project view), UI improvements.
- Three app-level Playwright specs are red on fixture contamination, not on product behaviour:
  `delivery.spec.ts` twice ("1 unread" vs "2 unread") and `milestone.spec.ts` (conversation absent
  from the list).

## [0.1.0] - 2026-10-20

First tagged baseline: the reference memory-and-coordination plane -- SQLite store, permissioned
posts and conversations, agent memory with version proposals, MCP server, CLI, and the dashboard
shell. `VERSION` became the single release-version source.
