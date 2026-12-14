#!/bin/sh
# Per-mode health.
#
# A single hard-coded port made the embeddings image permanently unhealthy: `serve` answers on 8765,
# `embed` answers on 8767, and the MCP HTTP transport answers on 8766 without a /healthz route at
# all. Docker reports that as `unhealthy` forever, which hangs any `depends_on: service_healthy`.
#
# So the entrypoint records what this container is actually running as `<kind>:<port>`, and this
# script follows it. No file at all means the container carries no health contract (stdio MCP,
# one-shot `init`) -- nothing to check, and nothing to report as sick.
set -eu

SPEC_FILE=/tmp/hivemind-health-port
[ -r "$SPEC_FILE" ] || exit 0

SPEC=$(cat "$SPEC_FILE")
KIND=${SPEC%%:*}
PORT=${SPEC##*:}
case "$PORT" in ''|*[!0-9]*) exit 0 ;; esac

if [ "$KIND" = "tcp" ]; then
    # The transport has no HTTP health route; listening is the strongest claim it can make.
    exec python -c "import socket; socket.create_connection(('127.0.0.1', $PORT), 3).close()"
fi

exec python -c "import sys, urllib.request; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:$PORT/healthz', timeout=3).status == 200 else 1)"
