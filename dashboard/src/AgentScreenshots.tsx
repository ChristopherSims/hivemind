/**
 * Agent-provided screenshots in the live studio.
 *
 * An agent may upload a `chat_image` already attached to one of its runs, so the
 * run's audience decides who sees the pixels and the studio never needs a new
 * permission. These are pictures the agent chose to publish: they are not
 * evidence that the reported work happened, and a frame that fails to load is
 * shown by `ChatImage`'s explicit placeholder rather than a broken image.
 */
import React from "react";
import {ChatImage} from "./ChatImage";
import {ageLabel} from "./agent-studio";
import type {StudioScreenshot} from "./agent-studio";

export type AgentScreenshotsProps = {
  screenshots: StudioScreenshot[];
  /** Compact mode for the per-agent card; the studio also has a full feed. */
  compact?: boolean;
};

export function AgentScreenshots({screenshots, compact = false}: AgentScreenshotsProps) {
  if (!screenshots.some(shot => shot.kind === "chat_image")) return null;
  return <div className={`studio-screenshots${compact ? " compact" : ""}`}
    data-testid="studio-screenshots" data-count={screenshots.length}>
    <ul>
      {screenshots.filter(shot => shot.kind === "chat_image").map(shot =>
        <li key={shot.image_id} data-image-id={shot.image_id ?? ""}>
          <ChatImage
            segment={{kind: "image", image_id: shot.image_id ?? "", alt: shot.alt_text ?? undefined}}
            image={{media_type: shot.media_type ?? undefined, width: shot.width,
              height: shot.height, alt_text: shot.alt_text ?? undefined}}
            className="studio-screenshot"/>
          <small>{shot.at ? ageLabel(shot.at) : "time unknown"}</small>
        </li>)}
    </ul>
    {!compact && <p className="studio-note">Agent-provided screenshots · visible to whoever may
      read the run · not verified evidence.</p>}
  </div>;
}
