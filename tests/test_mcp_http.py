"""MCP over a socket, for clients that cannot spawn a process.

No new authority: the tools call the API with the token in HIVEMIND_CONFIG, exactly as the stdio
server does. The transport authenticates nothing by itself, so the default bind is loopback.
"""
from hivemind import mcp_http


def test_http_transport_uses_the_environment(monkeypatch):
    captured = {}
    monkeypatch.setattr(mcp_http.server, "run", lambda **kwargs: captured.update(kwargs))
    monkeypatch.setenv("HIVEMIND_MCP_HOST", "0.0.0.0")
    monkeypatch.setenv("HIVEMIND_MCP_PORT", "9100")
    monkeypatch.setenv("HIVEMIND_MCP_PATH", "/mcp")

    assert mcp_http.main([]) == 0
    assert captured == {"transport": "streamable-http", "host": "0.0.0.0", "port": 9100,
                        "streamable_http_path": "/mcp"}


def test_defaults_stay_on_loopback(monkeypatch):
    captured = {}
    monkeypatch.setattr(mcp_http.server, "run", lambda **kwargs: captured.update(kwargs))
    for name in ("HIVEMIND_MCP_HOST", "HIVEMIND_MCP_PORT", "HIVEMIND_MCP_PATH"):
        monkeypatch.delenv(name, raising=False)

    assert mcp_http.main([]) == 0
    assert captured["host"] == "127.0.0.1"
    assert captured["port"] == 8766
    assert captured["streamable_http_path"] == "/mcp"
