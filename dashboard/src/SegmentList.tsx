/**
 * One renderer for message segments, shared by the timeline, the thread pane,
 * and optimistic rows.
 *
 * Each attachment kind has exactly one element: images may paint, files are a
 * download row, media gets a player. The mapping lives here so a new segment
 * kind cannot be silently rendered as "a mention with an undefined id".
 */
import React from "react";
import {ChatImage} from "./ChatImage";
import {ChatFileLink} from "./ChatFileLink";
import {ChatMedia} from "./ChatMedia";
import {RichText} from "./RichText";

export type RenderableSegment = {
  kind: string;
  text?: string;
  agent_id?: string;
  image_id?: string;
  file_id?: string;
  media_id?: string;
  alt?: string;
};

export type SegmentListProps = {
  segments: readonly RenderableSegment[] | undefined;
  /** Names a mentioned agent; the default shows the raw id. */
  renderMention?: (agentId: string) => React.ReactNode;
  /** True while the containing row is optimistic and ids may not resolve yet. */
  pending?: boolean;
};

export function SegmentList({segments, renderMention, pending = false}: SegmentListProps) {
  if (!segments?.length) return null;
  return <>
    {segments.map((segment, index) => {
      switch (segment.kind) {
        case "text":
          return <React.Fragment key={index}><RichText text={segment.text ?? ""}/></React.Fragment>;
        case "image":
          return <ChatImage key={index} segment={segment} pending={pending}/>;
        case "file":
          return <ChatFileLink key={index} segment={segment} pending={pending}/>;
        case "media":
          return <ChatMedia key={index} segment={segment} pending={pending}/>;
        case "agent_mention":
          return <React.Fragment key={index}>
            {renderMention ? renderMention(segment.agent_id ?? "") : `@${segment.agent_id ?? ""} `}
          </React.Fragment>;
        default:
          // An unknown kind from a newer peer is shown as such, never guessed at.
          return <span key={index} className="muted">Unsupported content ({segment.kind})</span>;
      }
    })}
  </>;
}
