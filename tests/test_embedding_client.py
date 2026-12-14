"""The HTTP encoder is the same contract as the in-process one, and it fails closed."""
import math

import httpx
import pytest

from hivemind.embedding_client import EmbeddingUnavailable, HttpEncoder


def vector(seed: float = 1.0) -> list[float]:
    raw = [seed] * 768
    norm = math.sqrt(sum(value * value for value in raw))
    return [value / norm for value in raw]


def encoder(handler):
    return HttpEncoder("http://embeddings:8767", transport=httpx.MockTransport(handler))


def test_documents_round_trips_to_packed_vectors():
    seen = {}

    def handler(request):
        import json
        seen["path"], seen["body"] = request.url.path, json.loads(request.content)
        return httpx.Response(200, json={"chunks": [{"text": "a", "vector": vector()}]})

    pairs = encoder(handler).documents("title", "hello")
    assert seen["path"] == "/documents" and seen["body"] == {"title": "title", "text": "hello"}
    assert len(pairs) == 1 and pairs[0][0] == "a"
    assert len(pairs[0][1]) == 768 * 4  # packed floats, the shape the store takes


def test_query_round_trips_to_a_packed_vector():
    result = encoder(lambda request: httpx.Response(200, json={"vector": vector()})).query("q")
    assert len(result) == 768 * 4


def test_a_service_error_raises_instead_of_returning_a_zero_vector():
    def handler(request):
        return httpx.Response(503, text="model still loading")

    with pytest.raises(EmbeddingUnavailable, match="503"):
        encoder(handler).query("q")


def test_an_unreachable_service_raises():
    def handler(request):
        raise httpx.ConnectError("refused", request=request)

    with pytest.raises(EmbeddingUnavailable, match="unreachable"):
        encoder(handler).documents("t", "x")


def test_a_malformed_vector_is_rejected_by_the_same_contract_the_store_uses():
    def handler(request):
        return httpx.Response(200, json={"vector": [1.0] * 767})

    with pytest.raises(ValueError, match="Invalid embedding shape"):
        encoder(handler).query("q")


def test_the_url_must_be_http():
    with pytest.raises(ValueError):
        HttpEncoder("embeddings:8767")
