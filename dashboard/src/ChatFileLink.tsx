/**
 * Rendering for a `file` segment: a download row, never a preview.
 *
 * The server classifies a `chat_file` as download-only, so the client does not
 * inline it, iframe it, or infer a renderable type from the name. Clicking the
 * link re-authorizes against the parent exactly like the image route does.
 */
import React from "react";
import {Download, FileText} from "lucide-react";
import {isFileAttachment} from "./chat-images";
import "./chat-images.css";

export type ChatFileLinkProps = {
  segment: {kind: string; file_id?: string; alt?: string};
  pending?: boolean;
  className?: string;
};

export function ChatFileLink({segment, pending = false, className}: ChatFileLinkProps) {
  if (!isFileAttachment(segment)) {
    return <span className="chat-file chat-file-invalid" role="note">Attachment reference unavailable</span>;
  }
  const label = segment.alt?.trim() || "attachment";
  return <div className={`chat-file ${className ?? ""}`} data-testid="chat-file" data-file-id={segment.file_id}>
    <FileText className="ui-icon" aria-hidden="true"/>
    {pending
      ? <span>{label}</span>
      : <a href={`/v1/chat-files/${encodeURIComponent(segment.file_id)}`} download rel="noreferrer noopener">
          {label}
        </a>}
    <Download className="ui-icon" aria-hidden="true"/>
  </div>;
}
