"""An HTTP façade over the local embedding model.

Why a service: the encoder is 744M parameters and loading it costs seconds and gigabytes of
resident memory, while the API process only needs vectors. Running it as its own process (in the
container it is the `embed` mode) lets the API stay slim and lets several clients share one loaded
model.

What it does not do: it holds no authority. It reads no token, touches no store, and returns
vectors only. Every vector is validated against the same `vector_blob` contract the store enforces,
so a malformed or unnormalised embedding fails here instead of surfacing later as a retrieval bug.
"""
import struct

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from .indexes import MODEL_ID, vector_blob

TEXT_LIMIT = 1_000_000


class DocumentRequest(BaseModel):
    title: str = ""
    text: str = Field(min_length=1, max_length=TEXT_LIMIT)


class QueryRequest(BaseModel):
    text: str = Field(min_length=1, max_length=TEXT_LIMIT)


def _floats(blob) -> list[float]:
    """Unpack a packed vector only if it is the right size, then apply the store's contract.

    The encoder hands back packed bytes, so a wrong-length blob is caught here rather than as a
    struct error deeper in the request.
    """
    if not isinstance(blob, (bytes, bytearray)) or len(blob) != 768 * 4:
        raise HTTPException(status_code=500, detail="encoder produced an unusable vector: wrong length")
    vector = list(struct.unpack("<768f", blob))
    try:
        vector_blob(vector)
    except ValueError as exc:
        raise HTTPException(status_code=500,
                            detail=f"encoder produced an unusable vector: {exc}") from exc
    return vector


def create_service(encoder=None) -> FastAPI:
    """`encoder` is injected in tests; the real model is loaded lazily on the first request so a
    container can answer /healthz before it has paid for 744M parameters."""
    app = FastAPI(title="Hivemind embeddings", docs_url=None, redoc_url=None, openapi_url=None)
    state = {"encoder": encoder, "loaded": encoder is not None}

    def model():
        if state["encoder"] is None:
            from .indexes import Gemma
            state["encoder"] = Gemma()
            state["loaded"] = True
        return state["encoder"]

    @app.get("/healthz")
    def healthz():
        return {"status": "ok", "model": MODEL_ID, "loaded": state["loaded"]}

    @app.post("/documents")
    def documents(request: DocumentRequest):
        chunks = model().documents(request.title, request.text)
        body = [{"text": text, "vector": _floats(blob)} for text, blob in chunks]
        return {"model": MODEL_ID, "dim": 768, "chunks": body}

    @app.post("/query")
    def query(request: QueryRequest):
        blob = model().query(request.text)
        return {"model": MODEL_ID, "dim": 768, "vector": _floats(blob)}

    return app
