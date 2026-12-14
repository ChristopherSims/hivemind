"""Prove the built image, not the source tree: health, dashboard shell, an MCP handshake, and the
baked embedding model when that image is present.

Skipped unless HIVEMIND_CONTAINER_TEST=1, because `uv run pytest -q` in CI must stay offline and
Docker-free. The Container workflow runs the same checks directly.
"""
import json
import os
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest

IMAGE = os.environ.get("HIVEMIND_TEST_IMAGE", "hivemind:test")
EMBEDDING_IMAGE = os.environ.get("HIVEMIND_TEST_EMBEDDING_IMAGE", "hivemind:test-embeddings")
ENABLED = os.environ.get("HIVEMIND_CONTAINER_TEST") == "1" and shutil.which("docker") is not None

pytestmark = pytest.mark.skipif(not ENABLED, reason="set HIVEMIND_CONTAINER_TEST=1 with Docker")

ROOT = Path(__file__).resolve().parent.parent


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_for(url: str, seconds: int = 90) -> None:
    deadline = time.time() + seconds
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=3) as response:
                if response.status == 200:
                    return
        except (urllib.error.URLError, ConnectionError):
            time.sleep(1)
    raise AssertionError(f"{url} never answered")


def docker(*args, **kwargs):
    return subprocess.run(["docker", *args], check=True, capture_output=True, text=True, **kwargs)


def have_image(name: str) -> bool:
    result = subprocess.run(["docker", "image", "inspect", name], capture_output=True, text=True)
    return result.returncode == 0


@pytest.fixture(scope="module")
def image():
    if not have_image(IMAGE):
        subprocess.run(["docker", "build", "-t", IMAGE, str(ROOT)], check=True)
    return IMAGE


@pytest.fixture
def server(image):
    port = free_port()
    name = f"hivemind-test-{port}"
    docker("run", "-d", "--name", name, "-p", f"127.0.0.1:{port}:8765", image)
    try:
        wait_for(f"http://127.0.0.1:{port}/healthz")
        yield name, port
    finally:
        subprocess.run(["docker", "rm", "-f", name], capture_output=True)


def token_of(container: str) -> str:
    result = docker("exec", container, "python", "-c",
                    "import json;print(json.load(open('/data/owner.json'))['token'])")
    return result.stdout.strip()


def test_health_and_dashboard_and_token(server):
    name, port = server
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/healthz") as response:
        body = json.loads(response.read())
    assert body["status"] == "ok"
    assert body["version"].count(".") == 2

    with urllib.request.urlopen(f"http://127.0.0.1:{port}/") as response:
        assert response.headers["content-type"].startswith("text/html")
        assert 'id="root"' in response.read().decode()

    assert len(token_of(name)) >= 32


def test_mcp_stdio_answers_initialize(server, image):
    name, port = server
    base = "http://127.0.0.1:8765" if sys.platform == "linux" else f"http://host.docker.internal:{port}"
    handshake = "\n".join([
        json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                    "params": {"protocolVersion": "2025-06-18", "capabilities": {},
                               "clientInfo": {"name": "pytest", "version": "0"}}}),
        json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}),
    ]) + "\n"
    command = ["docker", "run", "-i", "--rm"] + (["--network", "host"] if sys.platform == "linux" else [])
    result = subprocess.run(command + ["-e", f"HIVEMIND_BASE_URL={base}",
                                       "-e", f"HIVEMIND_TOKEN={token_of(name)}", image, "mcp"],
                            input=handshake, capture_output=True, text=True, timeout=120)
    assert "serverInfo" in result.stdout, result.stderr[-2000:]


@pytest.mark.skipif(not ENABLED, reason="container tests are opt-in")
def test_the_baked_model_returns_a_normalised_vector():
    if not have_image(EMBEDDING_IMAGE):
        pytest.skip(f"{EMBEDDING_IMAGE} is not built")
    port = free_port()
    name = f"hivemind-embed-test-{port}"
    docker("run", "-d", "--name", name, "-p", f"127.0.0.1:{port}:8767", EMBEDDING_IMAGE, "embed")
    try:
        wait_for(f"http://127.0.0.1:{port}/healthz")
        request = urllib.request.Request(
            f"http://127.0.0.1:{port}/query",
            data=json.dumps({"text": "honeycomb"}).encode(),
            headers={"content-type": "application/json"})
        with urllib.request.urlopen(request, timeout=600) as response:
            body = json.loads(response.read())
    finally:
        subprocess.run(["docker", "rm", "-f", name], capture_output=True)

    assert body["model"] == "google/embeddinggemma-2"
    assert body["dim"] == 768 and len(body["vector"]) == 768
    norm = sum(value * value for value in body["vector"]) ** 0.5
    assert abs(norm - 1.0) < 1e-2


def health_status(container: str) -> str:
    result = subprocess.run(["docker", "inspect", container,
                             "--format", "{{.State.Health.Status}}"],
                            capture_output=True, text=True)
    return result.stdout.strip()


def await_health(container: str, seconds: int = 120) -> str:
    deadline = time.time() + seconds
    status = health_status(container)
    while time.time() < deadline and status in ("starting", ""):
        time.sleep(2)
        status = health_status(container)
    return status


@pytest.mark.skipif(not ENABLED, reason="container tests are opt-in")
@pytest.mark.parametrize("mode,port", [("serve", 8765), ("embed", 8767)])
def test_each_mode_reports_healthy(mode, port):
    """The image healthcheck must follow the mode, not assume one port.

    A hard-coded `http://127.0.0.1:8765/healthz` reported every `embed` container as unhealthy while
    it was answering on 8767 -- invisible unless something waits on health, which compose's
    `depends_on: service_healthy` does.
    """
    target = IMAGE if mode == "serve" else EMBEDDING_IMAGE
    if not have_image(target):
        pytest.skip(f"{target} is not built")
    probe = free_port()
    name = f"hivemind-health-{mode}-{probe}"
    docker("run", "-d", "--name", name, "-p", f"127.0.0.1:{probe}:{port}", target, mode)
    try:
        wait_for(f"http://127.0.0.1:{probe}/healthz")
        assert await_health(name) == "healthy"
    finally:
        subprocess.run(["docker", "rm", "-f", name], capture_output=True)
