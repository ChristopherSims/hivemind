# Container images

Two images from one Dockerfile:

| Image | What is inside | Rough size |
|---|---|---|
| `hivemind:<version>` | API, dashboard bundle, MCP (stdio + HTTP), `git` | 420 MB on disk |
| `hivemind:<version>-embeddings` | the same, plus `google/embeddinggemma-2` baked in and torch (CPU) | 4.6 GB on disk, 1.3 GB to pull |

The slim image carries no torch on purpose. The embedding model is 744M parameters (1.49 GB of
weights); it belongs in
its own process, and the API reaches it over HTTP. The embeddings image exists for hosts that want
retrieval without a separate service.

## Run the API and dashboard

```bash
docker run -d --name hivemind -p 127.0.0.1:8765:8765 -v hivemind-data:/data \
  ghcr.io/christophersims/hivemind:latest
curl -s http://127.0.0.1:8765/healthz          # {"status":"ok","version":"0.1.2"}
```

The first start initializes `/data` (store and owner credential) and says so on stderr. Read the
token from inside the container; never paste it into a shell history you keep:

```bash
docker exec hivemind python -c "import json;print(json.load(open('/data/owner.json'))['token'])"
```

`/data` is owned by uid 10001, so use a named volume. A host bind mount on Linux arrives
root-owned and the container will fail to write to it.

## Embeddings

Start the service, then point the API at it. Two containers, one model load:

```bash
docker network create hivemind
docker run -d --name hivemind-embed --network hivemind \
  ghcr.io/christophersims/hivemind:latest-embeddings embed
docker run -d --name hivemind --network hivemind -p 127.0.0.1:8765:8765 \
  -v hivemind-data:/data \
  -e HIVEMIND_EMBEDDING_URL=http://hivemind-embed:8767 \
  ghcr.io/christophersims/hivemind:latest
```

Check that the model actually answers before trusting retrieval:

```bash
docker run --rm --network hivemind curlimages/curl:latest \
  -s -X POST http://hivemind-embed:8767/query -H 'content-type: application/json' \
  -d '{"text":"honeycomb"}' | head -c 200
```

The response is `{"model":"google/embeddinggemma-2","dim":768,"vector":[...]}`; the vector is L2
normalized and 768 floats, which is the only shape the store accepts.

Running it in a single container instead (the model loads in-process, so the API process pays for
it):

```bash
docker run -d -p 127.0.0.1:8765:8765 -v hivemind-data:/data -e HIVEMIND_EMBEDDINGS=1 \
  ghcr.io/christophersims/hivemind:latest-embeddings
```

With no embedding service and no baked model, semantic-only requests return `index_not_ready` and
hybrid retrieval reports lexical fallback -- the same behaviour as a host with no model.

## MCP clients

Stdio, for anything that spawns a process (Claude Desktop, Droid, editor MCP config):

```json
{"mcpServers": {"hivemind": {
  "command": "docker",
  "args": ["run", "-i", "--rm",
           "-e", "HIVEMIND_BASE_URL=http://host.docker.internal:8765",
           "-e", "HIVEMIND_TOKEN=<token>",
           "ghcr.io/christophersims/hivemind:latest", "mcp"]}}}
```

On Linux replace `host.docker.internal` with `127.0.0.1` and add `--network host`.

Streamable HTTP, for clients that want a socket:

```bash
docker run -d --name hivemind-mcp -p 127.0.0.1:8766:8766 \
  -e HIVEMIND_BASE_URL=http://host.docker.internal:8765 -e HIVEMIND_TOKEN=<token> \
  -e HIVEMIND_MCP_HOST=0.0.0.0 ghcr.io/christophersims/hivemind:latest mcp-http
```

This transport authenticates nothing by itself: whoever reaches `/mcp` calls the API as the token
holder. Keep it on loopback.

## Compose

```bash
docker compose up -d                          # API + dashboard
docker compose --profile embeddings up -d     # + the embedding service (builds the model image)
HIVEMIND_TOKEN=<token> docker compose --profile mcp-http up -d
```

The compose file maps `HIVEMIND_EMBEDDING_URL` from your environment, so set
`HIVEMIND_EMBEDDING_URL=http://embeddings:8767` when the embeddings profile is up.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `HIVEMIND_DATA_DIR` | `/data` | Store, `owner.json`, models |
| `HIVEMIND_TITLE` | `Hivemind` | Title used only when initializing an empty volume |
| `HIVEMIND_HOST` / `HIVEMIND_PORT` | `0.0.0.0` / `8765` | API bind address and port |
| `HIVEMIND_EMBEDDING_URL` | unset | URL of the embedding service; turns `--embeddings` on |
| `HIVEMIND_EMBEDDINGS` | `0` | `1` loads the baked model in-process (embeddings image only) |
| `HIVEMIND_EMBED_HOST` / `HIVEMIND_EMBED_PORT` | `0.0.0.0` / `8767` | `embed` mode listener |
| `HIVEMIND_BASE_URL` | `http://127.0.0.1:8765` | URL the MCP server calls |
| `HIVEMIND_TOKEN` | unset | Owner token for the MCP modes; required unless `HIVEMIND_CONFIG` is set |
| `HIVEMIND_CONFIG` | unset | Explicit MCP config file (wins over the env pair) |
| `HIVEMIND_MCP_HOST` / `_PORT` / `_PATH` | `127.0.0.1` / `8766` / `/mcp` | `mcp-http` listener |
| `HF_HOME` | `/opt/hf` | Hugging Face cache; the model is baked here in the embeddings image |

## Build from source

```bash
docker build -t hivemind:dev .                                  # slim, ~1 min warm
docker build --build-arg WITH_EMBEDDINGS=1 -t hivemind:emb .    # + 1.49 GB of weights, ~10 min cold
docker run --rm -p 127.0.0.1:8765:8765 -v hivemind-dev:/data hivemind:dev
```

## Tags and downloads

`latest` tracks `main`; `x.y.z` matches `VERSION`; `x.y.z-embeddings` is the model image. Every
build also gets a `sha-<short>` tag. Each release carries `hivemind-x.y.z[-embeddings]-image.tar.gz`
(split into `part.*` files if it exceeds 1.9GB) plus a `.sha256`, for machines that cannot pull
from GHCR.

## Not in the slim image

The `embedding` extra and model weights. That is deliberate; use the `-embeddings` image or point
`HIVEMIND_EMBEDDING_URL` at a running `embed` container.
