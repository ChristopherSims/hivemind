# syntax=docker/dockerfile:1.7
#
# One Dockerfile, two images:
#   docker build -t hivemind:dev .                                   # default: API + dashboard + MCP,
#                                                                    # google/embeddinggemma-2 baked
#                                                                    # in, embedded Laya (laya extra)
#   docker build --build-arg WITH_EMBEDDINGS=0 -t hivemind:dev-slim . # no-embeddings alternative:
#                                                                     # no torch, model or Laya
# Defaults: WITH_EMBEDDINGS=1 bakes google/embeddinggemma-2 and installs CPU torch. WITH_LAYA
# defaults to ${WITH_EMBEDDINGS}, so the default image carries `--extra laya` (CPU torch) and
# `--build-arg WITH_EMBEDDINGS=0` gives a torch-free image unless WITH_LAYA=1 is passed
# explicitly. WITH_DECISIONS=1 adds the optional TAMEV CPU decision extras (`--extra decisions`).
#
# The embedding model is 744M parameters (1.49 GB of weights). It belongs in its own process
# (`embed` mode), which the API reaches over HTTP via HIVEMIND_EMBEDDING_URL, or in-process with
# HIVEMIND_EMBEDDINGS=1; the no-embeddings image carries no torch on purpose.
ARG PYTHON_VERSION=3.12
ARG NODE_VERSION=22

# --- dashboard bundle -------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS dashboard
WORKDIR /build/dashboard
COPY dashboard/package.json dashboard/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY dashboard/ ./
RUN npm run build

# --- python dependencies ----------------------------------------------------
# A named stage instead of `COPY --from=ghcr.io/astral-sh/uv:${UV_VERSION}`: this builder does not
# expand variables inside --from, and a literal tag in one place is easier to audit anyway.
FROM ghcr.io/astral-sh/uv:0.12.16 AS uv

FROM python:${PYTHON_VERSION}-slim-bookworm AS deps
ARG WITH_EMBEDDINGS=1
ARG WITH_DECISIONS=0
ARG WITH_LAYA=${WITH_EMBEDDINGS}
ENV UV_PROJECT_ENVIRONMENT=/opt/venv \
    UV_LINK_MODE=copy \
    UV_COMPILE_BYTECODE=1 \
    UV_PYTHON_DOWNLOADS=never
# build-essential is only needed if sqlite-vec or ladybug fall back to an sdist for this platform.
RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential \
 && rm -rf /var/lib/apt/lists/*
COPY --from=uv /uv /usr/local/bin/uv
WORKDIR /app
COPY pyproject.toml uv.lock VERSION ./
RUN uv venv /opt/venv
# Torch first, from the CPU index: pulling it as a side effect of the `embedding` extra downloads
# the CUDA build (multi-gigabyte) on linux, and this image never has a GPU.
RUN if [ "$WITH_EMBEDDINGS" = "1" ] || [ "$WITH_LAYA" = "1" ]; then \
        uv pip install --python /opt/venv/bin/python --torch-backend=cpu \
            "torch==2.14.1" "torchvision==0.29.1"; \
    fi
# The lock's linux resolution of torch carries the CUDA stack as hard requirements (nvidia-*,
# triton: several gigabytes that cannot run on a CPU host), and `-r` installs every listed line --
# including replacing the CPU torch installed above. So export without hashes, strip those lines,
# and let the pinned sentence-transformers/transformers requirements be satisfied by what is
# already installed.
#
# The pattern must NOT anchor `==` after `nvidia-`: those lines read `nvidia-cublas==13.1.1.3 ;
# sys_platform == 'linux'`, so `^(...|nvidia-)==` matches nothing. The guard below is what proves
# the filter worked -- a count of zero against the same broken pattern proves the opposite.
RUN set -eu; extras="--extra mcp"; \
    if [ "$WITH_DECISIONS" = "1" ]; then extras="$extras --extra decisions"; fi; \
    if [ "$WITH_EMBEDDINGS" = "1" ]; then extras="$extras --extra embedding"; fi; \
    if [ "$WITH_LAYA" = "1" ]; then extras="$extras --extra laya"; fi; \
    # shellcheck disable=SC2086
    uv export --locked --no-dev --no-emit-project --no-hashes $extras -o /tmp/requirements.txt; \
    grep -vE '^(torch|torchvision|torchaudio|nvidia-|triton)' /tmp/requirements.txt \
        > /tmp/requirements-no-cuda.txt; \
    if grep -qE '^(torch|torchvision|torchaudio|nvidia-|triton)' /tmp/requirements-no-cuda.txt; then \
        echo "CUDA stack survived the filter; refusing to build a CPU image" >&2; exit 1; \
    fi; \
    uv pip install --python /opt/venv/bin/python -r /tmp/requirements-no-cuda.txt

# --- runtime ----------------------------------------------------------------
FROM python:${PYTHON_VERSION}-slim-bookworm AS runtime
ARG WITH_EMBEDDINGS=1
# Local trust is ON by default in the image (and in `hivemind serve` itself): a trusted local
# peer -- in a container the docker bridge gateway, i.e. the host publishing the port -- may open
# an admin dashboard session without pasting the owner token. Set HIVEMIND_TRUST_LOCAL=0 (or pass
# --no-trust-local when overriding CMD) to require the token. Do not publish the port beyond
# loopback while local trust is on.
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONPATH=/app \
    PATH=/opt/venv/bin:$PATH \
    HIVEMIND_DATA_DIR=/data \
    HIVEMIND_DASHBOARD_DIST=/app/dashboard/dist \
    HIVEMIND_TRUST_LOCAL=1
# git is not optional: the repository and worker surfaces shell out to it.
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 10001 --user-group --home-dir /data --create-home hivemind
WORKDIR /app
COPY --from=deps /opt/venv /opt/venv
COPY VERSION pyproject.toml ./
# The weights are fetched here, ABOVE `COPY hivemind/` and below everything that changes rarely, so
# an application-code edit does not invalidate 1.49GB. They are fetched with huggingface_hub rather
# than `python -m hivemind download-model` because the package is not in the image yet at this layer;
# the id and revision are repeated as ARGs for that reason, and tests/test_dockerfile_model_pin.py
# fails if they drift from hivemind/indexes.py.
#
# `chown` runs inside this same RUN on purpose: doing it afterwards rewrites all 1.49GB into a second
# layer, and on this daemon that turned a 10-minute build into one that wedged during export.
ARG MODEL_ID=google/embeddinggemma-2
ARG MODEL_REVISION=914f7f89142e33e77833254d9c9b90c3cef7303b
ENV HF_HOME=/opt/hf
RUN mkdir -p /opt/hf \
 && if [ "$WITH_EMBEDDINGS" = "1" ]; then \
        python -c "from huggingface_hub import snapshot_download as s; s('$MODEL_ID', revision='$MODEL_REVISION', ignore_patterns=['onnx/*', '*.onnx', '*.tflite', '*.gguf'])" \
        && python -c "import torch, sys; sys.exit(0 if torch.version.cuda is None else 1)"; \
    fi \
 && chown -R 10001:999 /opt/hf
COPY adapters/ ./adapters/
COPY hivemind/ ./hivemind/
COPY --from=dashboard /build/dashboard/dist ./dashboard/dist
RUN mkdir -p /data \
 && chown -R hivemind:hivemind /data /app
COPY --chmod=0755 docker/entrypoint.sh /usr/local/bin/hivemind-entrypoint
COPY --chmod=0755 docker/healthcheck.sh /usr/local/bin/hivemind-healthcheck
USER hivemind
EXPOSE 8765
EXPOSE 8766
EXPOSE 8767
# The port is per mode -- serve 8765, embed 8767, mcp-http 8766 -- so the check reads what the
# entrypoint recorded instead of assuming one. A hard-coded 8765 reported every `embed` container as
# unhealthy while it was answering requests correctly.
#
# start-period is 120s because `embed` loads a 1.49GB model on the first request: with 20s it would
# be marked unhealthy during a load that is going exactly as designed.
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
    CMD ["/usr/local/bin/hivemind-healthcheck"]
ENTRYPOINT ["/usr/local/bin/hivemind-entrypoint"]
CMD ["serve"]
