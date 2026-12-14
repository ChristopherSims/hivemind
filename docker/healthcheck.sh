#!/bin/sh
# Per-mode health.
#
# A single hard-coded port made the embeddings image permanently unhealthy: `serve` answers on 8765,
# `embed` answers on 8767, and the MCP HTTP transport answers on 8766 without a /healthz route at
# all. Docker reports that as `unhealthy` forever, which hangs any `depends_on: service_healthy`.
#
# So the entrypoint records what this container is actually running as `<kind>:<port>`, and this
# script follows it.
#
# Fail closed. A missing or unreadable spec is not "nothing to check" -- the entrypoint always writes
# one before it execs, so an absent file means the image was started some other way and this check
# cannot truthfully say anything. `exit 0` there would report a service healthy on the strength of
# not having looked.
set -eu

SPEC_FILE=${HIVEMIND_HEALTH_SPEC:-/tmp/hivemind-health-port}

if [ ! -r "$SPEC_FILE" ]; then
    echo "health: no mode spec at $SPEC_FILE; refusing to call this healthy" >&2
    exit 1
fi

SPEC=$(cat "$SPEC_FILE")

case "$SPEC" in
    none)
        # stdio MCP and one-shot `init`. Liveness is the entire contract: a stdio server only stays
        # up while its client is attached, and there is no endpoint to probe from outside. Explicit,
        # rather than the accident it used to be.
        exit 0 ;;
esac

KIND=${SPEC%%:*}
PORT=${SPEC##*:}

case "$PORT" in
    ''|*[!0-9]*) echo "health: unreadable spec '$SPEC'" >&2; exit 1 ;;
esac

case "$KIND" in
    tcp)
        # The transport has no HTTP health route; listening is the strongest claim it can make.
        exec python -c "import socket; socket.create_connection(('127.0.0.1', $PORT), 3).close()" ;;
    http)
        exec python -c "import sys, urllib.request; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:$PORT/healthz', timeout=3).status == 200 else 1)" ;;
    *)
        echo "health: unknown kind in spec '$SPEC'" >&2; exit 1 ;;
esac
