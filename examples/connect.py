"""Register an agent/scope, without printing or granting agent credentials."""
import argparse
import json
from pathlib import Path

from hivemind.harness.registry import canonical_harness_id, harness_ids
from hivemind.sdk import Client

CAPABILITIES = ["pause", "resume", "cancel", "steer", "assign_task"]


def build_parser():
    parser = argparse.ArgumentParser()
    parser.add_argument("--owner", required=True, help="Private local owner credential JSON")
    parser.add_argument("--name", required=True)
    selection = parser.add_mutually_exclusive_group(required=True)
    selection.add_argument("--harness", help="Canonical harness id (see docs/adapters.md)")
    selection.add_argument("--runtime", help="Deprecated alias for --harness (droid, oh-my-pi)")
    parser.add_argument("--scope-key", required=True)
    parser.add_argument("--allowed-path", action="append", required=True)
    return parser


def parse_args(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    selected = args.harness if args.harness is not None else args.runtime
    canonical = canonical_harness_id(selected)
    if canonical not in harness_ids():
        parser.error(f"unknown harness {selected!r}; choose one of: {', '.join(harness_ids())}")
    args.harness_id = canonical
    return args


def main(argv=None):
    args = parse_args(argv)
    owner = json.loads(Path(args.owner).read_text())
    client = Client(owner["base_url"], owner["token"])
    try:
        agent = client.request("POST", "agents", {
            "project_id": owner["project_id"], "display_name": args.name,
            "runtime": args.harness_id, "supported_actions": CAPABILITIES,
            "scope_permit_enforcement": True,
        })
        scope = client.request("POST", "scopes", {
            "project_id": owner["project_id"], "canonical_key": args.scope_key,
            "display_name": args.scope_key, "allowed_paths": args.allowed_path,
        })
        print(json.dumps({"agent_id": agent["id"], "project_id": owner["project_id"],
                          "scope_id": scope["id"], "harness": args.harness_id}, indent=2))
        print("Next steps:")
        print(f"1. Issue an agent credential: hivemind issue-token --role agent --project "
              f"{owner['project_id']} --agent {agent['id']} --capture-authority "
              "--out <absolute private credential path>")
        print(f"2. Review adapters/{args.harness_id}/config.example.json (see docs/adapters.md), "
              'set "harness", and export HIVEMIND_CONFIG and HIVEMIND_PYTHON.')
        print("3. Install the harness hook/extension so a session creates the run and claim.")
    finally:
        client.close()
    return 0


if __name__ == "__main__":
    main()
