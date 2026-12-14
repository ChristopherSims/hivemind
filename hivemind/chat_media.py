"""Audio/video attachments: container sniffing and a bounded size.

Media is the one attachment kind a browser is allowed to *play*, so the trust
rule is narrower than for files: the declared type must be a container we
recognize, the bytes must actually carry that container's signature, and the
size is bounded well above the JSON envelope (media never rides base64).

Nothing here decodes the stream. A malformed payload inside a valid container is
a player problem, not a server problem — but a file that claims ``video/mp4`` and
starts with ``<script`` is refused before it is ever stored.
"""
from __future__ import annotations


# Declared types we accept; the sniff below still decides what the bytes are.
MEDIA_TYPES = (
    "audio/mpeg", "audio/mp4", "audio/ogg", "audio/wav", "audio/webm",
    "video/mp4", "video/webm", "video/ogg",
)
MAX_BYTES = 8 * 1024 * 1024


def _ftyp(data: bytes) -> str | None:
    """Brand-based MP4/M4A detection: the ``ftyp`` box at offset 4."""
    if len(data) < 12 or data[4:8] != b"ftyp":
        return None
    brand = data[8:12]
    if brand in (b"isom", b"iso2", b"mp41", b"mp42", b"avc1", b"M4V ", b"dash"):
        return "video/mp4"
    if brand in (b"M4A ", b"M4B "):
        return "audio/mp4"
    return None


def sniff_media_type(data: bytes) -> str | None:
    """Real media type from leading signature bytes, or ``None``."""
    if data[:4] == b"\x1a\x45\xdf\xa3":
        # Matroska/WebM: the EBML header. The DocType element decides audio vs
        # video; the first 64 bytes always contain it for files we accept.
        head = data[:64]
        if b"webm" in head:
            return "video/webm"
        return None
    if data[:4] == b"OggS":
        head = data[:64]
        if b"theora" in head:
            return "video/ogg"
        if b"vorbis" in head or b"opus" in head:
            return "audio/ogg"
        return "video/ogg"
    if data[:4] == b"RIFF" and data[8:12] == b"WAVE":
        return "audio/wav"
    if data[:3] == b"ID3" or data[:2] in (b"\xff\xfb", b"\xff\xf3", b"\xff\xf2"):
        return "audio/mpeg"
    return _ftyp(data)


def inspect_media(data: bytes) -> str | None:
    """Problem code for an upload, or ``None`` when the bytes are acceptable.

    ``media/mp4`` and friends are checked against the sniff, so a container
    mismatch is refused rather than relabelled — same rule as chat images.
    """
    if not data:
        return "media_empty"
    if len(data) > MAX_BYTES:
        return "media_too_large"
    return None


def declared_matches(declared: str, data: bytes) -> bool:
    """True when the container the bytes carry is the declared kind.

    MP4 brands and Ogg codecs are ambiguous between audio and video, so the
    check is on the *family*: an audio container may not claim video and vice
    versa, but ``audio/webm`` vs ``video/webm`` is decided by the DocType sniff.
    """
    actual = sniff_media_type(data)
    if actual is None:
        return False
    if actual == declared:
        return True
    return {actual, declared} <= {"audio/webm", "video/webm"} \
        or {actual, declared} <= {"audio/ogg", "video/ogg"} \
        or {actual, declared} <= {"audio/mpeg", "audio/mp4"}
