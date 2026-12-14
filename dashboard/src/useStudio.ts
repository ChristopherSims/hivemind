/**
 * Fenced read of the live agent studio projection.
 *
 * Kept apart from the studio components so the dashboard shell can drive
 * roster/tab live indicators without statically importing the lazy studio view.
 * The parent invalidates it through `refreshVersion`; this hook owns no stream.
 */
import {useCallback, useEffect, useRef, useState} from "react";
import {fetchStudio, type StudioSnapshot} from "./agent-studio";

export function useStudio(options: {
  project: string; refreshVersion?: number; permissionKey?: string;
  onError?: (message: string) => void;
}) {
  const {project, refreshVersion = 0, permissionKey = "", onError} = options;
  const scope = JSON.stringify([project, permissionKey]);
  const activeScope = useRef(scope);
  activeScope.current = scope;
  const generation = useRef(0);
  const ticket = useRef(0);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const [snapshot, setSnapshot] = useState<StudioSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!project) { setSnapshot(null); setLoading(false); return; }
    const version = generation.current;
    const request = ++ticket.current;
    setLoading(true);
    try {
      const next = await fetchStudio(project);
      if (version !== generation.current || request !== ticket.current
          || scope !== activeScope.current) return;
      setSnapshot(next);
      setError("");
    } catch (e) {
      if (version !== generation.current || request !== ticket.current
          || scope !== activeScope.current) return;
      // 401/403 already clear privileged UI through the shared authorization handler.
      setSnapshot(null);
      const message = String(e);
      setError(message);
      onErrorRef.current?.(message);
    } finally {
      if (version === generation.current) setLoading(false);
    }
  }, [project, scope]);

  useEffect(() => {
    generation.current++;
    setSnapshot(null);
    setError("");
    setLoading(true);
    return () => { generation.current++; };
  }, [scope]);

  useEffect(() => { void load(); }, [load, refreshVersion]);

  return {snapshot, loading, error, refresh: load};
}
