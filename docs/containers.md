# Container images

For [decision models](decisions.md), decision inference stays disabled until an administrator
configures a profile. The default container image ships embedded Laya support (`--extra laya`
with CPU torch); an embedded Laya profile still needs the pinned Laya checkout mounted read-only
at the configured directory path. An embedded TAMEV deployment needs the optional decisions
dependencies and a read-only weights directory mounted at the configured path. Loopback HTTP
refers to the container's own network namespace. Do not publish a model port. Restore weights
separately from workspace backups and test the selected profile before use. Build with
`docker build --build-arg WITH_DECISIONS=1 -t hivemind:decisions .` for the CPU TAMEV
dependencies. Mount the private integration JSON read-only and set
`HIVEMIND_AGENT_INTEGRATIONS` to its absolute path inside the container.

Two images from one Dockerfile:

| Image | What is inside | Rough size |
|---|---|---|
| `hivemind:<version>` (default) | API, dashboard bundle, MCP (stdio + HTTP), `git`, `google/embeddinggemma-2` baked in, torch (CPU), embedded Laya (`laya` extra) | 4.6 GB on disk, 1.3 GB to pull |
| `hivemind:<version>-no-embeddings` | API, dashboard bundle, MCP (stdio + HTTP), `git`; no torch, no embedding model, no Laya | 420 MB on disk |

The default image carries the embedding model (744M parameters, 1.49 GB of weights) and the
`laya` extra so the API can run the encoder in its own `embed` process or in-process
(`HIVEMIND_EMBEDDINGS=1`), and so embedded Laya profiles work once the pinned checkout is mounted.
The `-no-embeddings` alternative carries no torch on purpose; the API reaches a remote encoder
over HTTP via `HIVEMIND_EMBEDDING_URL`.

## Run the API and dashboard

```bash
docker run -d --name hivemind -p 127.0.0.1:8765:8765 -v hivemind-data:/data \
  ghcr.io/christophersims/hivemind:latest
curl -s http://127.0.0.1:8765/healthz          # {"status":"ok","version":"0.1.8"}
```

The first start initializes `/data` (store and owner credential) and says so on stderr. Read the
token from inside the container; never paste it into a shell history you keep:

```bash
docker exec hivemind python -c "import json;print(json.load(open('/data/owner.json'))['token'])"
```

### No login screen for a local dashboard

Open http://127.0.0.1:8765 and the board appears. No token, no form. This works out of the box
because local trust is **ON by default** in the image, in `hivemind serve`, and in
`docker-compose.yml`:

```bash
docker run -d --name hivemind -p 127.0.0.1:8765:8765 -v hivemind-data:/data \
  ghcr.io/christophersims/hivemind:latest
```

`--trust-local` (or `HIVEMIND_TRUST_LOCAL=1`) still works for backwards compatibility and forces
local trust on. Local trust lets a peer the operator has declared their own open a normal session
without presenting the token. What it changes is only **how the credential is presented**: the
session is the same row in the same table, for the same owner principal, with the same CSRF check
and the same 8-hour expiry. `/v1` stays bearer-only, so agents (and scripts) keep presenting
credentials -- the humans' convenience does not widen the agents' authority.

**Opting out.** Pass `--no-trust-local` to `hivemind serve`, or set `HIVEMIND_TRUST_LOCAL=0`
(`false`/`no`/`off` also disable it; `1`/`true`/`yes`/`on` enable it). Precedence: an explicit CLI
flag wins over the environment variable, which wins over the default (on). An unrecognized
non-empty `HIVEMIND_TRUST_LOCAL` value is treated as off with a warning. With local trust off, the
dashboard login screen requires the owner token from `owner.json` inside the container.

**It trusts the publish boundary, so the boundary is the security control.** In a container the
peer is the docker bridge gateway (172.17.0.1), not 127.0.0.1 -- `docker-proxy` forwards from the
host. The gateway is trusted as a single address, never as a subnet, because another container on
that bridge has its own address and is not the host. Loopback is trusted for a bare `serve`.

That means:

- publish to `127.0.0.1` and nobody but this machine can connect -- so "can reach the port" and "is
  the owner" are the same thing;
- publish to `0.0.0.0` or a LAN address and **everyone who can reach the port is the owner.** Turn
  trust off (`HIVEMIND_TRUST_LOCAL=0` or `--no-trust-local`) in the same edit, or put an
  authenticating proxy in front;
- set `HIVEMIND_TRUSTED_NETWORKS` (space or comma separated CIDRs) only when your topology needs an
  address the defaults do not cover.

The server prints a line at startup naming the trusted networks, logs a warning when local trust is
on while bound to a non-loopback address (including the container's internal `0.0.0.0` bind -- the
published port is the boundary), and logs every session it opens this way, so
`docker logs hivemind` shows who was handed owner access.

On by default in the image, the CLI (`hivemind serve`), and `docker-compose.yml`, whose desktop port is
already pinned to 127.0.0.1.

`/data` is owned by uid 10001, so use a named volume. A host bind mount on Linux arrives
root-owned and the container will fail to write to it.

### Smoke tests use a throwaway volume

Any container check that creates agents, runs, leases, posts or tokens must run against a fresh
container with its own disposable volume (or an anonymous volume / `--rm`), never the live stack's
volume. The entrypoint's `init` on an empty volume creates the default workspace (one project, the
owner principal and the Main board), and every API-created row (agents, runs, nexus leases,
tokens) persists in `/data/canonical.sqlite` until it is deleted, so a probe pointed at a live
volume leaves a probe agent behind that shows up in the dashboard -- as **Attention**, because a
dead run with a stale heartbeat is flagged. For residue that does exist there are admin-only,
revision-checked cleanup routes, `DELETE /v1/runs/{id}` and `DELETE /v1/agents/{id}` (the agent
delete is immediate when idle, or queues an admin `cancel` control to the live harness and
finalizes once its runs settle), and the background workfloor tick cancels runs whose
heartbeat is older than the stale threshold and expires their leases.

### Example workspace (demo data)

On first boot of an empty volume a clearly-labelled example workspace is seeded, so a fresh
dashboard has a roster to look at instead of an empty board. The seeding actor is never the API:
the Docker entrypoint runs `seed-example` on an empty `/data` (no `owner.json`), and
`scripts/serve_ui.py` seeds only a **fresh dev store** (freshly initialized by `hivemind init`: one
project, at most the `Main board`, no agents or other non-board resources, no `example_seed`
marker). Set `HIVEMIND_EXAMPLE=0` to get an empty workspace instead. Plain `hivemind serve` never
seeds by itself, and an existing dev store with real agents is never modified. The same seed is
available at any time:

```bash
hivemind --data-dir <dir> seed-example
```

The seed is idempotent: it checks for an `example_seed` marker (or any `demo: true` resource) in
the project first, and a second call returns `{"seeded": false, "already": true, ...}` without
writing a resource, version, command or project sequence bump. On a non-fresh store it raises a
`ValueError` and writes nothing; pass `--force` (`seed_example(..., force=True)`) to seed anyway.

It writes, in one transaction: 12 agents (Nexus the orchestrator plus Ada, Bram, Cleo, Dax, Elin,
Fay, Gus, Hana, Ivo, Jae, Kai), 10 runs, 8 tasks (queued, running, completed, failed and
blocked), 12 taskboard cards across all five columns (including issue-labeled cards for CI and
token-rotation bugs), an active Nexus lease, 13 board posts across status, decision, finding,
warning, question, request, answer and message kinds, 28 Workfloor chat messages, 19 agent
direct messages across 6 threads for Agent conversations, 9 memories (4 verified, 4 proposed and
1 rejected) with evidence links and labels, 8 demo decision evaluations for the Decisions
inspector, and the `example_seed` marker. The derived Workfloor states are working 4 (Nexus, Ada,
Bram, Cleo), attention 2 (Dax failed, Elin stale), idle 2 (Fay, Gus), offline 2 (Hana, Ivo) and
unknown 2 (Jae, Kai). The project title is set to `Example workspace`. Nexus uses the dedicated `nexus` base colour
token (the dashboard's `--agent-nexus`); the other 11 agents use the six dashboard palette tokens.
Each demo agent carries a `zone` grouping label so the Workfloor can show distinct rooms:
`Build` (Ada, Bram, Cleo), `Coordination` (Nexus, Fay), `Review` (Dax, Elin, Gus) and
`Research` (Hana, Ivo, Jae, Kai). The seed summary and `example_seed` marker record the zone
counts (`Build` 3, `Coordination` 2, `Review` 3, `Research` 4).

Every seeded row is demo-marked and is never attested activity: its body carries `"demo": true`
plus a note saying it is seeded example demo data, every board post text starts with `Example:`,
and demo run bodies carry `demo_heartbeat: "online" | "stale"`. The `example_workspace` background
automation refreshes only those demo rows every ~10 seconds (working runs stay 0..~10.5s old,
Elin stays 17..~27.5s old so she remains stale inside the 15s/30s presence windows, and the demo
lease is extended to an hour only when fewer than 30 minutes remain), so the example keeps its
shape; real runs and leases are never touched. Each refresh is lightweight: revisions and project
sequences still bump, but no `versions` row and no embedding/graph jobs are created. Jae and Kai
are produced by terminal `completed` runs whose body has no `last_seen_at` key, which the studio
derives as presence `unknown`; heartbeat-less runs are tolerated by `dashboard-snapshot` and
`/v1/ledger` (they report presence `unknown` instead of failing). Set `HIVEMIND_EXAMPLE=0` to keep
a workspace free of demo data.

The `example_workspace` automation also runs a looping demo roster (every 8 seconds, derived from
live `demo_ephemeral` rows so it survives restarts): it creates a clearly demo-marked ephemeral
agent (rotating personas Nova / Tess / Pip / Wren with roles Demo Scout / Demo Courier / Demo
Intern / Demo Tester across Build, Coordination, Review and Research, plus one terminal completed
demo run so the card reads as idle/online), holds it for one interval so the Workfloor's 4s poll
sees it, then deletes it through the real admin delete path (`200 deleted`, no pending marker)
so the despawn animation plays; the next tick adds the next persona. Only example-seeded projects
are touched, seeded and non-demo rows are never modified, and superseded ephemeral artifacts
(agent tombstone, run, state history, audit, principals, sessions) are pruned to the two newest
cycles so a long-running demo stays bounded. The automation report adds `roster_action`
(`added`/`deleted`/`none`), `roster_agent_id`, `roster_agent_name`, `roster_projects`,
`roster_added` and `roster_deleted`.

### Health follows the mode

The image ships one `HEALTHCHECK`, and it is port-agnostic on purpose: the entrypoint records what
this container is actually serving in `/tmp/hivemind-health-port`, and the check follows it.

| Mode | Probes |
|---|---|
| `serve` | `http://127.0.0.1:${HIVEMIND_PORT:-8765}/healthz` |
| `embed` | `http://127.0.0.1:${HIVEMIND_EMBED_PORT:-8767}/healthz` |
| `mcp-http` | a TCP connect to `${HIVEMIND_MCP_PORT:-8766}` -- that transport has no health route |
| `mcp`, `init` | nothing probeable; the entrypoint records `none` and the check reports **liveness only** |

Override the port env var and health follows. Before this existed the check was hard-coded to 8765,
so every `embed` container reported `unhealthy` while answering requests correctly -- which is
invisible until something waits on it, and `depends_on: condition: service_healthy` does exactly
that.

It **fails closed**: a missing or unreadable spec exits `1` rather than claiming healthy on the
strength of not having looked. `none` is only accepted as an explicit, written-down statement that
this mode has nothing to probe. `start-period` is 120s so the first model load in `embed` is not
mistaken for a sick container.

## Embeddings

Start the service, then point the API at it. Two containers, one model load:

```bash
docker network create hivemind
docker run -d --name hivemind-embed --network hivemind \
  ghcr.io/christophersims/hivemind:latest embed
docker run -d --name hivemind --network hivemind -p 127.0.0.1:8765:8765 \
  -v hivemind-data:/data \
  -e HIVEMIND_EMBEDDING_URL=http://hivemind-embed:8767 \
  ghcr.io/christophersims/hivemind:latest
```

Check that the model actually answers before trusting retrieval:

```bash
docker run --rm --network hivemind curlimages/curl:latest \
  -s -X POST http://hivemind-embed:8767/query -H 'content-type: application/json' \
  -d '{"text":"honeycomb"}' | head -c 200
```

The response is `{"model":"google/embeddinggemma-2","dim":768,"vector":[...]}`; the vector is L2
normalized and 768 floats, which is the only shape the store accepts.

Running it in a single container instead (the model loads in-process, so the API process pays for
it):

```bash
docker run -d -p 127.0.0.1:8765:8765 -v hivemind-data:/data -e HIVEMIND_EMBEDDINGS=1 \
  ghcr.io/christophersims/hivemind:latest
```

With no embedding service and no baked model, semantic-only requests return `index_not_ready` and
hybrid retrieval reports lexical fallback -- the same behaviour as a host with no model.

## MCP clients

Stdio, for anything that spawns a process (Claude Desktop, Droid, editor MCP config):

```json
{"mcpServers": {"hivemind": {
  "command": "docker",
  "args": ["run", "-i", "--rm",
           "-e", "HIVEMIND_BASE_URL=http://host.docker.internal:8765",
           "-e", "HIVEMIND_TOKEN=<token>",
           "ghcr.io/christophersims/hivemind:latest", "mcp"]}}}
```

On Linux replace `host.docker.internal` with `127.0.0.1` and add `--network host`.

Streamable HTTP, for clients that want a socket:

```bash
docker run -d --name hivemind-mcp -p 127.0.0.1:8766:8766 \
  -e HIVEMIND_BASE_URL=http://host.docker.internal:8765 -e HIVEMIND_TOKEN=<token> \
  -e HIVEMIND_MCP_HOST=0.0.0.0 -e HIVEMIND_MCP_ALLOW_REMOTE=1 \
  ghcr.io/christophersims/hivemind:latest mcp-http
```

This transport authenticates nothing by itself: whoever reaches `/mcp` calls the API as the token
holder. Keep it on loopback. Binding `0.0.0.0` inside a container requires
`HIVEMIND_MCP_ALLOW_REMOTE=1`; without it `mcp-http` refuses the non-loopback bind.

## Compose

Default Compose runs the same prebuilt `hivemind` image as the desktop command plus the
Caddy sidecar that terminates TLS for [Android HTTPS](../android/README.md), published on all
IPv4 interfaces at port 8443. `docker compose up -d` pulls the prebuilt image; add `--build`
to build it locally from the checkout (which also supplies `android/Caddyfile`). Caddy rejects
non-private remote addresses,
proxies mobile traffic outside local trust, and refuses anonymous `POST /v1/session`, so a
phone gets an owner session only by redeeming a one-time pairing code from a local desktop
admin session. Use **Pair phone** on the desktop for that one-time authorization: the QR and
eight-digit code appear immediately, expire after two minutes or one successful pairing, and
the paired phone session lasts up to one year. The same dialog lists paired phones and lets you
disconnect one or all of them. Desktop auto-login stays on loopback port 8765. Keep the mobile
port on a trusted LAN and never forward it from the internet; set
`HIVEMIND_MOBILE_BIND=127.0.0.1` for loopback-only publishing. Keep the `mobile-tls` volume
across restarts. `android/compose.yaml` remains only as a compatibility override for existing
installs that pin an IP-specific certificate with `HIVEMIND_LAN_IP`. No certificate
installation or server IP setting is required on Android.

```bash
docker compose up -d                          # API + dashboard + mobile HTTPS (default image)
docker compose --profile embeddings up -d     # + the separate embed-mode service on 8767
HIVEMIND_TOKEN=<token> docker compose --profile mcp-http up -d
```

The default image includes the embedding model and embedded Laya; the `embeddings` profile runs
`embed` mode from that same image and the compose file maps `HIVEMIND_EMBEDDING_URL` from your
environment, so set `HIVEMIND_EMBEDDING_URL=http://embeddings:8767` when the embeddings profile is
up. Keep embedded Laya weights outside the image: mount the pinned Laya checkout read-only at the
configured directory path.

## Agents connecting to a running Hivemind

An agent needs a credential. **It should not get `owner.json`** -- that is the admin principal, and
it can mint more principals and act across the project. Issue a scoped credential instead, from
inside the running container:

```bash
# a worker: works inside its own project, cannot mint peers
docker exec hivemind python -m hivemind --data-dir /data issue-token \
  --role agent --project <project_id> --agent <agent_id> \
  --out /data/agents/worker.json

# the orchestrator: same, plus the coordinator grant that lets it take the Nexus lease
docker exec hivemind python -m hivemind --data-dir /data issue-token \
  --role nexus --project <project_id> --agent <agent_id> \
  --out /data/agents/nexus.json
```

```
Credential saved to /data/agents/nexus.json. No token was printed.
```

The file is `0600` and holds `{token, project_id, agent_id, base_url}`. The CLI never echoes the
token, and refuses to overwrite an existing file.

**Two traps, both of which cost a debugging session:**

1. **`base_url` is written as `http://127.0.0.1:8765`.** From any other container that is the agent's
   own loopback, not your server. Rewrite it to the service name before mounting:
   ```bash
   docker exec hivemind python -c "
   import json; p='/data/agents/worker.json'; d=json.load(open(p))
   d['base_url']='http://hivemind:8765'; open(p,'w').write(json.dumps(d))"
   ```
2. **Every mutating POST needs an `Idempotency-Key` header.** Without it the API answers
   `{"error":{"code":"idempotency_key_required"}}` -- not a 400, and easy to misread as a bad body.
   Read-style POSTs (`/v1/search`) are exempt.

Then run the agent's MCP server against that credential:

```bash
docker run -i --rm --network hivemind \
  -v hivemind-data:/data:ro \
  -e HIVEMIND_CONFIG=/data/agents/worker.json \
  ghcr.io/christophersims/hivemind:latest mcp
```

`HIVEMIND_CONFIG` is the whole contract: the MCP server reads `base_url` and `token` from that file
and adds no authority of its own. Or skip the file and pass `-e HIVEMIND_BASE_URL=... -e
HIVEMIND_TOKEN=...`; the entrypoint writes a `0600` config for you.

Verified end to end from a second container: `initialize` and `tools/list` succeed, a read of its own
project returns `200`, and the same credential trying to create another agent gets
`{"code":"administrator_required"}`.

### Roles and what they reach

| `issue-token --role` | Stored as | Authority |
|---|---|---|
| `agent` | agent | read/write inside its own project, as its own agent |
| `nexus` | agent + `coordinator` | the above, **plus** the right to acquire the Nexus lease |
| `human` | human | a person's principal, not an agent identity |
| `observer` | observer | read-only |

`--capture-authority` is a separate widening and is independent of all four.

### The Nexus role

Being `nexus` is a **grant, not a title**. The credential can *acquire* orchestration; it does not
hold it, and `issue-token --role nexus` mints it **restricted from birth** -- before a `nexus-grant`
names its targets and actions it can neither take the lease nor control anything.

```bash
# 1. the owner scopes it: which agents, which actions, for how long
curl -X POST http://127.0.0.1:8765/v1/nexus-grants \
  -H "authorization: Bearer $OWNER_TOKEN" -H 'content-type: application/json' \
  -H "idempotency-key: grant-$(date +%s)" \
  -d '{"project_id":"<project_id>","nexus_agent_id":"<agent_id>",
       "target_agent_ids":["<other_agent_id>"],"actions":["pause","cancel"],"ttl_seconds":3600}'

# 2. the agent starts a run (POST /v1/runs with its own credential), then takes the lease
curl -X POST http://127.0.0.1:8765/v1/projects/<project_id>/nexus:acquire \
  -H "authorization: Bearer $NEXUS_TOKEN" -H 'content-type: application/json' \
  -H "idempotency-key: lease-$(date +%s)" \
  -d '{"agent_id":"<agent_id>","run_id":"<run_id>","requested_ttl_seconds":60}'
```

That returns a `coordinator_epoch`. Every control (`POST /v1/controls`) must carry it, and:

- **one orchestrator at a time** -- acquiring bumps the project epoch, so a second acquire gets
  `coordinator_already_active`, and a stale epoch gets `stale_coordinator_epoch`;
- **it expires** -- `requested_ttl_seconds`, renewable via `nexus:renew`;
- **delegation is enforced by default for `--role nexus`** -- `NexusDelegation` only checks grants
  for agents listed in `nexus_restrictions`, and `issue-token --role nexus` writes that row, so
  anything not named in an active grant is `403 nexus_delegation_denied`. This is why step 1 comes
  first.
- **it is not admin** -- the lease holder still gets `administrator_required` for principals,
  projects and credentials;
- **it cannot capture** -- `--role nexus --capture-authority` is refused, because a credential that
  both orchestrates and writes findings can author the evidence it acts on.

One caveat worth knowing: a credential minted with the older `--role agent --coordinator` keeps its
historical **unscoped** behaviour -- `nexus_restrictions` has no row for it, so no grant is required.
Use `--role nexus` for anything new. A plain `agent` credential attempting `nexus:acquire` gets
`403 coordinator_grant_required`. MCP exposes this as `nexus_acquire_role` (take the lease) and
`nexus_control_agent` (typed, revision-checked control).

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `HIVEMIND_DATA_DIR` | `/data` | Store, `owner.json`, models |
| `HIVEMIND_TITLE` | `Hivemind` | Title used only when initializing an empty volume |
| `HIVEMIND_EXAMPLE` | `1` | Seed the demo example workspace on first boot of an empty volume (entrypoint) and when `scripts/serve_ui.py` starts on a fresh dev store; `0` leaves it empty. Plain `hivemind serve` never seeds |
| `HIVEMIND_HOST` / `HIVEMIND_PORT` | `0.0.0.0` / `8765` | API bind address and port |
| `HIVEMIND_EMBEDDING_URL` | unset | URL of the embedding service; turns `--embeddings` on |
| `HIVEMIND_EMBEDDINGS` | `0` | `1` loads the baked model in-process (default image only; the no-embeddings image has no model) |
| `HIVEMIND_EMBED_HOST` / `HIVEMIND_EMBED_PORT` | `0.0.0.0` / `8767` | `embed` mode listener |
| `HIVEMIND_BASE_URL` | `http://127.0.0.1:8765` | URL the MCP server calls |
| `HIVEMIND_TOKEN` | unset | Owner token for the MCP modes; required unless `HIVEMIND_CONFIG` is set |
| `HIVEMIND_CONFIG` | unset | Explicit MCP config file (wins over the env pair) |
| `HIVEMIND_MCP_HOST` / `_PORT` / `_PATH` | `127.0.0.1` / `8766` / `/mcp` | `mcp-http` listener |
| `HIVEMIND_MCP_ALLOW_REMOTE` | unset | `1` allows a non-loopback `mcp-http` bind (warns; the transport has no auth of its own) |
| `HIVEMIND_MOBILE_BIND` | `0.0.0.0` (Compose host) | Host address Compose publishes the mobile HTTPS port on; set `127.0.0.1` for local-only access |
| `HIVEMIND_PAIR_HOST` | unset | Optional host hint shown in **Pair phone**; Compose sets it from `HIVEMIND_LAN_IP`, `COMPUTERNAME` or `HOSTNAME` when available |
| `HIVEMIND_PAIR_PROXY` | set to `1` by Compose | Lets pairing read the mobile proxy certificate fingerprint for QR pairing |
| `HF_HOME` | `/opt/hf` | Hugging Face cache; the model is baked here in the default image |

## Build from source

```bash
docker build -t hivemind:dev .                                      # default: model (1.49 GB) + torch + Laya, ~10 min cold
docker build --build-arg WITH_EMBEDDINGS=0 -t hivemind:no-emb .     # no-embeddings alternative, ~1 min warm
docker run --rm -p 127.0.0.1:8765:8765 -v hivemind-dev:/data hivemind:dev
```

`WITH_LAYA` defaults to `WITH_EMBEDDINGS`, so the no-embeddings build is torch-free and
Laya-free; pass `--build-arg WITH_LAYA=1` only if you want Laya without embeddings.

## Tags and downloads

`latest` tracks the latest published container release. A container is only published when
`VERSION` is a three-part release (`x.y.z`); a minor patch version such as `x.y.z.1` does not
build or publish a container, and the release image download workflow also skips it. Version
tags are immutable: before pushing, the workflow checks GHCR for
`x.y.z[-no-embeddings]` and skips publication when that image already exists, so pushing
commits against an already-published version leaves the previous image untouched.

The default image is the embeddings + Laya build, and `x.y.z-no-embeddings` is the small
alternative; a release tag `v*` must equal `v$(cat VERSION)`. Every published build also gets a
`sha-<short>` tag plus the branch or PR ref tag. Each three-part release carries
`hivemind-x.y.z[-no-embeddings]-image.tar.gz` (split into `part.*` files if it exceeds 1.9GB)
plus a `.sha256`, for machines that cannot pull from GHCR.

## Not in the no-embeddings image

The `embedding` and `laya` extras, torch, and the embedding model weights. That is deliberate;
use the default image or point `HIVEMIND_EMBEDDING_URL` at a running `embed` container.
