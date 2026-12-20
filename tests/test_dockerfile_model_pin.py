"""The Dockerfile's baked model pin must match the one the application loads.

The `deps` stage fetches the weights before any application code is copied in -- that is what keeps
a `hivemind/` edit from invalidating 1.49GB of layers. The cost is a second copy of the model id and
revision, in a stage that cannot import the package. This test is the thing that stops the two from
drifting: an image pinned to a model the code does not use fails here, not in production.
"""
import re
from pathlib import Path

from hivemind.indexes import MODEL_ID, MODEL_REVISION

ROOT = Path(__file__).resolve().parent.parent


def dockerfile_args() -> dict:
    text = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    return dict(re.findall(r"^ARG (MODEL_[A-Z]+)=(\S+)$", text, re.MULTILINE))


def test_the_image_pins_the_model_the_code_loads():
    args = dockerfile_args()
    assert args["MODEL_ID"] == MODEL_ID
    assert args["MODEL_REVISION"] == MODEL_REVISION


def test_the_weights_are_fetched_before_application_code():
    """Order is the point: after `COPY hivemind/` the cache would depend on app code again."""
    text = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    snapshot = text.index("snapshot_download")
    app_copy = text.index("COPY hivemind/ ./hivemind/")
    assert snapshot < app_copy, "the model is fetched after the app copy; rebuilds will be slow"


def test_the_default_image_bakes_embeddings_and_laya():
    """The default build is the embeddings + Laya image; WITH_EMBEDDINGS=0 is the slim path."""
    text = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    assert "ARG WITH_EMBEDDINGS=1" in text
    assert "ARG WITH_LAYA=${WITH_EMBEDDINGS}" in text
    assert text.count("ARG WITH_EMBEDDINGS=1") == 2, "both deps and runtime stages default to embeddings"
