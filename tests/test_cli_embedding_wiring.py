"""`serve --embeddings` must be able to use a remote encoder, so the API image needs no torch.

The local model stays the default; the URL is opt-in. `embed-serve` is the other half: the process
that actually holds the model.
"""
import sys

from hivemind import cli, serving
from hivemind.cli import initialize
from hivemind.embedding_client import HttpEncoder


class FakeGemma:
    instances = 0

    def __init__(self):
        FakeGemma.instances += 1


def run(monkeypatch, argv, env=None):
    captured = {}
    monkeypatch.setattr(serving, "serve", lambda app, **kwargs: captured.update(kwargs))
    monkeypatch.setattr(cli, "create_app",
                        lambda *args, **kwargs: captured.setdefault("encoder", args[1]) or object())
    monkeypatch.setattr(cli, "Gemma", FakeGemma)
    for key, value in (env or {}).items():
        monkeypatch.setenv(key, value)
    monkeypatch.setenv("HIVEMIND_CONFIG", "/dev/null")
    monkeypatch.setattr(sys, "argv", ["hivemind", *argv])
    cli.main()
    return captured


def test_embeddings_use_the_service_when_a_url_is_set(tmp_path, monkeypatch):
    initialize(tmp_path)
    captured = run(monkeypatch, ["--data-dir", str(tmp_path), "serve", "--embeddings"],
                   env={"HIVEMIND_EMBEDDING_URL": "http://embeddings:8767"})
    assert isinstance(captured["encoder"], HttpEncoder)
    assert captured["encoder"].base_url == "http://embeddings:8767"
    assert FakeGemma.instances == 0, "the local model must not be loaded when a service is configured"


def test_embeddings_fall_back_to_the_local_model(tmp_path, monkeypatch):
    initialize(tmp_path)
    monkeypatch.delenv("HIVEMIND_EMBEDDING_URL", raising=False)
    captured = run(monkeypatch, ["--data-dir", str(tmp_path), "serve", "--embeddings"])
    assert isinstance(captured["encoder"], FakeGemma)


def test_without_the_flag_there_is_no_encoder(tmp_path, monkeypatch):
    initialize(tmp_path)
    captured = run(monkeypatch, ["--data-dir", str(tmp_path), "serve"])
    assert captured["encoder"] is None


def test_embed_serve_binds_a_routable_address_by_default(monkeypatch):
    captured = {}
    monkeypatch.setattr(serving, "serve", lambda app, **kwargs: captured.update(kwargs))
    monkeypatch.setattr(sys, "argv", ["hivemind", "embed-serve"])
    cli.main()
    assert captured["host"] == "0.0.0.0"
    assert captured["port"] == 8767
