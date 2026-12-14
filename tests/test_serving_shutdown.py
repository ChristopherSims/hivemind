"""Ctrl+C has to return even while a dashboard is watching.

The failure this covers: uvicorn prints "Shutting down", then waits for open connections.
A browser's EventSource never closes on its own and a live stream loops forever, so the
process stayed up until it was killed. Both halves are asserted here -- the stream ends when
told, and the server tells it before it starts draining.
"""
import asyncio
import signal

import pytest

from hivemind import live_state, serving


class ConnectedRequest:
    """A client that is still there: the shape of an open EventSource."""

    headers = {}
    query_params = {}

    async def is_disconnected(self):
        return False


def test_a_stopped_stream_ends_without_waiting_for_a_heartbeat():
    async def scenario():
        frames = live_state.feed(ConnectedRequest(), lambda: (None, "lease"),
                                 interval=3600, sleep=None)
        live_state.reset_streams()
        first = await asyncio.wait_for(frames.__anext__(), timeout=1)
        assert first  # a keepalive went out, so the loop is genuinely running
        live_state.stop_streams()
        # The heartbeat interval is an hour: only the shutdown signal can end this in time.
        with pytest.raises(StopAsyncIteration):
            await asyncio.wait_for(frames.__anext__(), timeout=1)
        live_state.reset_streams()

    asyncio.run(scenario())


def test_a_reset_stream_serves_again():
    """An event stopped by a previous server would end every new stream immediately."""
    async def scenario():
        live_state.stop_streams()
        live_state.reset_streams()
        frames = live_state.feed(ConnectedRequest(), lambda: (None, "lease"),
                                 interval=3600, sleep=None)
        assert await asyncio.wait_for(frames.__anext__(), timeout=1)
        await frames.aclose()
        live_state.reset_streams()

    asyncio.run(scenario())


def test_the_server_releases_streams_before_it_drains(monkeypatch):
    calls = []
    monkeypatch.setattr(live_state, "stop_streams", lambda: calls.append("stop_streams"))
    server = serving.Server(serving.config(object(), port=0))

    server.handle_exit(signal.SIGINT, None)

    assert calls == ["stop_streams"]
    assert server.should_exit is True


def test_the_graceful_wait_is_bounded():
    """The signal path is the mechanism; this is the backstop for anything not ours."""
    assert serving.GRACEFUL_TIMEOUT == 3
    assert serving.config(object(), port=0).timeout_graceful_shutdown == 3
