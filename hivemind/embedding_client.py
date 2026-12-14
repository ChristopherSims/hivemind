"""The encoder contract over HTTP, so the API process needs no torch.

Same two methods as `hivemind.indexes.Gemma`, same output type (768 floats packed by
`vector_blob`). There is deliberately no fallback: if the embedding service is unreachable the call
raises, because storing a document with a zero or partial vector would look like a successful write
and quietly poison retrieval.
"""
import httpx

from .indexes import vector_blob

DEFAULT_TIMEOUT = 120.0


class EmbeddingUnavailable(RuntimeError):
    """The service did not return a usable embedding. Never swallowed."""


class HttpEncoder:
    def __init__(self, base_url: str, *, timeout: float = DEFAULT_TIMEOUT, transport=None):
        if not isinstance(base_url, str) or not base_url.startswith(("http://", "https://")):
            raise ValueError("Embedding service URL must be an http(s) URL")
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self._client = httpx.Client(timeout=timeout, transport=transport)

    def documents(self, title, text):
        body = self._post("/documents", {"title": title or "", "text": text})
        chunks = body.get("chunks")
        if not isinstance(chunks, list) or not chunks:
            raise EmbeddingUnavailable("Embedding service returned no chunks")
        return [(chunk["text"], vector_blob(chunk["vector"])) for chunk in chunks]

    def query(self, text):
        body = self._post("/query", {"text": text})
        return vector_blob(body["vector"])

    def close(self):
        self._client.close()

    def _post(self, path, payload):
        try:
            response = self._client.post(self.base_url + path, json=payload)
        except httpx.HTTPError as exc:
            raise EmbeddingUnavailable(f"{self.base_url}{path} unreachable: {exc}") from exc
        if response.status_code != 200:
            detail = response.text[:200]
            raise EmbeddingUnavailable(f"{self.base_url}{path} returned {response.status_code}: {detail}")
        try:
            return response.json()
        except ValueError as exc:
            raise EmbeddingUnavailable(f"{self.base_url}{path} returned non-JSON") from exc
