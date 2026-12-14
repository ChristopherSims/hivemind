"""The dashboard shell names the current chunk hashes, so it must never be reused."""
import re
from pathlib import Path

import pytest


def test_the_shell_is_never_cached_and_the_chunks_it_names_are(tmp_path):
    from fastapi.testclient import TestClient

    from hivemind.api import create_app
    from hivemind.cli import initialize

    dist = Path(__file__).resolve().parent.parent / "dashboard" / "dist"
    if not (dist / "index.html").exists():
        pytest.skip("no dashboard build in this checkout")

    initialize(tmp_path)
    client = TestClient(create_app(tmp_path, workers=False, enable_ui=True))

    shell = client.get("/")
    assert shell.status_code == 200
    # A cached shell is a page that asks for the previous build's files: the next view click
    # fails with "Failed to fetch dynamically imported module".
    assert shell.headers["cache-control"] == "no-store"

    # Whatever the shell names has to be fetchable, and since the name is the content hash it
    # can be cached forever.
    named = re.search(r'src="(/assets/[^"]+\.js)"', shell.text)
    assert named, "the shell references no hashed entry point"
    chunk = client.get(named.group(1))
    assert chunk.status_code == 200
    assert chunk.headers["cache-control"] == "public, max-age=31536000, immutable"


def test_a_missing_chunk_is_a_404_not_the_shell(tmp_path):
    """Serving index.html for a missing asset would answer a JS request with HTML, and the
    browser reports that as a syntax error rather than as the stale build it is."""
    from fastapi.testclient import TestClient

    from hivemind.api import create_app
    from hivemind.cli import initialize

    dist = Path(__file__).resolve().parent.parent / "dashboard" / "dist"
    if not (dist / "assets").exists():
        pytest.skip("no dashboard build in this checkout")

    initialize(tmp_path)
    client = TestClient(create_app(tmp_path, workers=False, enable_ui=True))
    missing = client.get("/assets/Administration-0000000000.js")
    assert missing.status_code == 404
    assert not missing.headers["content-type"].startswith("text/html")
