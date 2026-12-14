/**
 * Upload control for chat images, shared by the board composer and the thread
 * composer.
 *
 * It uploads immediately and hands the host an unattached image id. The host
 * holds those ids as pending chips and includes them as `image` segments when
 * the message is posted; the server binds each image to the parent in the same
 * transaction, so an upload never becomes readable before the message that
 * carries it.
 *
 * A rejection is shown textually next to the control. Nothing is resized,
 * re-encoded, or relabelled on the client: the server's sniff is the authority.
 */
import React, {useEffect, useId, useRef, useState} from "react";
import {ImagePlus, X} from "lucide-react";
import {api, ApiError} from "./api";
import type {AttachApi} from "./attach-types";
import {
  byteLabel, CHAT_IMAGE_TYPES, imageUrl, toBase64, validateImageFile, type ChatImage,
} from "./chat-images";
import "./chat-images.css";

export type ChatImageAttachProps = {
  project: string;
  disabled?: boolean;
  /** Attached and not yet sent. */
  images: ChatImage[];
  onUploaded: (image: ChatImage) => void;
  onRemove: (imageId: string) => void;
  onError?: (message: string) => void;
  label?: string;
  /** Lets a host open the picker or hand over a dropped file. */
  apiRef?: React.MutableRefObject<AttachApi | null>;
  /** Renders the control out of sight, keeping it in the accessibility tree. */
  hideTrigger?: boolean;
};

export function ChatImageAttach({project, disabled = false, images, onUploaded,
  onRemove, onError, label = "Attach image", apiRef, hideTrigger = false}: ChatImageAttachProps) {
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const fieldId = useId();

  function fail(message: string) {
    setError(message);
    onError?.(message);
  }

  async function upload(file: File) {
    const check = validateImageFile(file);
    if (!check.ok) {
      fail(check.error);
      return;
    }
    setError("");
    setUploading(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const image = await api<ChatImage>("chat-images", "POST", {
        project_id: project,
        media_type: file.type,
        data_base64: toBase64(bytes),
        alt_text: file.name.slice(0, 512),
      });
      onUploaded(image);
    } catch (reason) {
      const detail = reason instanceof ApiError ? reason.message : String(reason);
      fail(`Upload failed: ${detail}`);
    } finally {
      setUploading(false);
      if (input.current) input.current.value = "";
    }
  }

  // Republished every render: the closure has to see the current project and callbacks, and a
  // stale handle here would upload to the previous board.
  useEffect(() => {
    if (!apiRef) return;
    apiRef.current = {pick: () => input.current?.click(), upload};
    return () => { apiRef.current = null; };
  });

  return <div className="chat-image-attach" data-testid="chat-image-attach">
    <label htmlFor={fieldId} className={`chat-image-attach${hideTrigger ? " visually-hidden" : ""}`}
      aria-disabled={disabled || uploading}
      title={uploading ? "Uploading…" : "Attach an image (PNG, JPEG, WebP, or GIF)"}>
      <ImagePlus className="ui-icon" aria-hidden="true"/>
      <span>{uploading ? "Uploading…" : label}</span>
      <input ref={input} id={fieldId} type="file" accept={CHAT_IMAGE_TYPES.join(",")}
        disabled={disabled || uploading} aria-label={label}
        onChange={event => {
          const file = event.target.files?.[0];
          if (file) void upload(file);
        }}/>
    </label>

    {images.length > 0 && <ul className="chat-image-pending-list" aria-label="Attached images">
      {images.map(image => <li key={image.id} className="chat-image-pending" data-testid="chat-image-pending"
        data-image-id={image.id}>
        <img src={imageUrl(image.id)} alt="" width={28} height={28} loading="lazy"/>
        <span>{image.alt_text || `${image.media_type.replace("image/", "").toUpperCase()} image`}
          {" · "}{byteLabel(image.size_bytes)}</span>
        <button type="button" aria-label={`Remove attached image ${image.alt_text || image.id}`}
          onClick={() => onRemove(image.id)}><X className="ui-icon" aria-hidden="true"/></button>
      </li>)}
    </ul>}

    {error && <p className="chat-image-error" role="alert">{error}</p>}
  </div>;
}
