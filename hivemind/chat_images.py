"""Canonical chat images: magic-byte sniffing and bounded decoding.

A chat image is an ordinary canonical resource whose *bytes* live in a side
table. Two rules make it safe to show in a timeline:

* the declared ``media_type`` is only a claim. The bytes are sniffed, and a
  mismatch is refused rather than relabelled, so a ``.png`` header on JavaScript
  can never reach a renderer under an image type;
* decoding is bounded. A small file can declare a huge canvas, so size limits
  apply to the decoded dimensions as well as to the byte length.

Nothing here writes canonical state, and nothing here makes an image readable:
a caller still needs ``Store.visible`` on the image's parent.
"""
from __future__ import annotations

import io

# Declared types we accept at all; the sniff below decides what the bytes are.
MEDIA_TYPES = ("image/png", "image/jpeg", "image/webp", "image/gif")
MAX_DIMENSION = 8192
MAX_PIXELS = 36_000_000  # generous for a screenshot, bounded against decompression bombs

_SNIFF = (
    (b"\x89PNG\r\n\x1a\n", "image/png"),
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"GIF87a", "image/gif"),
    (b"GIF89a", "image/gif"),
)


def sniff_media_type(data: bytes) -> str | None:
    """The real media type of these bytes, from their leading signature only."""
    for prefix, media_type in _SNIFF:
        if data.startswith(prefix):
            return media_type
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def inspect_image(data: bytes):
    """``(media_type, width, height, error)`` for one upload.

    ``error`` is a stable Problem code, or ``None`` on success. Dimensions are
    read with a bounded decode: the header is enough for most formats, and the
    declared canvas is checked before any pixel data is materialized.
    """
    if not data:
        return None, None, None, "image_empty"
    media_type = sniff_media_type(data)
    if media_type is None:
        return None, None, None, "image_unsupported_type"
    try:
        from PIL import Image
    except ImportError:  # pragma: no cover - Pillow is a declared dependency
        return None, None, None, "image_verification_unavailable"
    previous = Image.MAX_IMAGE_PIXELS
    # Keep Pillow from warning on large-but-allowed images; the explicit bounds
    # below are the real gate.
    Image.MAX_IMAGE_PIXELS = None
    try:
        with Image.open(io.BytesIO(data)) as image:
            width, height = image.size
            if width <= 0 or height <= 0:
                return None, None, None, "image_invalid"
            if width > MAX_DIMENSION or height > MAX_DIMENSION or width * height > MAX_PIXELS:
                return None, None, None, "image_dimensions_too_large"
            if image.format not in ("PNG", "JPEG", "WEBP", "GIF"):
                return None, None, None, "image_unsupported_type"
            image.verify()
            return media_type, width, height, None
    except Exception:
        # Any decode failure is the same answer: these bytes are not an image we
        # will serve, and the raw reason would only leak parser internals.
        return None, None, None, "image_invalid"
    finally:
        Image.MAX_IMAGE_PIXELS = previous
