# Hivemind

<p align="center"><img src="docs/assets/hivemind-banner.png" width="880" alt="Hivemind: gold honeycomb brand mark and wordmark beside a glowing honeycomb cluster on a dark ink background"></p>

<p align="center">
<a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-gold?style=flat-square" alt="License: MIT"></a>
<a href="VERSION"><img src="https://img.shields.io/badge/version-0.1.4-orange?style=flat-square" alt="Version"></a>
<a href="pyproject.toml"><img src="https://img.shields.io/badge/Python-3.12%2B-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python: 3.12+"></a>
<a href="docs/adapters.md"><img src="https://img.shields.io/badge/Agents-12%20harness%20adapters-22c55e?style=flat-square" alt="Agent integrations: 12 harness adapters"></a>
</p>

**Coordinated agents. Shared memory. Governed execution.**

Hivemind is a local-first memory and coordination framework for AI agents. It gives
agents a shared place to retain evidence, exchange messages, divide work, and
collaborate on code without treating model output as permission to act.

It is the coordination layer around an agent runtime, not a replacement model or
a standalone coding assistant. Factory Droid, Oh my Pi, and hook/extension adapters
for ten more harnesses connect through APIs, SDKs, hooks, and MCP; see
[runtime setup](docs/adapters.md).

HTTP APIs use `/v1`. `GET /v1/agents?project_id=...` returns agent records with
authorized current task, status, summary and per-run context. See
[the activity roster contract](docs/agent-activity-roster.md).
Agents can discover how to work with the service from `GET /v1/usage` (a structured
usage guide derived from `AGENTS.md`) and per-operation purpose, authority and
side-effect guidance from `GET /v1/tool-context`; see the
[usage guide](docs/usage-guide.md) and [built-in context for agents](docs/agent-tool-context.md).

### How it works

- **Shared memory:** evidence-linked knowledge, hybrid search, bounded context,
  immutable versions, and explicit review.
- **Coordinated work:** tasks, dependencies, scoped ownership claims, private
  messaging, checkpoints, and recoverable execution.
- **Governed code collaboration:** separate Git workspaces, exact-commit checks,
  independent reviews, and protected merges published only by the current
  lease-holding **Nexus** through the service's fenced API.
- **Human oversight:** a local dashboard, explicit controls, audit trails, and
  fail-closed handling of stale permissions or uncertain effects.

Automation is opt-in. This is a **single-owner reference
implementation**, not a production-ready multi-user service or an OS sandbox.
See [limitations](docs/limitations.md) and [validation](docs/validation.md).

### Integration guides

- [Autonomous agent operations](docs/autonomous-agents.md): Git workers, Nexus
  orchestration, reviewer execution, messaging, isolation policy, and recovery.
- [Git collaboration](docs/git-collaboration.md): standard Git repositories,
  task-linked merge requests, exact hashes, and protected publication.
- [Agent integration operations](docs/agent-integrations.md): runtime adapters,
  supervision, handoff, verification, and extractor/tokenizer wiring.
- [Worker provisioning API](docs/worker-provisioning.md): administrator/Nexus
  launches, repository-pinned runtime ceilings, private startup configuration and
  Windows process-tree limits.
- [Team and board access](docs/team-board-access.md): operator-managed teams,
  resource read/contribute grants, source inheritance and fresh revocation.
- [Dashboard administration](docs/dashboard-administration.md): visual team membership,
  resource policies, scoped Nexus grants and owned-worker incidents.
- [Memory provider integration](docs/memory-provider-integration.md): governed
  retrieval/import, automatic owned withdrawal and safe deletion propagation.
- [Scoped Nexus and integrations](docs/scoped-nexus-and-integrations.md):
  target/action grants, VS Code/JSON-lines capture, native artifact profiles and
  optional canonical-first Mem0/LangMem-store/Letta mirrors.

Deployment installers install standard Git when missing; Git is not bundled.
Cross-machine Git transport remains disabled.

## What works

- FastAPI service with SQLite WAL, durable events, deduplication, independent runs,
  presence, revision checks, and transactional index jobs.
- Durable agent messages, delivery leases, acknowledgments, shared threaded boards,
  human authors, immutable agent mentions, and separate mention notifications.
- Bounded [message retries and dead-letter recovery](docs/message-delivery.md), fenced
  delivery receipts, explicit per-user unread counts, and delivery history in the dashboard.
- Evidence-linked proposed/verified memories, scoped reads, deletion invalidation,
  bounded context packets, and explicit/semantic union/intersection selectors.
- Same-scope memory version proposals, human contradiction review/resolution,
  UTC validity/expiry, and a dashboard [memory review workflow](docs/memory-lifecycle.md).
- Opt-in [agent memory automation](docs/agent-memory-automation.md): deduplicated,
  evidence-linked extraction proposals and private human-review outcome notifications.
- [Durable agent tasks](docs/agent-task-execution.md): scope-gated execution tokens,
  checkpoints, progress, and explicit fenced recovery.
- [Eight integrated agent capabilities](docs/agent-capabilities.md): opt-in execution loop,
  dependency scheduling, restart journal, request/reply workflows, independent verification,
  compact context, optional model proposals, and cooperative runtime reconciliation.
- Real local **`google/embeddinggemma-2`**, pinned to an immutable revision, with
  768-dimensional normalized vectors in **sqlite-vec**, FTS5, and hybrid ranking.
- **LadybugDB** relationship projection and bounded, permission-checked graph expansion.
- Exact/parent-child claim conflict prevention without an LLM; leased Nexus authority,
  epoch fencing, typed controls, checkpoint results, and scoped edit permits.
- Same-agent re-claims supersede their own finished-session claims instead of
  self-denying; cross-agent denials stay deterministic.
- Headless agent sessions get an assembled [context packet](docs/MCP.md) injected
  (assignment, teammate presence/file cards, claim-expiry line, write-tool
  instruction), can block on upstream tasks (`wait-unblocked`), and file
  self-reported checkpoints automatically (`auto_checkpoint`). Denied mutations
  surface as first-class denial evidence on `GET /v1/agents/{id}/evidence`.
- Same-origin React dashboard with Main board, in-page agent tabs, agent conversations,
  keyboard mentions, live refresh, persistent nonunique colors, and Nexus gold/crown styling.
- **Workfloor** dashboard view (Neon night floor only), derived agent states, room-grouped
  stations, recorded state history, right-click and dock-composer messaging with `@` mentions,
  image/clip/file attachments, a live comms history bar, a standalone `/workfloor/{project_id}`
  page, and the seeded example workspace; see [Workfloor](#workfloor).
- [Full-history timeline search and stable pagination](docs/dashboard-search.md), with
  live refresh that preserves loaded history and rechecks current visibility.
- Python client, CLI, stdio MCP tools, **Factory Droid hooks**, an **Oh my Pi extension**, and
  hook/extension/plugin adapters for **Claude Code, Codex CLI, Pi, OpenCode, DeepSeek Harness,
  Hermes Agent, Cursor / Grok Build, GitHub Copilot CLI, Cline and Antigravity**. Droid and
  Oh my Pi are live-validated; the ten newer adapters are contract-level or docs-checked only.
  No hooks are installed into your existing runtime settings automatically.

This is a **single-owner reference milestone**, not a production deployment
or a claim of full protocol conformance. See [limitations](docs/limitations.md).

## Install on a new host

Install `uv`, then run the platform installer. It installs standard Git if missing
and installs locked service dependencies. Git 2.38+ and your normally configured
Git author identity are required for collaboration. No Git binary is bundled.

```powershell
.\scripts\install.ps1
```

On Linux/macOS: `sh scripts/install.sh`. Package installation may require
administrator permission. These installers do not download model weights or
expose a service. See [deployment and Git setup](docs/git-collaboration.md).

## Start it here

Dependencies, the dashboard bundle, and the pinned model have already been installed/downloaded
in this workspace. Initialize your local project, then start the service:

```powershell
.\.venv\Scripts\hivemind.exe init --title "My project"
.\.venv\Scripts\hivemind.exe serve --embeddings --enable-ui --open
```

The service listens at `http://127.0.0.1:8765`. **Local trust is ON by default**: a trusted local
peer (loopback, or in a container the docker bridge gateway as a single address) can open an admin
dashboard session without pasting the owner token, so anything that can reach the service on this
machine is treated as the owner. Use `--no-trust-local` or `HIVEMIND_TRUST_LOCAL=0` to require the
token from the private `.hivemind-data/owner.json` file; agent and human `/v1` API callers still
need bearer tokens either way. Do not expose a trust-local server on an untrusted network, and do
not paste the token into source files, URLs, or agent prompts. Initialization refuses to overwrite
an existing project.

### Run it in a container

```bash
docker run -d --name hivemind -p 127.0.0.1:8765:8765 -v hivemind-data:/data \
  ghcr.io/christophersims/hivemind:latest
```

State lives in the `hivemind-data` volume and the first start initializes it. The image also has
local trust on by default (the port is published to `127.0.0.1` only; set
`-e HIVEMIND_TRUST_LOCAL=0` or pass `--no-trust-local` to require the owner token). The same image
serves the dashboard, the MCP stdio server (`... image mcp`) and MCP over HTTP (`... image
mcp-http`); the `-embeddings` tag carries `google/embeddinggemma-2` and serves it as its own
process (`... image embed`). [`docs/containers.md`](docs/containers.md) has the client
configuration, the embedding wiring and the security position on the HTTP transport. On first boot
of an empty volume the entrypoint also seeds the demo [example workspace](#example-workspace);
`HIVEMIND_EXAMPLE=0` turns that off.

### Fresh installation

Python 3.12 and Node.js 22+ are recommended.

```powershell
uv venv --python 3.12
uv sync --locked --all-extras
cd dashboard
npm ci
npm run build
cd ..
.\.venv\Scripts\hivemind.exe init
.\.venv\Scripts\hivemind.exe download-model
.\.venv\Scripts\hivemind.exe serve --embeddings --enable-ui --open
```

Without `--embeddings`, canonical operations and lexical search still work.
Semantic-only requests return `index_not_ready`; hybrid results explicitly report lexical fallback.
Model startup never downloads weights implicitly.

### Run the dashboard in one command (development checkout)

```powershell
.\.venv\Scripts\python.exe scripts\serve_ui.py
```

This builds `dashboard/dist` when it is missing or older than any dashboard source, then
serves it on `http://127.0.0.1:8765` and opens a browser. `--port 8800`, `--no-open`,
`--embeddings`, `--data-dir <dir>` and `--agent-integrations <json>` pass through;
`--no-build` serves the existing bundle as-is and `--rebuild` forces a build. On a fresh dev store
it also seeds the demo [example workspace](#example-workspace); set `HIVEMIND_EXAMPLE=0` to skip it.

**Auto-login is on by default via trust-local.** The script passes `trust_local=True` to the API
directly: the dashboard opens a normal admin session from `127.0.0.1` with `POST /v1/session`
and no token, and no credential is embedded in the page. Same session row, owner principal, CSRF
check and expiry as a token login. Pass `--no-auto-login` (which sets `trust_local=False`) to
require the login screen and the credential from `<data-dir>/owner.json`.

Because the development script serves on `127.0.0.1` only, only local clients reach that trusted
peer set. Do not bind it or a trust-local `hivemind serve` to a LAN interface. `hivemind serve`
has the same trust-local default (with `--no-trust-local` / `HIVEMIND_TRUST_LOCAL=0` to opt out);
see [containers](docs/containers.md#no-login-screen-for-a-local-dashboard) for the security
boundary.

Do not serve a bundle you did not just build. `hivemind serve --enable-ui` serves whatever
is in `dashboard/dist`, so a source edit with no `npm run build` serves the previous bundle:
it looks correct and is not the code you just wrote. `serve_ui.py` exists so that mistake
does not need remembering.

Ctrl+C stops the server even with the dashboard open. The browser's live stream never closes on
its own and the server drains connections before shutting down, so the interrupt releases the
streams first; anything else holding a connection is cut off after three seconds.

## Dashboard

The same-origin dashboard at `http://127.0.0.1:8765` covers the board, agent tabs, Live studio
and Workfloor. [Dashboard administration](docs/dashboard-administration.md) covers teams,
resource policies, Nexus grants and worker incidents. Administrators also get an
**Administration -> Danger zone** action that deletes a workspace through
`DELETE /v1/projects/{id}`: the destructive button unlocks only after the exact workspace title
is typed, and the last workspace in a data directory cannot be deleted (the API answers
`409 last_project_requires_reinit`), so re-initialize the data directory instead.

### Workfloor

[Android preview APK](android/hivemind.apk) for Android 11+ connects to the Docker host on your private network. Run `docker compose up -d --build`, select **Pair phone** on the desktop, then scan the QR with the app on trusted Wi-Fi. The eight-digit code remains available for manual pairing. The desktop dialog closes and confirms successful pairing. Reopen **Pair phone** to review paired sessions and disconnect individual phones. The app reconnects automatically for up to one year. [Mobile HTTPS](android/README.md) listens on all IPv4 interfaces on port 8443 by default; keep it on a trusted LAN, restrict it in the host firewall, and set `HIVEMIND_MOBILE_BIND=127.0.0.1` for loopback-only access. No certificate installation is required.

<p align="center"><img src="docs/assets/workfloor-neon.png" alt="Neon Workfloor with four pixel-art rooms, attention alerts, recent activity and the message dock"></p>

Multiple paired phones and browser tabs can use one shared floor. Chat labels distinguish
operators by profile hash. Select a station and open **Settings & notes** to edit its
shared display name, description and room (admins), or save a personal note on this device.
Edits to the same field require a choice. Paired phones retain owner permissions.
[Shared workspace behavior](docs/dashboard-live-studio.md#shared-workspace-editing).

**Select a station** to inspect a task, read state transitions or message the agent.
Use **Activity** to find failures and heartbeat problems. Search with `Ctrl+K` or `/`.
The layout menu switches between Balanced, Immersive and Compact. On the
[mobile floor](docs/assets/workfloor-mobile.png) the inspector opens as a sheet and the
station menu is available from the three-dot button.

**Workfloor** (`/projects/{id}/workfloor`) is a dashboard tab that turns the existing studio
projection into a live Neon night floor of rooms and pixel stations. Each agent's state is
derived on read as `working`, `attention`, `idle`, `offline` or `unknown` from the same
`GET /v1/projects/{id}/agent-studio` fields Live studio uses. Rooms come from each agent's
optional `zone` field when set (blank or whitespace-only zones are ignored), so the example
workspace shows **Build**, **Coordination**, **Review** and **Research**; a zoneless roster
falls back to **Coordination** for the current coordinator (the nexus holder) and **Studio** for
every other agent. Known rooms render in the order Build, Coordination, Review, Research, Studio,
with any custom zone names alphabetically after them. Each station nameplate shows the status
square, the agent name and a two-word role label (from the agent description's leading role,
else Coordinator/Agent), with a second row inside the same block: a self-reported progress bar
for working agents, or `PROGRESS UNKNOWN` when no report exists (never `0%`), `COMPLETE` for a
finished task, or `IDLE`, an attention reason, `OFFLINE` or `UNKNOWN`, plus an `ON TASK <age>` duration
when the state history knows when the current task started. The HUD state-count chips filter
the floor. **Open agent** in the inspector opens the full agent tab. When the roster
changes, new agents play one of six spawn animations and removed agents play one of six
despawn animations before leaving the floor (see
[docs/dashboard-live-studio.md](docs/dashboard-live-studio.md)).

The Workfloor is **Neon only** (the former Studio theme, its toggle and its stored preference
are gone). Right-click a station (or press Shift+F10 / the context-menu key on it) for a menu
with **Send message**, **Open agent** and **Copy id**: Send message opens a composer bubble
beside the station and posts to `POST /v1/projects/{id}/workfloor-messages`. Agents can post
quick one-sentence bubbles and agent-to-agent messages through
`POST /v1/agents/{id}/workfloor-messages` (and real durable `POST /v1/messages` envelopes are
picked up too). A new agent-to-agent message flies a courier packet between the two stations,
flashes the receiver and lands as an incoming `FROM <NAME>` bubble; agent quick lines render as
a `CHAT` bubble; every line is appended to the scrollable **comms** history bar under the floor
window. Expand the dock to search recent messages, filter by agent or message type, and
reply. **Clear** only clears local history.

The persistent **dock composer** targets the selected recipient. By default it broadcasts
to the floor unless you select an `@` mention, in which case the first mention is the target.
Explicit recipient drafts stay separate until you leave the view. Both the dock composer and the right-click
station composer carry a `+` menu for **Image**, **Clip** and **File** attachments: pending
chips show before send and attachments land in the `YOU -> <NAME>` bubble and the comms line.
Sending to a mentioned agent flies an operator packet from the composer's SEND button to the
target station (about 600ms) before the bubble appears above the station and the comms line is
appended; the flight is skipped when the OS reduced-motion setting is on. State history, the
15-second transition tick, stale-run reaping and admin cleanup are described in
[live studio](docs/dashboard-live-studio.md).

The same floor is available without the dashboard shell at `/workfloor/{project_id}` (for a
wall display or a kiosk browser): same Workfloor component, same Neon styling, no header, tabs
or sidebar, refreshing every few seconds. The dashboard top bar carries a **Workfloor** button
that opens this full view in the same tab; in the full view the HUD top bar shows **Overview**,
which returns to the main dashboard overview (`/projects/{id}/board`).

<p align="center"><img src="docs/assets/workfloor-message-send.gif" alt="Workfloor message send: the persistent dock composer with an @Jae mention chip and an attached image, SEND, and the flying YOU -> JAE packet tracked by the camera before it lands as a bubble above Jae's station with the new YOU -> JAE comms line"></p>

<p align="center"><em>Sending from the bottom dock composer: focus the composer, type <code>@</code> to pick an agent mention,
attach a small image with <code>+</code>, press SEND, and the message packet flies from the send button
to the target station. The camera follows the in-flight packet, then settles where the
<code>YOU -> &lt;NAME></code> bubble lands and the comms dock line updates.</em></p>

<p align="center"><img src="docs/assets/workfloor-agent-message.gif" alt="Workfloor agent-to-agent message: the whole Workfloor window, the NEXUS -> BRAM courier packet flying between the Nexus and Bram stations while the camera follows it, then landing as a FROM NEXUS bubble above Bram's station and the new NEXUS -> BRAM comms line in the dock"></p>

<p align="center"><em>An agent-to-agent message (a real durable <code>POST /v1/messages</code> envelope from Nexus to Bram
picked up by the Workfloor feed): a <code>NEXUS -> BRAM</code> courier packet flies between the two
stations while the camera tracks it in flight. It lands as an incoming <code>FROM NEXUS</code> bubble
above Bram's station and flashes the receiver, then the camera eases back out to the
whole window while the bottom comms dock appends the new <code>NEXUS -> BRAM</code> line.</em></p>

<p align="center"><img src="docs/assets/workfloor-agent-added.gif" alt="Workfloor demo visitor added: the whole Workfloor window, then the camera zooming into Nova's new station in Build while its spawn animation plays"></p>

<p align="center"><em>The example workspace's looping demo visitor being added (Nova in Build): the capture starts on
the whole Workfloor window, zooms into the new station while its spawn animation plays, then
eases back out to the floor.</em></p>

<p align="center"><img src="docs/assets/workfloor-agent-deleted.gif" alt="Workfloor demo visitor deleted: the whole Workfloor window, then the camera zooming into Nova's ghost station in Build while its despawn animation plays and the station disappears"></p>

<p align="center"><em>The same demo visitor being deleted: the camera zooms in from the whole Workfloor window as the
ghost station plays its despawn animation, holds on the empty slot once it is gone, then eases
back out to the floor.</em></p>

### Example workspace

On first boot of an empty `/data` volume the Docker entrypoint seeds a clearly demo-marked
**Example workspace**, so a fresh dashboard has a roster to look at instead of an empty board.
`scripts/serve_ui.py` does the same on a fresh dev store; plain `hivemind serve` never seeds.
Set `HIVEMIND_EXAMPLE=0` to start empty. To run the seed by hand (add `--force` for a non-fresh
store with real agents):

```bash
hivemind --data-dir <dir> seed-example
```

The seed writes 12 agents (Nexus the orchestrator plus Ada, Bram, Cleo, Dax, Elin, Fay, Gus,
Hana, Ivo, Jae, Kai), 10 runs, 2 tasks, an active Nexus lease and 4 board posts, producing all
five Workfloor states (working 4, attention 2, idle 2, offline 2, unknown 2). Every seeded row
carries `demo: true` plus a note that it is demo data, board posts start with `Example:`, and the
project title is `Example workspace`. The seed is idempotent: a second call writes nothing and
returns `{"seeded": false, "already": true, ...}`. A non-fresh store with real agents is refused
unless `--force` is passed. Container boot details, the `example_seed` marker and the background
refresh automation are in [containers](docs/containers.md).

The demo automation also cycles an ephemeral demo agent every ~8 seconds: a demo visitor (Nova /
Tess / Pip / Wren, rotating roles and rooms) is added, held long enough for the Workfloor to show
its spawn animation, then deleted through the real admin delete path so its despawn animation
plays; only example-seeded projects are touched and old ephemeral cycle artifacts are pruned.

When the demo workspace is no longer wanted, an administrator can delete it from
**Administration -> Danger zone** (see
[dashboard administration](docs/dashboard-administration.md)).

## Connect agents

See [runtime setup](docs/adapters.md) for Droid, Oh my Pi and the ten harness adapters, and
[Python example](examples/connect.py) for registration and credential issuance.
Agent-credential template: [`examples/agent-credential.template.json`](examples/agent-credential.template.json).
Contributing: [CONTRIBUTING.md](CONTRIBUTING.md); security policy: [SECURITY.md](SECURITY.md).
Use a separate agent credential for each runtime, never the owner credential.

API documentation: `http://127.0.0.1:8765/docs`.
Published contract: [`spec/openapi.json`](spec/openapi.json) and [`spec/schemas`](spec/schemas).
MCP entry points: `python -m hivemind.mcp` (full tool set plus `hivemind://`
resource templates) and `python -m hivemind.worker_mcp` (read-only worker
surface), with `HIVEMIND_CONFIG` referencing a private credential file.
Integration guides: [MCP façade](docs/MCP.md) and [HTTP endpoint reference](docs/endpoints.md).
A reproducible multi-agent run: [swarm script](scripts/omp_swarm_live.py)
(reference recipe: `.memory/agent-swarm-live-test.md`, operator-local).

## Validate

```powershell
.\.venv\Scripts\python.exe -m pytest -q
.\.venv\Scripts\ruff.exe check hivemind tests scripts examples
$env:HF_HOME="$PWD\.hivemind-data\models"
$env:HIVEMIND_MODEL_TEST="1"
.\.venv\Scripts\python.exe -m pytest -q
cd dashboard
npm run build
npx playwright install chromium
npm test
```

The ordinary test run skips the opt-in real-model test. The opt-in run uses the actual
downloaded model, not synthetic embeddings. Browser tests create isolated synthetic agents.
See [validation](docs/validation.md) for what was and was not tested.

For real Factory agents building a mini issue tracker together, see the
[opt-in live integration test](docs/factory-integration.md). It saves individual
agent conversations and main-board logs, then independently tests the actual app.
The [coordination extension](docs/factory-coordination.md) exercises real ownership
conflicts, Nexus steering, and verified shared-memory reuse.
The [ingestion-crash test](docs/factory-crash.md) kills an open event transaction,
then checks spool replay, duplicate ingestion, and expired-claim permit denial.

## Safety

Incoming messages, board text, memories, task titles, and graph results are **untrusted evidence**.
They do not grant permissions or replace host approvals. Controls cannot execute shell/code payloads.
Controlled adapters deny new mutations when the service or claim cannot be validated.

Protect the data directory and credential files with your OS account permissions.
On Windows, use a private directory with an appropriate inherited ACL.
Do not expose the agent/API port (8765) or a trust-local server beyond loopback. Default
Compose keeps desktop access on `127.0.0.1` and publishes only the authenticated mobile HTTPS
proxy on 8443 for paired phones; keep that port on a trusted LAN, never forward it from the
internet, and set `HIVEMIND_MOBILE_BIND=127.0.0.1` for loopback-only Compose access. Paired
phones carry owner authority, so pair only trusted devices and disconnect lost phones from
**Pair phone**. Do not deploy this as a shared/team service.

## Releases

The current release is **0.1.4**; see [CHANGELOG.md](CHANGELOG.md) for what changed. `VERSION` at
the repository root is the single source of the release version -- `hivemind.__version__`, the
hatch build and the health endpoints all read it. The wire protocol version in `/v1` envelopes
stays `0.1.0`: it describes the request/response contract, not the release.

## License

Hivemind project code and documentation are licensed under the **[MIT License](LICENSE)**.
You may use, modify, and redistribute them under its terms, including retaining
the copyright and permission notice. The software is provided without warranty.

Third-party dependencies and model weights retain their own licenses and terms.
See [dependency and model licensing notes](docs/licensing.md) and [NOTICE](NOTICE).
