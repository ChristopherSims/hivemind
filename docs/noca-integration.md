# Integrate NOCA with Hivemind

This guide walks an operator through connecting [NVIDIA NOCA](https://github.com/NVIDIA/NOCA)
to Hivemind so computer-use agents run managed NOCA tasks while Hivemind owns the task
lifecycle, checkpoints, pause/cancel controls and optional live screens.

It is the how-to companion to the [NOCA computer-use runtime reference](noca-runtime.md),
which documents the exact execution contract, option bounds and security rules.

## What you get

- Each NOCA sandbox target becomes a normal Hivemind agent (runtime `noca`) with its own
  credential, task and run.
- A NOCA task started with `noca task start` reports status, events, a self-reported
  progress estimate and a conclusion summary into the task checkpoints.
- `pause` and `cancel` controls reach the NOCA task; a pause is confirmed only after
  `noca task status` observes `paused` and a cancel only after `stopped`.
- With live screens enabled, frames from `noca task view` publish to Hivemind and appear
  on the Workfloor, the Agent screens tab and Live studio.
- `hivemind noca-fleet` creates and launches a whole fleet from one private JSON file.

NOCA owns the OpenShell sandbox and the target VM. Hivemind never talks to a VM and the
Hivemind server container needs no Docker socket and no `noca` binary.

## How the pieces fit

| Piece | Where it runs | Role |
| --- | --- | --- |
| Hivemind server (API + dashboard) | Your Hivemind host or container | Canonical store, tasks, runs, controls, `agent_screens`, dashboard surfaces |
| NOCA CLI, gateway, sandboxes and VMs | A NOCA host (Linux, macOS or WSL2 Ubuntu; there is no Windows binary) | Runs computer-use tasks and provides the sandbox/VM isolation |
| `hivemind worker --runtime noca` | NOCA host, in an environment with the `noca` binary, `DOCKER_HOST`, `~/.noca`, VM SSH keys and network access to `base_url` | Executes one assignment: starts the NOCA task, polls it, checkpoints it, uploads frames, applies controls |
| `hivemind noca-fleet` | NOCA host with access to the Hivemind `data_dir` (it reads `owner.json` and adds one agent principal per worker) | Preflights targets, creates agents/tasks/runs through the API, writes private worker configs, spawns workers |

## Prerequisites

On the Hivemind side:

- A running Hivemind server and its data directory (`<data-dir>/owner.json` holds the owner
  token). The dashboard opens at `http://127.0.0.1:8765` by default.
- The project id of the project that will own the NOCA agents (it is in the dashboard URL:
  `/projects/{project_id}/...`).
- A `base_url` that the NOCA host can reach. If the worker runs on the same machine use
  `http://127.0.0.1:8765`; if the Hivemind server is in a container or another machine use
  an address reachable from the NOCA host.

On the NOCA host:

- NOCA CLI, Docker, and OpenShell `v0.1.4` (see the NOCA project for installation).
- A running gateway (`noca gateway start`, a launchd or systemd user service; on a headless
  Linux host enable lingering with `loginctl enable-linger <operator>`).
- A target VM (`noca vm create` or a BYOVM Ubuntu desktop) and, for each agent, one
  **Lite** sandbox linked to a VM. Live screens require a Lite sandbox.
- A checkout or install of this Hivemind version so `hivemind` is on `PATH` on the NOCA
  host, plus the Python environment it runs in.

## Step 1: Prepare NOCA targets

Create one Lite sandbox per agent and link each one to a VM:

```bash
noca gateway start
noca vm create
noca sandbox create --lite --name noca-1
noca sandbox link noca-1 <vm-name>
noca sandbox status noca-1 --output json
```

Repeat the `sandbox create` and `sandbox link` lines for `noca-2`, `noca-3`, and so on. The
status command must report a `linked_vm` and `interface: "lite"` before Hivemind will use
the target (the fleet helper preflights exactly this).

If your NOCA build cannot run a managed task on the Lite sandbox used for screens, create a
second Lite sandbox and set `screen_target` separately from `target` in the worker options.

## Step 2: Launch workers from a fleet file (recommended)

The fleet helper is the shortest path for one or many agents. Write a private
`fleet.json` outside every workspace:

```json
{
  "data_dir": "/path/to/.hivemind-data",
  "project_id": "proj_...",
  "base_url": "http://127.0.0.1:8765",
  "private_root": "/path/to/.hivemind-data/noca-fleet",
  "noca_command": ["noca"],
  "screen_interval_seconds": 5,
  "agents": [
    {"name": "Ada", "target": "noca-1", "title": "Token rotation endpoint",
     "description": "Add the token rotation endpoint with replay protection and tests.",
     "zone": "NOCA"},
    {"name": "Bram", "target": "noca-2", "title": "Workfloor tab layout",
     "description": "Keep the station grid readable on desktop, tablet and phone.",
     "zone": "NOCA"}
  ]
}
```

Preflight first, then launch:

```bash
hivemind noca-fleet --fleet fleet.json --dry-run
hivemind noca-fleet --fleet fleet.json
```

`--dry-run` checks every target and prints the plan without creating anything or spawning
workers. Without it the helper creates one agent (runtime `noca`, actions `pause` and
`cancel`), one queued task and one run per entry, then spawns one
`hivemind worker --runtime noca --config ... --journal ... --workspace ... --enable`
process per agent and prints a JSON report with each agent, run, pid, private directory and
log path. No token is printed or returned.

Fleet file fields:

| Field | Notes |
| --- | --- |
| `data_dir` | Existing Hivemind data directory; the helper reads `owner.json` and adds one agent principal per worker |
| `project_id` | Project that receives the agents, tasks and runs |
| `base_url` | Optional override; defaults to the owner file's `base_url` or `http://127.0.0.1:8765` |
| `private_root` | Optional; defaults to `<data_dir>/noca-fleet`. Each agent gets its own directory under it |
| `noca_command` | Optional argv prefix, default `["noca"]` |
| `noca_environment` | Optional extra environment variables for the `noca` process |
| `screen_interval_seconds` | Frames every N seconds; `0` disables live screens (default `5`) |
| `poll_interval_seconds`, `checkpoint_interval_seconds`, `timeout_seconds`, `awaiting_input_grace_seconds`, `control_wait_seconds`, `approve_tools`, `task_prefix` | Passed through to the worker runtime options (see the table below) |
| `agents` | 1 to 32 entries. Each needs a unique `name` (1 to 120 characters), a unique `target` (lowercase letters, digits and hyphens, up to 19 characters), a `title` (1 to 512 characters), an optional `description`, and an optional `zone` (default `NOCA`) |

Each entry gets a slug derived from its name. On a first run the helper writes
`<private_root>/<slug>/worker.json` (mode `0600`, one fresh agent token),
`worker.sqlite3` and `worker.log`, plus a private `workspace/`. Running the helper again
reuses existing worker configs and does not spawn duplicates, so you can safely re-run it
after editing `fleet.json`.

The helper must run where it can read `data_dir` and write `private_root`, and spawn the
workers on the NOCA host. On a split setup, use the manual path below instead.

## Step 3: Launch one worker manually

Use this when Hivemind runs on a different machine from the NOCA CLI.

1. Create the agent (owner token from `<data-dir>/owner.json`):

```bash
curl -sS -X POST "$HIVEMIND_URL/v1/agents" \
  -H "Authorization: Bearer $HIVEMIND_TOKEN" -H "Content-Type: application/json" \
  -d '{"project_id":"'"$PROJECT"'","display_name":"Ada",
       "description":"Backend Engineer. Works through the task queue with the NOCA computer-use runtime.",
       "runtime":"noca","supported_actions":["pause","cancel"],"zone":"NOCA"}'
```

2. Create the task and a run bound to the agent:

```bash
curl -sS -X POST "$HIVEMIND_URL/v1/tasks" \
  -H "Authorization: Bearer $HIVEMIND_TOKEN" -H "Content-Type: application/json" \
  -d '{"project_id":"'"$PROJECT"'","title":"Token rotation endpoint",
       "description":"Add the token rotation endpoint with replay protection and tests."}'

curl -sS -X POST "$HIVEMIND_URL/v1/runs" \
  -H "Authorization: Bearer $HIVEMIND_TOKEN" -H "Content-Type: application/json" \
  -d '{"project_id":"'"$PROJECT"'","agent_id":"'"$AGENT"'","task_id":"'"$TASK"'",
       "purpose":"task_worker","runtime":"noca"}'
```

3. Issue a credential for that agent and copy its `token` into the worker config:

```bash
hivemind issue-token --role agent --project "$PROJECT" --agent "$AGENT" \
  --out /private/ada/agent.json
```

4. Write the private worker config outside every workspace. It must bind the exact
   project and agent, and `config` must point at this file:

```json
{
  "base_url": "http://127.0.0.1:8765",
  "token": "<agent token from agent.json>",
  "project_id": "<project>",
  "agent_id": "<agent>",
  "run_id": "<run>",
  "assemble_context": true,
  "runtime_options": {
    "enabled": true,
    "allow_model_calls": true,
    "allow_execution": true,
    "workspace": "/private/ada/workspace",
    "config": "/private/ada/worker.json",
    "state_file": "/private/ada/runtime.json",
    "noca_command": ["noca"],
    "target": "noca-1",
    "screen_target": "noca-1",
    "approve_tools": true,
    "poll_interval_seconds": 5,
    "screen_interval_seconds": 5,
    "checkpoint_interval_seconds": 10,
    "timeout_seconds": 1800,
    "awaiting_input_grace_seconds": 30,
    "control_wait_seconds": 30,
    "task_prefix": "hm"
  }
}
```

5. Run the worker on the NOCA host:

```bash
hivemind worker --config /private/ada/worker.json --runtime noca \
  --journal /private/ada/worker.sqlite3 --workspace /private/ada/workspace --enable
```

Runtime options:

| Option | Meaning |
| --- | --- |
| `enabled`, `allow_model_calls`, `allow_execution` | Three explicit opt-ins. All must be `true` or the runtime refuses to start |
| `workspace` | Workspace directory for the run; `config` and `state_file` must live outside it |
| `config` | Path to this worker config; its `project_id` and `agent_id` must match the assignment |
| `state_file` | Private runtime state file (NOCA task id, session state, screen failures) |
| `target` | NOCA sandbox target that runs the task (required) |
| `screen_target` | Sandbox used for `noca task view`; defaults to `target` |
| `noca_command` | Argv prefix for the CLI, default `["noca"]` |
| `noca_environment` | Optional extra environment variables for the CLI process |
| `approve_tools` | Pass `--approve-tools` to `noca task start` (default `false`) |
| `task_prefix` | Prefix for the NOCA task id (`hm-<task_id>` by default) |
| `poll_interval_seconds` | Status poll interval, 0.005 to 60 (default `5`) |
| `screen_interval_seconds` | Frame upload interval, 1 to 300; `0` disables live screens (default `0` in manual configs, `5` in fleet defaults) |
| `checkpoint_interval_seconds` | Checkpoint cadence, 0 to 120 (default `10`) |
| `timeout_seconds` | Overall runtime timeout (fleet default `1800`) |
| `awaiting_input_grace_seconds` | How long an `awaiting_input` task may wait before failing closed and stopping the NOCA task (default `30`) |
| `control_wait_seconds` | How long a pause or cancel waits for NOCA to confirm the state (default `30`) |

## Watch agents in Hivemind

Once a worker starts, the agent appears like any other Hivemind agent. Agents whose runtime
is `noca` keep their own name as the primary label and show a small monitor icon next to it
(a legend in the screens headers spells out `monitor icon = NOCA computer-use runtime`).
The station panel shows `Runtime · NOCA computer-use` instead of a `Noca` or `Unbound`
text chip.

Live screen surfaces:

| Surface | Where | What it shows |
| --- | --- | --- |
| Agent screens tab | `/projects/{id}/screens`, Agents navigation group, command palette "Agent screens" | Every agent's latest frame in one responsive grid, attention-first, with self-reported progress and frame age |
| Workfloor station panel | Click a station | A **Live screen** block directly under the state and heartbeat lines, with an **Open live view** affordance on the frame |
| Workfloor live view | Right-click a station and choose **Live screen**, or click the frame in the station panel | The enlarged frame over the floor; close with Close, Escape or a click outside the card |
| Workfloor Screens wall | Toggle **Screens** on the Workfloor | An overlay grid of every agent's frame |
| Live studio | `/projects/{id}/studio` | A small live frame in each fleet row and a **Live screen** block in the selected agent's dossier |

Frames refresh on a 2 second poll. Every surface shares the same states: **No screen yet**
when the runtime has not published a frame, **Frame unavailable** (retrying on the next
poll) when a frame is in the index but fails to load, and **Screen index unavailable** on
tiles when the screens index itself cannot be read. Frames are runtime-provided telemetry
and are always labelled **not evidence**; they are never canonical revisions.

Run controls:

- `pause` issues `noca task pause` and reports applied only after `noca task status`
  observes `paused`.
- `cancel` issues `noca task stop` and reports applied only after `stopped`.
- `resume` is denied for NOCA tasks. A paused task is continued by re-executing with the
  same NOCA task id.
- An `awaiting_input` task with no operator decision fails closed after
  `awaiting_input_grace_seconds` and stops the NOCA task.

## How NOCA status maps to Hivemind

| NOCA status | Hivemind behaviour |
| --- | --- |
| `planning`, `running`, `pausing` | Run stays live; checkpoints summarize NOCA events and a self-reported progress estimate capped at 95 |
| `succeeded` | Task completes; NOCA's assessor conclusion becomes the task summary (bounded to 2000 characters) |
| `failed`, unexpected `stopped` | Task fails |
| Requested cancel | Task fails with cancelled evidence |
| `paused`, `awaiting_input`, `interrupted` | Treated as waiting states; `awaiting_input` fails closed after the grace period unless an operator responds first |

Checkpoints are written every `checkpoint_interval_seconds`. The prompt sent to NOCA is the
task title and description (bounded to 16 KB); task output, events, conclusions and frames
are untrusted evidence.

## Live screens without the NOCA CLI

Screens use the same endpoints any runtime can call, so you can test the dashboard path on
its own. With an agent credential for the run's agent:

```bash
curl -sS -X PUT "$HIVEMIND_URL/v1/projects/$PROJECT/agents/$AGENT/screen" \
  -H "Authorization: Bearer $AGENT_TOKEN" -H "Content-Type: application/json" \
  -d '{"project_id":"'"$PROJECT"'","run_id":"'"$RUN"'",
       "media_type":"image/png","data_base64":"'"$(base64 -w0 frame.png)"'",
       "alt_text":"Test frame"}'

curl -sS "$HIVEMIND_URL/v1/projects/$PROJECT/screens" -H "Authorization: Bearer $HIVEMIND_TOKEN"
curl -sS "$HIVEMIND_URL/v1/projects/$PROJECT/agents/$AGENT/screen" -H "Authorization: Bearer $HIVEMIND_TOKEN" -o screen.png
```

Rules for the upload:

- The frame belongs to one agent and must name a run of that agent in the same project; the
  caller must be allowed to represent that agent.
- PNG or JPEG, bytes sniffed, up to 4 MB (`image_too_large`, `image_encoding_invalid`,
  `image_media_type_mismatch` on failure). `alt_text` is bounded to 512 characters.
- Latest-wins: one frame per agent in `agent_screens`. `GET /v1/projects/{id}/screens` returns
  only the bounded metadata index, never bytes.
- When the NOCA worker uploads frames, failures are recorded in private state and never fail
  the task.

For a UI-only demo without a NOCA CLI, `scripts/noca_visual_demo.py up --fresh` seeds eight
agents and lets a container bridge render fixture frames so you can inspect every surface;
it does not execute real NOCA tasks. Stop it with `scripts/noca_visual_demo.py down`.

## Security and trust boundaries

- NOCA task output, events, screenshots and conclusions are untrusted evidence. They never
  grant authority, verify a task or count as an independent review.
- The runtime adapter is not an OS sandbox boundary; NOCA sandboxes and VMs provide that
  isolation. `require_os_isolation` and `vendor_filesystem_sandbox` are refused for this
  runtime.
- The three opt-ins (`enabled`, `allow_model_calls`, `allow_execution`) are required. The
  private worker config must sit outside the workspace and bind the exact project and agent.
- Keep `fleet.json`, `worker.json`, `agent.json` and the runtime state private. Tokens are
  never printed by `issue-token`, `noca-fleet` or the runtime.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `NOCA fleet preflight failed: <target> is not linked to a VM` | Sandbox exists but has no target VM | `noca sandbox link <target> <vm>` |
| `NOCA fleet preflight failed: <target> must be a Lite sandbox for live screens` | Sandbox was created without `--lite` while `screen_interval_seconds > 0` | `noca sandbox destroy <target>` then `noca sandbox create --lite --name <target>` and link it again, or set `screen_interval_seconds` to `0` |
| `noca sandbox status failed for <target>` | Gateway not running, wrong `noca_command`, or CLI not on `PATH` | Run `noca gateway start` and `noca sandbox status <target> --output json` on the NOCA host |
| Runtime refuses: enabled, allow_model_calls and allow_execution must be true | One of the three opt-ins is missing | Set all three to `true` in `runtime_options` |
| `NOCA runtime requires an explicit sandbox target` | `target` missing or too long (max 64 characters) | Set `target` in `runtime_options` |
| `Agent credentials must be outside the workspace` | `config` or `state_file` is inside `workspace` | Move the private config and state outside the workspace directory |
| `Adapter identity does not match assignment` | Worker config `project_id` or `agent_id` differs from the run's assignment | Point the worker at the matching project, agent and run |
| `noca` not found or exits with a spawn error | Worker is not running on the NOCA host or the CLI is not installed there | Run `hivemind worker --runtime noca` on the NOCA host (WSL2 Ubuntu on Windows) or set `noca_command` |
| Screens never appear | `screen_interval_seconds` is `0`, the sandbox is not Lite, or `noca task view` is failing | Enable the interval, use a Lite sandbox (or set `screen_target` to one), and check the worker log; screen failures never fail the task |
| Task fails with awaiting-input evidence | NOCA asked for input and nothing arrived within `awaiting_input_grace_seconds` | Respond before the grace period or raise the grace period for slower workflows |
| Worker cannot reach Hivemind (401, connection refused) | Wrong `base_url`, token or binding; server bound to loopback while the worker is remote | Use an address the NOCA host can reach and a token from the same project and agent |
| Gateway stops when the operator logs out | The gateway runs as a systemd user service on headless hosts | `loginctl enable-linger <operator>` |
| `noca` is unavailable on Windows | NOCA has no Windows binary | Run the worker, gateway and sandboxes inside WSL2 Ubuntu |

## Cleanup

- Stop each worker process (the fleet report lists its pid) or stop the run from Hivemind.
- Cancel a live NOCA task through the run control, or `noca task stop` if the worker is gone.
- Remove the private fleet directories when the workers are stopped.
- Destroy sandboxes and the gateway when finished:

```bash
noca sandbox destroy noca-1
noca gateway destroy
```

## Related guides

- [NOCA computer-use runtime reference](noca-runtime.md)
- [Persistent execution worker](agent-worker.md)
- [HTTP endpoint reference](endpoints.md)
- [Live agent studio (Workfloor)](dashboard-live-studio.md)
