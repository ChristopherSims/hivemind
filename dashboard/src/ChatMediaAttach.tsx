/**
 * Upload control for audio/video clips.
 *
 * Media is the only attachment that does not ride the JSON envelope: the clip is
 * the request body itself, with metadata in the query. That keeps base64's 4/3
 * inflation out of an 8 MiB budget. The declared type is a claim; the server
 * sniffs the container and refuses a mismatch or an oversize clip.
 */
import React, {useEffect, useId, useRef, useState} from "react";
import {Clapperboard, X} from "lucide-react";
import {ApiError, sendRaw} from "./api";
import type {AttachApi} from "./attach-types";
import {byteLabel} from "./chat-images";
import "./chat-images.css";

export const CHAT_MEDIA_TYPES = ["audio/mpeg", "audio/mp4", "audio/ogg", "audio/wav",
  "audio/webm", "video/mp4", "video/webm", "video/ogg"] as const;
export type ChatMediaType = typeof CHAT_MEDIA_TYPES[number];

export type ChatMediaRecord = {
  id: string;
  project_id: string;
  media_type: ChatMediaType;
  filename: string;
  size_bytes: number;
  alt_text?: string;
  attached_to?: {kind: string; id: string} | null;
  revision?: number;
};

export const CHAT_MEDIA_MAX_BYTES = 8 * 1024 * 1024;

/** Refuse an obviously wrong pick before spending an 8 MiB round trip. */
export function validateMediaFile(file: {name: string; type: string; size: number}):
  {ok: true; mediaType: ChatMediaType} | {ok: false; error: string} {
  const declared = file.type as string;
  if (!(CHAT_MEDIA_TYPES as readonly string[]).includes(declared)) {
    return {ok: false, error: "Unsupported media type. Use MP3, M4A, Ogg, WAV, or MP4/WebM."};
  }
  if (file.size <= 0) return {ok: false, error: "That file is empty."};
  if (file.size > CHAT_MEDIA_MAX_BYTES) {
    return {ok: false, error: `Clips are limited to ${byteLabel(CHAT_MEDIA_MAX_BYTES)}.`};
  }
  return {ok: true, mediaType: declared as ChatMediaType};
}

export type ChatMediaAttachProps = {
  project: string;
  disabled?: boolean;
  clips: ChatMediaRecord[];
  onUploaded: (clip: ChatMediaRecord) => void;
  onRemove: (mediaId: string) => void;
  onError?: (message: string) => void;
  label?: string;
  /** Lets a host open the picker or hand over a dropped file. */
  apiRef?: React.MutableRefObject<AttachApi | null>;
  /** Renders the control out of sight, keeping it in the accessibility tree. */
  hideTrigger?: boolean;
};

export function ChatMediaAttach({project, disabled = false, clips, onUploaded, onRemove,
  onError, label = "Attach clip", apiRef, hideTrigger = false}: ChatMediaAttachProps) {
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const fieldId = useId();

  async function upload(file: File) {
    const check = validateMediaFile(file);
    if (!check.ok) {
      setError(check.error);
      onError?.(check.error);
      return;
    }
    setError("");
    setUploading(true);
    try {
      // Raw body, metadata in the query: see `ChatMediaCreate`.
      const query = new URLSearchParams({
        project_id: project, media_type: check.mediaType,
        filename: file.name.slice(0, 255), alt_text: file.name.slice(0, 512)});
      const clip = await sendRaw<ChatMediaRecord>(`chat-media?${query}`,
        new Blob([await file.arrayBuffer()], {type: check.mediaType}), check.mediaType);
      onUploaded(clip);
    } catch (reason) {
      const detail = reason instanceof ApiError ? reason.message : String(reason);
      const message = `Upload failed: ${detail}`;
      setError(message);
      onError?.(message);
    } finally {
      setUploading(false);
      if (input.current) input.current.value = "";
    }
  }

  useEffect(() => {
    if (!apiRef) return;
    apiRef.current = {pick: () => input.current?.click(), upload};
    return () => { apiRef.current = null; };
  });

  return <div className="chat-media-attach" data-testid="chat-media-attach">
    <label htmlFor={fieldId} className={hideTrigger ? "visually-hidden" : undefined}
      aria-disabled={disabled || uploading}
      title={uploading ? "Uploading…" : "Attach an audio or video clip"}>
      <Clapperboard className="ui-icon" aria-hidden="true"/>
      <span>{uploading ? "Uploading…" : label}</span>
      <input ref={input} id={fieldId} type="file" accept={CHAT_MEDIA_TYPES.join(",")}
        disabled={disabled || uploading} aria-label={label}
        onChange={event => {
          const picked = event.target.files?.[0];
          if (picked) void upload(picked);
        }}/>
    </label>
    {clips.length > 0 && <ul className="chat-media-pending-list" aria-label="Attached clips">
      {clips.map(clip => <li key={clip.id} className="chat-media-pending" data-testid="chat-media-pending"
        data-media-id={clip.id}>
        <span>{clip.filename}</span>
        <small>{clip.media_type} · {byteLabel(clip.size_bytes)}</small>
        <button type="button" aria-label={`Remove attached clip ${clip.filename}`}
          onClick={() => onRemove(clip.id)}><X className="ui-icon" aria-hidden="true"/></button>
      </li>)}
    </ul>}
    {error && <p className="chat-image-error" role="alert">{error}</p>}
  </div>;
}
