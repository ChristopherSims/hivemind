/**
 * Chat images on the dashboard.
 *
 * An image is uploaded once (`POST /v1/chat-images`), then referenced by id from
 * a text segment's sibling `image` segment. Rendering never fetches bytes with a
 * raw `<img src>` of an untrusted string: the id is validated, and the browser
 * loads it same-origin with the session credential, so the server's per-parent
 * visibility is the only thing that decides whether pixels appear.
 *
 * Nothing here invents metadata: dimensions come from the server's sniffed
 * decode, and an unreadable image renders as an explicit placeholder.
 */
export const CHAT_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type ChatImageType = typeof CHAT_IMAGE_TYPES[number];

/** Server bound: bytes before base64 (see `CHAT_IMAGE_MAX_BYTES`). */
export const CHAT_IMAGE_MAX_BYTES = 512 * 1024;

export type ChatImage = {
  id: string;
  project_id: string;
  media_type: ChatImageType;
  width: number | null;
  height: number | null;
  size_bytes: number;
  sha256?: string;
  alt_text?: string;
  attached_to?: {kind: string; id: string} | null;
  revision?: number;
};

export type ImageRef = {kind: "image"; image_id: string; alt?: string};

export function isChatImageType(value: string): value is ChatImageType {
  return (CHAT_IMAGE_TYPES as readonly string[]).includes(value);
}

/** Canonical ids are short opaque tokens; anything else is never put in a URL. */
export function isImageRef(segment: {kind: string; image_id?: string}):
  segment is ImageRef {
  return segment.kind === "image" && typeof segment.image_id === "string"
    && /^chat_image_[A-Za-z0-9-]{8,80}$/.test(segment.image_id);
}

export function imageUrl(imageId: string): string {
  return `/v1/chat-images/${encodeURIComponent(imageId)}`;
}

export function altText(image: Pick<ChatImage, "alt_text" | "media_type"> | null | undefined): string {
  const text = image?.alt_text?.trim();
  if (text) return text;
  return image ? `Attached ${image.media_type.replace("image/", "").toUpperCase()} image` : "Attached image";
}

export function dimensionLabel(image: {width?: number | null; height?: number | null}
  | null | undefined): string {
  if (!image?.width || !image?.height) return "unknown size";
  return `${image.width}×${image.height}`;
}

/** Human byte size for the composer chip; bounded to two significant units. */
export function byteLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "unknown size";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Client-side admission. The server re-checks everything; this only stops an
 * obviously wrong file before it costs a round trip, and the reason is shown to
 * the user rather than silently dropped.
 */
export function validateImageFile(file: Pick<File, "type" | "size">):
  {ok: true} | {ok: false; error: string} {
  if (!isChatImageType(file.type)) {
    return {ok: false, error: `Unsupported image type. Use PNG, JPEG, WebP, or GIF.`};
  }
  if (file.size <= 0) return {ok: false, error: "That file is empty."};
  if (file.size > CHAT_IMAGE_MAX_BYTES) {
    return {ok: false, error: `Images are limited to ${byteLabel(CHAT_IMAGE_MAX_BYTES)}.`};
  }
  return {ok: true};
}

/** Base64 of arbitrary bytes, chunked so a large file never blows the stack. */
export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

// ---------------------------------------------------------------------------
// Non-image attachments (download-only)
// ---------------------------------------------------------------------------

/** Mirrors `CHAT_FILE_MEDIA`: a renderable type is never on this list. */
export const CHAT_FILE_TYPES = ["text/plain", "text/markdown", "text/csv",
  "application/json", "application/pdf", "application/zip"] as const;
export type ChatFileType = typeof CHAT_FILE_TYPES[number];

export type ChatFile = {
  id: string;
  project_id: string;
  media_type: ChatFileType;
  filename: string;
  size_bytes: number;
  sha256?: string;
  alt_text?: string;
  attached_to?: {kind: string; id: string} | null;
  revision?: number;
};

export function fileUrl(fileId: string): string {
  return `/v1/chat-files/${encodeURIComponent(fileId)}`;
}

/** A file segment references canonical bytes that are always downloaded. */
export function isFileAttachment(segment: {kind: string; file_id?: string; alt?: string}):
  segment is {kind: "file"; file_id: string; alt?: string} {
  return segment.kind === "file" && typeof segment.file_id === "string"
    && /^chat_file_[A-Za-z0-9-]{8,80}$/.test(segment.file_id);
}

/**
 * Client-side admission. An empty `type` (some OS dialogs) is resolved by
 * extension, because the server still re-checks the declared type against its
 * allow list and never renders the bytes either way.
 */
export function validateFileAttachment(file: {name: string; type: string; size: number}):
  {ok: true; mediaType: ChatFileType} | {ok: false; error: string} {
  // The server refuses these too; failing here names the real reason instead of
  // surfacing a generic 422.
  if (/[\\/:"\r\n]/.test(file.name) || !file.name.trim()) {
    return {ok: false, error: "The file name contains a character that is not allowed "
      + "(path separators, quotes, colons, or line breaks)."};
  }
  const declared = file.type as string;
  let mediaType = (CHAT_FILE_TYPES as readonly string[]).includes(declared)
    ? declared as ChatFileType : undefined;
  if (!mediaType) {
    const name = file.name.toLowerCase();
    mediaType = name.endsWith(".md") ? "text/markdown"
      : name.endsWith(".csv") ? "text/csv"
      : name.endsWith(".json") ? "application/json"
      : name.endsWith(".pdf") ? "application/pdf"
      : name.endsWith(".zip") ? "application/zip"
      : name.endsWith(".txt") || name.endsWith(".log") ? "text/plain"
      : undefined;
  }
  if (!mediaType) {
    return {ok: false, error: "Unsupported file type. Use text, Markdown, CSV, JSON, PDF, or ZIP."};
  }
  if (file.size <= 0) return {ok: false, error: "That file is empty."};
  if (file.size > CHAT_FILE_MAX_BYTES) {
    return {ok: false, error: `Files are limited to ${byteLabel(CHAT_FILE_MAX_BYTES)}.`};
  }
  return {ok: true, mediaType};
}

/** Server bound for attachments (see `CHAT_FILE_MAX_BYTES`). */
export const CHAT_FILE_MAX_BYTES = 512 * 1024;
