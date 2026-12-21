/** Latest-wins per-agent screen frames: fetch helper, poll hook and image URL. */
import {useEffect, useRef, useState} from "react";
import {api} from "./api";

export type AgentScreen = {
  agent_id: string;
  run_id: string | null;
  media_type: string;
  width: number | null;
  height: number | null;
  size_bytes: number | null;
  sha256: string;
  alt_text: string;
  updated_at: number;
};

export type AgentScreenIndex = {project_id: string; screens: AgentScreen[]; limit: number};

export async function fetchScreens(project: string, signal?: AbortSignal): Promise<AgentScreen[]> {
  const data = await api<AgentScreenIndex>(
    `projects/${encodeURIComponent(project)}/screens`, "GET", undefined, undefined, undefined,
    {signal});
  return Array.isArray(data?.screens) ? data.screens : [];
}

export function screenUrl(project: string, agentId: string, version: string | number): string {
  return `/v1/projects/${encodeURIComponent(project)}/agents/${encodeURIComponent(agentId)}/screen?v=${encodeURIComponent(String(version))}`;
}

export type ScreensState = {screens: Map<string, AgentScreen>; error: string; refresh: () => void};

/** Poll the bounded screen metadata index; an empty project clears state without fetching. */
export function useAgentScreens(project: string, pollMs = 2000): ScreensState {
  const [screens, setScreens] = useState<Map<string, AgentScreen>>(new Map());
  const [error, setError] = useState("");
  const generation = useRef(0);
  const reload = useRef<() => void>(() => {});
  useEffect(() => {
    if (!project) {
      setScreens(new Map());
      setError("");
      reload.current = () => {};
      return;
    }
    const current = ++generation.current;
    const controller = new AbortController();
    const load = async () => {
      try {
        const list = await fetchScreens(project, controller.signal);
        if (current !== generation.current || controller.signal.aborted) return;
        setScreens(new Map(list.map(screen => [screen.agent_id, screen])));
        setError("");
      } catch {
        if (current !== generation.current || controller.signal.aborted) return;
        setError("Screens unavailable");
      }
    };
    reload.current = () => { void load(); };
    void load();
    const timer = window.setInterval(() => { void load(); }, Math.max(50, pollMs));
    return () => {
      generation.current++;
      controller.abort();
      window.clearInterval(timer);
      reload.current = () => {};
    };
  }, [project, pollMs]);
  return {screens, error, refresh: () => reload.current()};
}
