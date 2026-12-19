"""Run the MCP server over streamable HTTP instead of stdio.

Same tools, same configuration (``HIVEMIND_CONFIG``), same absence of independent authority: every
tool call goes through the authenticated API with the token in that file. This transport adds NO
authentication of its own, so the default bind is loopback and a non-loopback bind requires the
explicit operator opt-in ``HIVEMIND_MCP_ALLOW_REMOTE=1``.
"""
import os
import sys

from .mcp import server

REMOTE_OPT_IN = "HIVEMIND_MCP_ALLOW_REMOTE"
_TRUTHY = ("1", "true", "yes", "on")


def _port(name: str, default: int) -> int:
    raw = os.environ.get(name)
    return int(raw) if raw else default


def validate_host(host: str) -> bool:
    """Loopback is the default; non-loopback needs an explicit opt-in and warns."""
    from .cli import is_loopback_bind
    if is_loopback_bind(host):
        return True
    if (os.environ.get(REMOTE_OPT_IN) or "").strip().lower() in _TRUTHY:
        print(f"hivemind: WARNING: mcp-http bound to non-loopback host '{host}' with "
              f"{REMOTE_OPT_IN}=1. This transport authenticates nothing itself; any client "
              "that reaches this port calls the API as the token holder.", file=sys.stderr)
        return True
    print(f"hivemind: refusing non-loopback mcp-http bind '{host}': this transport has no "
          f"authentication. Set {REMOTE_OPT_IN}=1 to opt in explicitly.", file=sys.stderr)
    return False


def main(argv=None) -> int:
    host = os.environ.get("HIVEMIND_MCP_HOST", "127.0.0.1")
    if not validate_host(host):
        return 2
    server.run(transport="streamable-http", host=host,
               port=_port("HIVEMIND_MCP_PORT", 8766),
               streamable_http_path=os.environ.get("HIVEMIND_MCP_PATH", "/mcp"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
