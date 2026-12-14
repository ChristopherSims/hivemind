/**
 * Files and clips attached to a run, in the studio.
 *
 * A `chat_file` is never rendered: the server classifies it as download-only, so
 * the UI shows a row with its name, type, and size and links to the authorized
 * download route. A `chat_media` row *is* playable — the server verified the
 * container — so it gets a player. Either way, rendering is not a permission
 * check: the bytes route re-authorizes against the run on every request.
 */
import React from "react";
import {Download, FileText} from "lucide-react";
import {ChatMedia} from "./ChatMedia";
import {ageLabel, type StudioScreenshot} from "./agent-studio";

export type StudioFilesProps = {
  attachments: StudioScreenshot[];
  compact?: boolean;
};

export function StudioFiles({attachments, compact = false}: StudioFilesProps) {
  const files = attachments.filter(item => item.kind === "chat_file");
  const clips = attachments.filter(item => item.kind === "chat_media");
  if (files.length === 0 && clips.length === 0) return null;
  return <ul className={`studio-files${compact ? " compact" : ""}`}
    data-testid="studio-files" data-count={files.length + clips.length}>
    {clips.map(clip => <li key={clip.media_id} data-media-id={clip.media_id ?? ""}>
      <ChatMedia segment={{kind: "media", media_id: clip.media_id ?? "",
        alt: clip.alt_text ?? clip.filename ?? undefined}}
        mediaType={clip.media_type} className="studio-clip"/>
      <small>{clip.at ? ageLabel(clip.at) : "time unknown"}</small>
    </li>)}
    {files.map(file => <li key={file.file_id} data-file-id={file.file_id ?? ""}>
      <FileText className="ui-icon" aria-hidden="true"/>
      <div>
        <a href={`/v1/chat-files/${encodeURIComponent(file.file_id ?? "")}`}
          download={file.filename ?? true} rel="noreferrer noopener">
          {file.filename ?? "attachment"}
        </a>
        <small>
          {file.media_type ?? "unknown type"}
          {file.size_bytes != null ? ` · ${byteLabel(file.size_bytes)}` : ""}
          {file.at ? ` · ${ageLabel(file.at)}` : ""}
        </small>
      </div>
      <Download className="ui-icon" aria-hidden="true"/>
    </li>)}
    {!compact && <li className="studio-files-note">Images and clips are playable; other files
      are downloads. Same audience as the run · not verified evidence.</li>}
  </ul>;
}

function byteLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
