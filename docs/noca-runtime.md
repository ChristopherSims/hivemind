# NOCA computer-use runtime

`noca` is a managed runtime that executes a Hivemind task through the operator-installed
[NVIDIA NOCA](https://github.com/NVIDIA/NOCA) CLI. NOCA owns the OpenShell sandbox and the
target VM; Hivemind owns the task lifecycle, checkpoints, controls and optional live screens.
`hivemind/noca_runtime.py` never imports NOCA code and never talks to a VM directly: every
interaction is a bounded argv invocation of the configured `noca` command.

For a step-by-step setup walkthrough (host preparation, the fleet helper, a single worker
config, watching screens and troubleshooting), see
[Integrate NOCA with Hivemind](noca-integration.md).

## Deployment topology

The NOCA CLI is a host-side operator tool: it manages one OpenShell gateway that runs as a
launchd or systemd **user service** on the host and uses the host `DOCKER_HOST` Unix socket.
NOCA sandboxes are OpenShell-managed Docker **side containers** on the host Docker engine; target
machines are separate Multipass VMs or BYOVM Ubuntu desktops over SSH. None of these run inside
the Hivemind container, and the Hivemind container needs no Docker access and no `noca` binary.

Run `hivemind worker --runtime noca` and `hivemind noca-fleet` on the operator host (or any
environment with the `noca` binary, `DOCKER_HOST`, `~/.noca`, SSH keys for linked VMs and network
access to the Hivemind `base_url`). A dedicated worker sidecar is possible with the host Docker
socket and `~/.noca` mounted at the same absolute path, but NOCA documents that VM, OpenShell and
full sandbox workflows should run directly on a supported host.

Server deployment does not add sandbox services to `docker-compose.yml`: `noca sandbox create
--lite --name noca-N` creates and registers each OpenShell sandbox container (one per agent
target) and `noca sandbox link noca-N <vm>` binds it to a VM or BYOVM desktop. Cleanup is
`noca sandbox destroy <target>` and `noca gateway destroy`. Hivemind's Compose file is unchanged; the
NOCA CLI, gateway service, workers and `hivemind noca-fleet` live on the NOCA host. On a headless
server the operator account needs a systemd user manager (`loginctl enable-linger <operator>`)
because the gateway is a systemd user service.

## Requirements

- NOCA CLI (Linux or macOS; there is no Windows binary; on Windows use WSL2 Ubuntu), Docker,
  OpenShell `v0.1.4`.
- A gateway, a target VM and one linked **Lite** sandbox per agent:

```bash
noca gateway start
noca vm create
noca sandbox create --lite --name noca-1
noca sandbox link noca-1 <vm>
noca sandbox status noca-1 --output json
```

Live screens use `noca task view`, which only works on a linked Lite sandbox. If a managed task
cannot run on a Lite sandbox on your NOCA build, create a second Lite sandbox and set
`screen_target` to it; `target` and `screen_target` are separate options.

## Worker configuration

```json
{
  "base_url": "http://127.0.0.1:8765",
  "token": "<agent token>",
  "project_id": "<project>",
  "agent_id": "<agent>",
  "run_id": "<run>",
  "runtime_options": {
    "enabled": true,
    "allow_model_calls": true,
    "allow_execution": true,
    "workspace": "<agent workspace>",
    "config": "<this worker.json>",
    "state_file": "<private>/runtime.json",
    "noca_command": ["noca"],
    "target": "noca-1",
    "screen_target": "noca-1",
    "approve_tools": true,
    "poll_interval_seconds": 5,
    "screen_interval_seconds": 5,
    "checkpoint_interval_seconds": 10,
    "timeout_seconds": 1800
  }
}
```

Run the worker:

```bash
hivemind worker --config <private>/worker.json --runtime noca \
  --journal <private>/worker.sqlite3 --workspace <workspace> --enable
```

Three explicit opt-ins are required: `enabled`, `allow_model_calls`, `allow_execution`. The
private `config` must be outside the workspace and must bind the exact project and agent.

## Dashboard surfaces

Three live surfaces share one bounded latest-wins frame index:

- Workfloor: stations keep the 8-bit pixel agents. Clicking a station opens the station
  panel with a "Live screen" block directly under the state/heartbeat lines (before Runtime
  binding and Settings), with an "Open live view" affordance on the frame; the station
  right-click menu has a "Live screen" item that opens the same live view overlay.
  Clicking off the card, pressing Escape or Close dismisses it. Both overlays trap focus,
  inert the floor behind them and return focus to the invoking control on close.
- Frame states: every surface shares one frame renderer with explicit states. No frame in
  the index reads "No screen yet"; a frame that fails to load reads "Frame unavailable"
  (retrying on the next poll) and does not claim a frame age; a screen-index failure shows
  a retryable banner and tiles read "Screen index unavailable". Tile meta labels progress
  as self-reported, and the shared grid, wall header and legend keep the provenance note.
- Runtime marker: an agent on the NOCA runtime keeps its own name as the primary label and
  shows a small computer icon next to the name (Workfloor stations and panel, Live studio
  rows and dossier, Agent screens tiles) instead of a "Noca" text chip, with a one-line
  legend in the screens tab and wall headers. The live studio projection now carries each
  agent's `runtime` and safe `runtime_binding` summary.
- Workfloor "Screens" wall: overlay grid, one tile per agent (8 fit at 1280x900), 2 s poll.
- Live studio: a small live frame in each fleet row and a "Live screen" block at the top of
  the selected agent's dossier.
- Main-shell "Agent screens" tab at `/projects/{id}/screens` (navigation group Agents, command
  palette entry "Agent screens"): every project agent's latest screen in one responsive grid.

A missing frame renders "No screen yet"; frames are runtime/agent-provided telemetry, never evidence.

## Execution contract

- `noca task start <target> --task-id hm-<task_id> --query <prompt>` starts a managed task.
  `--approve-tools` is opt-in (`approve_tools`). Resume omits `--query` and `--approve-tools`.
- Status comes from `noca task status` (`planning|running|pausing`, terminal
  `succeeded|failed|stopped`, other `paused|awaiting_input|interrupted`). `awaiting_input`
  without an operator decision fails closed after `awaiting_input_grace_seconds` and stops
  the NOCA task.
- Checkpoints every `checkpoint_interval_seconds` summarize NOCA task events and a monotonic
  progress estimate capped at 95 while running; `succeeded` maps to `completed`, `failed` and
  unexpected `stopped` to `failed`, a requested cancel to `failed` with cancelled evidence,
  and `awaiting_input` timeout with a confirmed stop to `failed`. NOCA's assessor conclusion
  becomes the task summary (redacted, bounded to 2000 characters).
- `pause` and `cancel` issue `noca task pause` / `noca task stop` and report applied only after
  `noca task status` observes `paused` / `stopped`. `resume` is denied: a paused task is
  continued by re-executing with the same NOCA task id.
- Live screens: when `screen_interval_seconds > 0`, the runtime starts a Lite session with
  `noca task session start <screen_target> --force` and polls `noca task view <screen_target>`,
  uploading the PNG to `PUT /v1/projects/{project_id}/agents/{agent_id}/screen`. Screen failures
  are recorded in private state and never fail the task.

## Fleet helper

```bash
hivemind noca-fleet --fleet fleet.json --dry-run
hivemind noca-fleet --fleet fleet.json
```

`fleet.json` (private, outside every workspace):

```json
{
  "data_dir": "/path/to/.hivemind-data",
  "project_id": "proj_...",
  "base_url": "http://127.0.0.1:8765",
  "private_root": "/path/to/.hivemind-data/noca-fleet",
  "noca_command": ["noca"],
  "screen_interval_seconds": 5,
  "agents": [
    {"name": "NOCA 1", "target": "noca-1", "title": "Task one", "description": "..."}
  ]
}
```

The helper preflights every target with `noca sandbox status --output json` (requires a linked
VM and, when screens are enabled, `interface: "lite"`), creates one agent, queued task and run
per entry, writes `<private_root>/<slug>/worker.json` (mode 0600, one fresh agent token), and
spawns one `hivemind worker --runtime noca` process per agent. Re-running reuses existing
configs and does not spawn duplicates. No token is printed or returned.

## Security and honesty

- NOCA task output, events, screenshots and conclusions are untrusted evidence. They never
  grant authority, verify a task or count as independent review.
- Screen frames are agent/runtime-provided telemetry in `agent_screens`, one latest frame per
  agent (max 4 MB, PNG/JPEG, bytes sniffed). They are not canonical revisions.
- The runtime adapter is not an OS sandbox boundary; NOCA sandboxes and VMs provide that
  isolation. `require_os_isolation` and `vendor_filesystem_sandbox` are refused.
