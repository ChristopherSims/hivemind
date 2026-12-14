/**
 * Audio/video attachments.
 *
 * A media segment references a `chat_media` row that the server verified as a
 * real container, so a player can be shown inline with `controls` and
 * `preload="metadata"` — enough to seek (the route answers `Range`) without
 * pulling the whole clip into the page on load.
 *
 * Nothing is autoplayed: sound and motion are the reader's decision.
 */
import React from "react";
import {Music4, Video} from "lucide-react";
import "./chat-images.css";

export type ChatMediaProps = {
  segment: {kind: string; media_id?: string; alt?: string};
  /** Canonical `media_type` when the host knows it (studio rows do). */
  mediaType?: string | null;
  pending?: boolean;
  className?: string;
};

const MEDIA_ID = /^chat_media_[A-Za-z0-9-]{8,80}$/;

export function mediaUrl(mediaId: string): string {
  return `/v1/chat-media/${encodeURIComponent(mediaId)}`;
}

function isMedia(segment: {kind: string; media_id?: string}):
  segment is {kind: "media"; media_id: string; alt?: string} {
  return segment.kind === "media" && typeof segment.media_id === "string"
    && MEDIA_ID.test(segment.media_id);
}

/**
 * The served type of a clip, from a `HEAD` that returns headers only.
 *
 * A message segment carries an id and nothing else, so the element would
 * otherwise be guessed. The result is cached per id for the page's lifetime:
 * the bytes for an id never change kind.
 */
const mediaTypeCache = new Map<string, string | null>();
const mediaTypeRequests = new Map<string, Promise<string | null>>();

function useMediaType(mediaId: string | undefined, known: string | null | undefined) {
  const [resolved, setResolved] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!mediaId || known) return;
    const cached = mediaTypeCache.get(mediaId);
    if (cached !== undefined) { setResolved(cached); return; }
    let live = true;
    const pending = mediaTypeRequests.get(mediaId) ?? (async () => {
      try {
        const response = await fetch(mediaUrl(mediaId), {method: "HEAD", credentials: "same-origin"});
        const type = response.ok ? response.headers.get("content-type")?.split(";")[0] ?? null : null;
        mediaTypeCache.set(mediaId, type);
        return type;
      } catch {
        mediaTypeCache.set(mediaId, null);
        return null;
      } finally {
        mediaTypeRequests.delete(mediaId);
      }
    })();
    mediaTypeRequests.set(mediaId, pending);
    void pending.then(type => { if (live) setResolved(type); });
    return () => { live = false; };
  }, [mediaId, known]);
  return known || resolved || null;
}

export function ChatMedia({segment, mediaType, pending = false, className}: ChatMediaProps) {
  const label = segment.alt?.trim() || "Media clip";
  const id = isMedia(segment) ? segment.media_id : undefined;
  const resolved = useMediaType(id, mediaType);
  if (!isMedia(segment)) {
    return <span className="chat-media chat-media-invalid" role="note">
      Media reference unavailable</span>;
  }
  if (pending) {
    return <div className={`chat-media chat-media-pending ${className ?? ""}`} role="status">
      {label} — plays after the message is confirmed
    </div>;
  }
  const url = mediaUrl(segment.media_id);
  if (resolved?.startsWith("audio/")) {
    return <ChatAudio segment={segment} className={className}/>;
  }
  // The element choice follows the stored type when it is known, and defaults to
  // a video element (which plays audio too) when it is not.
  return <figure className={`chat-media ${className ?? ""}`} data-testid="chat-media"
    data-media-id={segment.media_id}>
    <div className="chat-media-video">
      <video controls preload="metadata" playsInline aria-label={label}>
        <source src={url}/>
        <a href={url}>Download {label}</a>
      </video>
    </div>
    <figcaption><Video className="ui-icon" aria-hidden="true"/>{label}</figcaption>
  </figure>;
}

export function ChatAudio({segment, className}: ChatMediaProps) {
  if (!isMedia(segment)) return null;
  const label = segment.alt?.trim() || "Audio clip";
  return <figure className={`chat-media chat-media-audio ${className ?? ""}`}
    data-testid="chat-media" data-media-id={segment.media_id}>
    <audio controls preload="metadata" aria-label={label} src={mediaUrl(segment.media_id)}>
      <a href={mediaUrl(segment.media_id)}>Download {label}</a>
    </audio>
    <figcaption><Music4 className="ui-icon" aria-hidden="true"/>{label}</figcaption>
  </figure>;
}
