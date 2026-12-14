"""Run the app so that Ctrl+C always returns.

Two properties, both learned from a server that printed "Shutting down" and then sat there:

- On SIGINT, every open SSE stream is told to end *first* (``live_state.stop_streams``).
  Uvicorn drains open connections before it runs the lifespan shutdown, and a browser's
  ``EventSource`` never closes by itself, so the dashboard being open used to be enough to
  keep the process alive indefinitely.
- A graceful timeout is a backstop, not the mechanism: if a stream is not ours, or a client
  is mid-write, uvicorn still gives up after ``GRACEFUL_TIMEOUT`` seconds instead of waiting
  for a socket that may never close.
"""
import uvicorn

from . import live_state

GRACEFUL_TIMEOUT = 3


class Server(uvicorn.Server):
    """Uvicorn server that releases live streams before it starts draining connections."""

    def handle_exit(self, sig, frame):
        live_state.stop_streams()
        super().handle_exit(sig, frame)


def config(app, *, host="127.0.0.1", port=8765, log_level="info",
           graceful_timeout=GRACEFUL_TIMEOUT):
    return uvicorn.Config(app, host=host, port=port, log_level=log_level,
                          timeout_graceful_shutdown=graceful_timeout)


def serve(app, *, host="127.0.0.1", port=8765, log_level="info",
          graceful_timeout=GRACEFUL_TIMEOUT):
    Server(config(app, host=host, port=port, log_level=log_level,
                  graceful_timeout=graceful_timeout)).run()
