/**
 * Shared latest-frame renderer for the agent-screen surfaces (grid, station panel,
 * live studio dossier, live view overlay).
 *
 * Three explicit states keep "the runtime has not published a frame" separate from
 * "the frame exists but failed to load":
 *   - absent: no frame in the index (caller may override the wording, e.g. when
 *     the screen index itself is unavailable),
 *   - failed: the frame is in the index but its image failed to load; the state
 *     clears automatically when a new frame sha arrives on a later poll,
 *   - loaded: the frame image.
 * Frames are runtime-provided telemetry, never evidence.
 */
import React, {useState} from "react";
import {screenUrl, type AgentScreen} from "./screens";
import "./agent-frame.css";

export type AgentFrameState = "absent" | "failed" | "loaded";

export type AgentFrameHandle = {
  state: AgentFrameState;
  /** Marks the current frame as failed (used by the image onError handler). */
  fail: () => void;
};

/**
 * Per-frame load state. `identity` (usually the agent id) is folded into the key so
 * switching between two agents that happen to share the same frame sha does not
 * inherit the previous agent's failure.
 */
export function useAgentFrame(screen: AgentScreen | null, identity = ""): AgentFrameHandle {
  const [failedKey, setFailedKey] = useState("");
  const key = `${identity}:${screen?.sha256 ?? ""}`;
  const state: AgentFrameState = !screen ? "absent" : failedKey === key ? "failed" : "loaded";
  return {state, fail: () => setFailedKey(key)};
}

export type AgentFrameProps = {
  project: string;
  agentId: string;
  agentName: string;
  screen: AgentScreen | null;
  /** Share a handle from useAgentFrame so the caller can pair meta text with the state. */
  frame?: AgentFrameHandle;
  alt?: string;
  className?: string;
  imgClassName?: string;
  emptyClassName?: string;
  /** Wording for the absent state (default: "No screen yet"). */
  absentLabel?: string;
  /** Quiet note under "Frame unavailable" in the failed state. */
  retryNote?: string;
};

export function AgentFrame({project, agentId, agentName, screen, frame, alt, className,
  imgClassName, emptyClassName, absentLabel = "No screen yet",
  retryNote = "Retrying on the next poll"}: AgentFrameProps) {
  const local = useAgentFrame(screen, agentId);
  const {state, fail} = frame ?? local;
  const classes = (...names: Array<string | undefined>) => names.filter(Boolean).join(" ");
  if (state === "absent" || !screen) {
    return (
      <span className={classes("agent-frame", "agent-frame-empty", emptyClassName, className)}
        data-frame-state="absent" data-testid="agent-frame-absent" role="status">
        {absentLabel}
      </span>
    );
  }
  if (state === "failed") {
    return (
      <span className={classes("agent-frame", "agent-frame-failed", emptyClassName, className)}
        data-frame-state="failed" data-testid="agent-frame-failed" role="status">
        <b>Frame unavailable</b>
        <small>{retryNote}</small>
      </span>
    );
  }
  return (
    <img className={classes("agent-frame", "agent-frame-img", imgClassName, className)}
      data-frame-state="loaded" data-testid="agent-frame-img"
      src={screenUrl(project, agentId, screen.sha256)}
      alt={alt ?? (screen.alt_text || `Live screen of ${agentName}`)}
      onError={fail} />
  );
}
