/**
 * Shared rendering for a `chat_image` reference.
 *
 * Two states matter: while a message is still an optimistic row the image may
 * not be attached yet, and a canonical row may reference an image the viewer
 * can no longer read. Both render honestly rather than as a broken `<img>`.
 */
import React from "react";
import {ImageOff} from "lucide-react";
import {altText, dimensionLabel, imageUrl, isImageRef} from "./chat-images";
import "./chat-images.css";

export type ChatImageProps = {
  segment: {kind: string; image_id?: string; alt?: string};
  /** Server metadata when known (alt text and dimensions); optional. */
  image?: {media_type?: string; width?: number | null; height?: number | null; alt_text?: string} | null;
  /** True while the parent message is only optimistic, so the id may not resolve. */
  pending?: boolean;
  className?: string;
};

export function ChatImage({segment, image, pending = false, className}: ChatImageProps) {
  const [failed, setFailed] = React.useState(false);
  if (!isImageRef(segment)) {
    return <span className="chat-image chat-image-invalid" role="img" aria-label="Invalid image reference">
      <ImageOff className="ui-icon" aria-hidden="true"/> Image reference unavailable</span>;
  }
  // Authored alt text travels on the segment; metadata is a fallback only.
  const authored = segment.alt?.trim();
  const label = authored || altText(image as never);
  if (failed) {
    return <span className={`chat-image chat-image-failed ${className ?? ""}`} data-testid="chat-image-failed"
      role="img" aria-label={`${label} (cannot be loaded)`}>
      <ImageOff className="ui-icon" aria-hidden="true"/>
      <span>{pending ? "Image will appear after the message is confirmed" : `${label} unavailable`}</span>
    </span>;
  }
  return <figure className={`chat-image ${className ?? ""}`} data-testid="chat-image"
    data-image-id={segment.image_id}>
    <a href={imageUrl(segment.image_id)} target="_blank" rel="noreferrer noopener"
      aria-label={`Open ${label} in a new tab`}>
      <img src={imageUrl(segment.image_id)} alt={label} loading="lazy" decoding="async"
        width={image?.width ?? undefined} height={image?.height ?? undefined}
        onError={() => setFailed(true)}/>
    </a>
    {/* Dimensions are only claimed when measured metadata was passed in. */}
    <figcaption>{image ? `${label} · ${dimensionLabel(image)}` : label}</figcaption>
  </figure>;
}
