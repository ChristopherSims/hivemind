#!/bin/sh
# One image, four modes. `serve` is the default so `docker run <image>` does the obvious thing.
set -eu

DATA_DIR="${HIVEMIND_DATA_DIR:-/data}"

config_from_env() {
    # The MCP servers take a config FILE (they pool the client by its mtime), and asking a
    # container user to write JSON by hand is how tokens end up in shell history. Build it from
    # the environment, readable only by this user, once per start.
    if [ -n "${HIVEMIND_CONFIG:-}" ]; then
        return 0
    fi
    if [ -z "${HIVEMIND_TOKEN:-}" ]; then
        echo "hivemind: set HIVEMIND_TOKEN (owner token from owner.json) or HIVEMIND_CONFIG" >&2
        exit 64
    fi
    : "${HIVEMIND_BASE_URL:=http://127.0.0.1:8765}"
    umask 077
    printf '{"base_url":"%s","token":"%s"}\n' "$HIVEMIND_BASE_URL" "$HIVEMIND_TOKEN" \
        > /tmp/hivemind-mcp.json
    export HIVEMIND_CONFIG=/tmp/hivemind-mcp.json
}

health_spec() {
    # Record what this container is actually serving so the image healthcheck follows it instead of
    # guessing one port. See docker/healthcheck.sh for why a single port is wrong.
    printf '%s\n' "$1" > /tmp/hivemind-health-port
}

case "${1:-serve}" in
    serve)
        if [ ! -f "$DATA_DIR/owner.json" ]; then
            echo "hivemind: initializing $DATA_DIR" >&2
            python -m hivemind --data-dir "$DATA_DIR" init --title "${HIVEMIND_TITLE:-Hivemind}"
            # Seed the clearly-labelled example workspace on first boot of an empty /data;
            # HIVEMIND_EXAMPLE=0 leaves the workspace empty. A seed failure never blocks serving.
            if [ "${HIVEMIND_EXAMPLE:-1}" != "0" ]; then
                python -m hivemind --data-dir "$DATA_DIR" seed-example || \
                    echo "hivemind: example workspace seed failed; continuing" >&2
            fi
        fi
        # Embeddings are on only when there is something to embed with: a service URL, or the
        # model baked into this image and explicitly requested.
        EMBED_FLAG=""
        if [ -n "${HIVEMIND_EMBEDDING_URL:-}" ] || [ "${HIVEMIND_EMBEDDINGS:-0}" = "1" ]; then
            EMBED_FLAG="--embeddings"
        fi
        health_spec "http:${HIVEMIND_PORT:-8765}"
        set --
        if [ -n "${HIVEMIND_AGENT_INTEGRATIONS:-}" ]; then
            set -- --agent-integrations "$HIVEMIND_AGENT_INTEGRATIONS"
        fi
        # shellcheck disable=SC2086
        exec python -m hivemind --data-dir "$DATA_DIR" serve \
            --host "${HIVEMIND_HOST:-0.0.0.0}" \
            --port "${HIVEMIND_PORT:-8765}" \
            --enable-ui $EMBED_FLAG "$@"
        ;;
    embed)
        health_spec "http:${HIVEMIND_EMBED_PORT:-8767}"
        exec python -m hivemind embed-serve \
            --host "${HIVEMIND_EMBED_HOST:-0.0.0.0}" \
            --port "${HIVEMIND_EMBED_PORT:-8767}"
        ;;
    init)
        # One-shot: it exits when it is done, so there is nothing for a healthcheck to observe.
        health_spec "none"
        exec python -m hivemind --data-dir "$DATA_DIR" init --title "${HIVEMIND_TITLE:-Hivemind}"
        ;;
    mcp)
        config_from_env
        health_spec "none"
        exec python -m hivemind.mcp
        ;;
    mcp-http)
        config_from_env
        health_spec "tcp:${HIVEMIND_MCP_PORT:-8766}"
        exec python -m hivemind.mcp_http
        ;;
    *)
        exec "$@"
        ;;
esac
