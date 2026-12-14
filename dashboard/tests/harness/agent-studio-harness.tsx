// Isolated mount for dashboard/tests/agent-studio.spec.ts.
//
// Served by a local vite dev server so the studio's evidence discipline and
// operator-side preview can be verified without a Hivemind store. Every network
// call is stubbed with page.route in the spec; nothing here writes state.
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {AgentStudio} from "../../src/AgentStudio";
import {AgentLiveStrip} from "../../src/AgentLiveStrip";
import {AgentStatusBar} from "../../src/AgentStatusBar";
import type {StudioSnapshot} from "../../src/agent-studio";
import "../../src/tokens.css";

const params = new URLSearchParams(location.search);

function Harness() {
  const [project, setProject] = useState(params.get("project") ?? "proj-1");
  const [permissionKey, setPermissionKey] = useState("perm-1");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [focus, setFocus] = useState<string | null>(null);
  const [openedAgent, setOpenedAgent] = useState("");
  const [openedRun, setOpenedRun] = useState("");
  const [error, setError] = useState("");
  const [strip, setStrip] = useState<StudioSnapshot | null>(null);

  React.useEffect(() => {
    let alive = true;
    fetch(`/v1/projects/${project}/agent-studio`)
      .then(response => response.json())
      .then(body => { if (alive) setStrip(body.data as StudioSnapshot); })
      .catch(() => {});
    return () => { alive = false; };
  }, [project, refreshVersion]);

  return <main style={{padding: 12, fontFamily: "system-ui", color: "#e8eef7", background: "#0c121c"}}>
    <p data-testid="harness-scope" data-project={project} data-permission={permissionKey}>
      {project} / {permissionKey}</p>
    {error && <p data-testid="harness-error" role="alert">{error}</p>}
    {openedAgent && <p data-testid="harness-opened-agent">{openedAgent}</p>}
    {openedRun && <p data-testid="harness-opened-run">{openedRun}</p>}
    <header style={{display: "flex", justifyContent: "flex-end", gap: 8, marginBottom: 8}}>
      <AgentStatusBar snapshot={strip} onOpenStudio={id => { setOpenedAgent(id ?? "studio"); setFocus(id ?? null); }}/>
    </header>
    {strip?.agents[0] && <AgentLiveStrip agent={strip.agents[0]} onOpenRun={id => setOpenedRun(id)}
      onOpenStudio={() => setFocus(strip.agents[0].id)} onOpenAgent={() => setOpenedAgent(strip.agents[0].id)}/>}
    <AgentStudio project={project} role="admin" refreshVersion={refreshVersion}
      permissionKey={permissionKey} focusAgent={focus} onError={message => setError(message)}
      onOpenAgent={id => setOpenedAgent(id)} onOpenRun={id => setOpenedRun(id)}/>
    <div style={{display: "flex", gap: 8, marginTop: 14}}>
      <button type="button" data-testid="simulate-resync"
        onClick={() => setRefreshVersion(value => value + 1)}>Simulate resync</button>
      <button type="button" data-testid="switch-project"
        onClick={() => setProject(project === "proj-1" ? "proj-2" : "proj-1")}>Switch project</button>
      <button type="button" data-testid="rotate-permission"
        onClick={() => setPermissionKey(key => key === "perm-1" ? "perm-2" : "perm-1")}>
        Rotate permission</button>
    </div>
  </main>;
}

createRoot(document.getElementById("root")!).render(<Harness/>);
