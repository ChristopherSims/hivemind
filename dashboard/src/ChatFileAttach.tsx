/**
 * Upload control for non-image attachments, shared by the board and thread
 * composers. It mirrors `ChatImageAttach` deliberately: upload first, hold the
 * id as a pending chip, and let the server bind it to the parent in the posting
 * transaction so nothing is readable before the message that carries it.
 *
 * Nothing here renders the file. The control only shows its name, type, and
 * size, and the segment is a `file` reference, never an `image` one.
 */
import React, {useEffect, useId, useRef, useState} from "react";
import {Paperclip, X} from "lucide-react";
import {api, ApiError} from "./api";
import type {AttachApi} from "./attach-types";
import {
  byteLabel, CHAT_FILE_TYPES, toBase64, validateFileAttachment, type ChatFile,
} from "./chat-images";
import "./chat-images.css";

export type ChatFileAttachProps = {
  project: string;
  disabled?: boolean;
  files: ChatFile[];
  onUploaded: (file: ChatFile) => void;
  onRemove: (fileId: string) => void;
  onError?: (message: string) => void;
  label?: string;
  /** Lets a host open the picker or hand over a dropped file. */
  apiRef?: React.MutableRefObject<AttachApi | null>;
  /** Renders the control out of sight, keeping it in the accessibility tree. */
  hideTrigger?: boolean;
};

export function ChatFileAttach({project, disabled = false, files, onUploaded, onRemove,
  onError, label = "Attach file", apiRef, hideTrigger = false}: ChatFileAttachProps) {
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const fieldId = useId();

  async function upload(file: File) {
    const check = validateFileAttachment(file);
    if (!check.ok) {
      setError(check.error);
      onError?.(check.error);
      return;
    }
    setError("");
    setUploading(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const record = await api<ChatFile>("chat-files", "POST", {
        project_id: project,
        media_type: check.mediaType,
        data_base64: toBase64(bytes),
        filename: file.name.slice(0, 255),
        alt_text: file.name.slice(0, 512),
      });
      onUploaded(record);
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

  return <div className="chat-file-attach" data-testid="chat-file-attach">
    <label htmlFor={fieldId} className={hideTrigger ? "visually-hidden" : undefined}
      aria-disabled={disabled || uploading}
      title={uploading ? "Uploading…" : "Attach a file (text, Markdown, CSV, JSON, PDF, ZIP)"}>
      <Paperclip className="ui-icon" aria-hidden="true"/>
      <span>{uploading ? "Uploading…" : label}</span>
      <input ref={input} id={fieldId} type="file" accept={CHAT_FILE_TYPES.join(",")}
        disabled={disabled || uploading} aria-label={label}
        onChange={event => {
          const file = event.target.files?.[0];
          if (file) void upload(file);
        }}/>
    </label>

    {files.length > 0 && <ul className="chat-file-pending-list" aria-label="Attached files">
      {files.map(file => <li key={file.id} className="chat-file-pending" data-testid="chat-file-pending"
        data-file-id={file.id}>
        <span>{file.filename}</span>
        <small>{file.media_type} · {byteLabel(file.size_bytes)}</small>
        <button type="button" aria-label={`Remove attached file ${file.filename}`}
          onClick={() => onRemove(file.id)}><X className="ui-icon" aria-hidden="true"/></button>
      </li>)}
    </ul>}

    {error && <p className="chat-image-error" role="alert">{error}</p>}
  </div>;
}
