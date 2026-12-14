// Isolated mount for dashboard/tests/handoff-inbox.spec.ts. Network stubbed.
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {HandoffInbox} from "../../src/HandoffInbox";
import "../../src/tokens.css";

const params = new URLSearchParams(location.search);
const AGENTS = [{id: "agent-a", display_name: "Droid worker"},
  {id: "agent-b", display_name: "Pi worker"}];
const RUNS = [{id: "run-b", agent_id: "agent-b", status: "running"},
  {id: "run-dead", agent_id: "agent-b", status: "completed"}];

function Harness() {
  const [scope, setScope] = useState(params.get("as") ?? "agent-b");
  const [permissionKey, setPermissionKey] = useState("perm-1");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [openedTask, setOpenedTask] = useState("");
  const [error, setError] = useState("");
  return <main style={{padding: 12, maxWidth: 760, fontFamily: "system-ui",
    color: "#e8eef7", background: "#0c121c"}}>
    <p data-testid="harness-scope" data-agent={scope}>{scope}</p>
    {error && <p data-testid="harness-error" role="alert">{error}</p>}
    {openedTask && <p data-testid="harness-opened-task">{openedTask}</p>}
    <button type="button" data-testid="harness-refresh"
      onClick={() => setRefreshVersion(v => v + 1)}>Refresh</button>
    <button type="button" data-testid="harness-as"
      onClick={() => { setScope(scope === "agent-b" ? "agent-a" : "agent-b");
        setPermissionKey(`perm-${scope}`); }}>Switch viewer</button>
    <button type="button" data-testid="harness-norun"
      onClick={() => { setScope("agent-c"); setPermissionKey("perm-norun"); }}>
      Viewer with no run</button>
    <button type="button" data-testid="harness-admin" onClick={() => setScope("admin")}>
      Admin</button>
    <button type="button" data-testid="harness-anonymous"
      onClick={() => { setScope("anonymous"); setPermissionKey("perm-anon"); }}>
      Viewer without agent identity</button>
    <HandoffInbox project="proj-1"
      role={scope === "admin" ? "admin" : "human"}
      viewerAgentId={scope === "admin" || scope === "anonymous" ? null : scope}
      agents={AGENTS} runs={RUNS}
      refreshVersion={refreshVersion} permissionKey={permissionKey}
      onError={setError} onOpenTask={setOpenedTask}/>
  </main>;
}

createRoot(document.getElementById("root")!).render(<Harness/>);
