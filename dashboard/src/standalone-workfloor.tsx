/**
 * Standalone Workfloor entry: the Neon floor only, with no shell header, tabs or roster.
 *
 * Served at `/workfloor/{project_id}` from `workfloor.html`. Auth bootstraps exactly like
 * the shell: reuse an existing cookie session via GET /v1/session, otherwise sign in with the
 * injected bootstrap credential when present, otherwise try trust-local POST /v1/session {}.
 * The credential is never stored. The floor refreshes by bumping `refreshVersion` on an
 * interval because this page owns no live stream.
 */
import React, {useEffect, useState} from "react";
import {createRoot} from "react-dom/client";
import {api, setCsrf} from "./api";
import {Workfloor} from "./Workfloor";
import "./tokens.css";
import "./standalone-workfloor.css";

type Session = {csrf_token: string; role: string};
type Project = {id: string; title: string};

function bootstrapCredential(): string {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="hivemind-bootstrap-credential"]');
  const fromMeta = (meta?.content ?? "").trim();
  if (fromMeta) return fromMeta;
  const injected = (window as {__HIVEMIND_BOOTSTRAP_TOKEN__?: unknown}).__HIVEMIND_BOOTSTRAP_TOKEN__;
  return typeof injected === "string" ? injected.trim() : "";
}

function projectIdFromPath(): string {
  const match = window.location.pathname.match(/^\/workfloor\/([^/]+)\/?$/);
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

type Phase = "checking" | "signed-out" | "blocked" | "ready";

function StandaloneWorkfloor() {
  const [phase, setPhase] = useState<Phase>("checking");
  const [role, setRole] = useState("");
  const [title, setTitle] = useState("");
  const [projectId, setProjectId] = useState("");
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let disposed = false;

    async function bootstrap() {
      let session: Session | null = null;
      try {
        session = await api<Session>("session");
      } catch {
        const credential = bootstrapCredential();
        try {
          session = credential
            ? await api<Session>("session", "POST", {}, credential)
            : await api<Session>("session", "POST", {});
        } catch (e) {
          if (!disposed) {
            setError(credential ? String(e) : "");
            setPhase("signed-out");
          }
          return;
        }
      }
      if (disposed) return;
      setCsrf(session.csrf_token);
      setRole(session.role);

      try {
        const projects = await api<Project[]>("projects");
        if (disposed) return;
        const wanted = projectIdFromPath();
        const match = projects.find(project => project.id === wanted);
        if (!match) {
          setError(wanted ? `Unknown workspace: ${wanted}` : "Unknown workspace");
          setPhase("blocked");
          return;
        }
        setProjectId(match.id);
        setTitle(match.title);
        setError("");
        setPhase("ready");
      } catch (e) {
        if (disposed) return;
        setError(String(e));
        setPhase("blocked");
      }
    }

    void bootstrap();
    return () => { disposed = true; };
  }, []);

  useEffect(() => {
    if (phase !== "ready") return;
    const timer = window.setInterval(() => setTick(value => value + 1), 4000);
    return () => window.clearInterval(timer);
  }, [phase]);

  if (phase === "checking") {
    return <main className="standalone-message" aria-busy="true"><p>Loading workfloor...</p></main>;
  }

  if (phase === "signed-out") {
    return <main className="standalone-message">
      <h1>Workfloor</h1>
      <p>Sign in to Hivemind to open the Workfloor.</p>
      {error && <p role="alert">{error}</p>}
      <a href="/">Open Hivemind</a>
    </main>;
  }

  if (phase === "blocked") {
    return <main className="standalone-message">
      <h1>{error.startsWith("Unknown workspace") ? "Unknown workspace" : "Workfloor unavailable"}</h1>
      <p role="alert">{error}</p>
      <a href="/">Open Hivemind</a>
    </main>;
  }

  return <>
    {error && <div className="standalone-error" role="alert">
      <span>{error}</span>
      <button type="button" onClick={() => setError("")}>Dismiss</button>
    </div>}
    <Workfloor project={projectId} projectTitle={title}
      onOpenTask={id => {
        window.location.href = `/projects/${encodeURIComponent(projectId)}/tasks?task=${encodeURIComponent(id)}`;
      }} role={role} refreshVersion={tick}
      permissionKey={`standalone:${role}`} onError={setError}
      overviewHref={`/projects/${encodeURIComponent(projectId)}/board`}
      onOpenAgent={id => {
        window.location.href = `/projects/${encodeURIComponent(projectId)}/agents/${encodeURIComponent(id)}`;
      }} />
  </>;
}

createRoot(document.getElementById("root")!).render(<StandaloneWorkfloor />);
