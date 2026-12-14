"""The embedding service returns vectors and nothing else, and refuses to return bad ones.

A fake encoder is injected so these tests never load 744M parameters or touch the network.
"""
import math
import struct

import pytest
from fastapi.testclient import TestClient

from hivemind.embedding_service import create_service
from hivemind.indexes import vector_blob


def unit(seed: float = 1.0) -> list[float]:
    vector = [seed] * 768
    norm = math.sqrt(sum(value * value for value in vector))
    return [value / norm for value in vector]


class FakeEncoder:
    """Mirrors the real encoder's contract: packed 768-float blobs, not float lists."""

    def __init__(self, blob: bytes | None = None):
        self.blob, self.calls = blob or vector_blob(unit()), []

    def documents(self, title, text):
        self.calls.append(("documents", title, text))
        return [("first chunk", self.blob)]

    def query(self, text):
        self.calls.append(("query", text))
        return self.blob


def client(encoder):
    return TestClient(create_service(encoder))


def test_healthz_reports_a_loaded_model_and_answers_before_it_is_loaded():
    lazy = TestClient(create_service())
    assert lazy.get("/healthz").json()["loaded"] is False
    assert client(FakeEncoder()).get("/healthz").json()["model"] == "google/embeddinggemma-2"


def test_documents_returns_a_768_vector_and_the_chunk_text():
    encoder = FakeEncoder()
    body = client(encoder).post("/documents", json={"title": "t", "text": "hello"}).json()
    assert body["dim"] == 768
    assert len(body["chunks"][0]["vector"]) == 768
    assert body["chunks"][0]["text"] == "first chunk"
    assert encoder.calls == [("documents", "t", "hello")]


def test_query_returns_a_768_vector():
    body = client(FakeEncoder()).post("/query", json={"text": "find me"}).json()
    assert len(body["vector"]) == 768
    assert abs(math.sqrt(sum(value * value for value in body["vector"])) - 1.0) < 1e-3


def test_empty_text_is_rejected_before_the_model_is_touched():
    encoder = FakeEncoder()
    response = client(encoder).post("/documents", json={"title": "t", "text": ""})
    assert response.status_code == 422
    assert encoder.calls == []


@pytest.mark.parametrize("blob", [struct.pack("<768f", *([0.0] * 768)),
                                  struct.pack("<768f", *([float("nan")] * 768)),
                                  struct.pack("<767f", *([1.0] * 767))])
def test_an_unusable_vector_is_a_500_not_a_stored_document(blob):
    response = client(FakeEncoder(blob)).post("/query", json={"text": "x"})
    assert response.status_code == 500
    assert "unusable vector" in response.json()["detail"]
