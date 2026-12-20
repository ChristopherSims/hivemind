// Isolated mount for dashboard/tests/automation.spec.ts.
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {AutomationView} from "../../src/AutomationView";
import "../../src/tokens.css";

const params = new URLSearchParams(location.search);

const AGENTS = [
  {id: "agt_1", display_name: "Ada"},
  {id: "agt_2", display_name: "Bram"},
];

function Harness() {
  const [project, setProject] = useState(params.get("project") ?? "proj-1");
  const [role, setRole] = useState(params.get("role") ?? "human");
  const [permissionKey, setPermissionKey] = useState("perm-1");
  const [refreshVersion, setRefreshVersion] = useState(0);
  return <main style={{padding: 12, maxWidth: 1180, margin: 0, fontFamily: "system-ui",
    color: "#e8eef7", background: "#0c121c"}}>
    <p data-testid="harness-scope" data-project={project}>{project} / {permissionKey}</p>
    <button type="button" data-testid="harness-refresh"
      onClick={() => setRefreshVersion(value => value + 1)}>Refresh</button>
    <button type="button" data-testid="harness-switch-project"
      onClick={() => { setProject("proj-2"); setPermissionKey("perm-2"); }}>Switch project</button>
    <button type="button" data-testid="harness-admin-role"
      onClick={() => { setRole("admin"); setPermissionKey("perm-admin"); }}>Admin role</button>
    <button type="button" data-testid="harness-human-role"
      onClick={() => { setRole("human"); setPermissionKey("perm-human"); }}>Human role</button>
    <button type="button" data-testid="harness-observer-role"
      onClick={() => { setRole("observer"); setPermissionKey("perm-observer"); }}>Observer role</button>
    <button type="button" data-testid="harness-agent-role"
      onClick={() => { setRole("agent"); setPermissionKey("perm-agent"); }}>Agent role</button>
    <AutomationView project={project} role={role} refreshVersion={refreshVersion}
      permissionKey={permissionKey} agents={AGENTS}/>
  </main>;
}

createRoot(document.getElementById("root")!).render(<Harness/>);
