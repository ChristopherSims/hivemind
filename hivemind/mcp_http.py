"""Run the MCP server over streamable HTTP instead of stdio.

Same tools, same configuration (``HIVEMIND_CONFIG``), same absence of independent authority: every
tool call goes through the authenticated API with the token in that file. This transport adds NO
authentication of its own, so the default bind is loopback and publishing the port beyond
127.0.0.1 is an operator decision with consequences.
"""
import os

from .mcp import server


def _port(name: str, default: int) -> int:
    raw = os.environ.get(name)
    return int(raw) if raw else default


def main(argv=None) -> int:
    server.run(transport="streamable-http",
               host=os.environ.get("HIVEMIND_MCP_HOST", "127.0.0.1"),
               port=_port("HIVEMIND_MCP_PORT", 8766),
               streamable_http_path=os.environ.get("HIVEMIND_MCP_PATH", "/mcp"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
