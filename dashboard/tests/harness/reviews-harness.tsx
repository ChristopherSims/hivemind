// Isolated mount for dashboard/tests/reviews.spec.ts.
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {ReviewsView} from "../../src/ReviewsView";
import "../../src/tokens.css";

const params = new URLSearchParams(location.search);

const AGENTS = [
  {id: "agt_1", display_name: "Ada"},
  {id: "agt_2", display_name: "Bram"},
  {id: "agt_3", display_name: "Cora"},
  {id: "agt_4", display_name: "Dax"},
];

function Harness() {
  const [project, setProject] = useState(params.get("project") ?? "proj-1");
  const [role, setRole] = useState(params.get("role") ?? "human");
  const [permissionKey, setPermissionKey] = useState("perm-1");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [error, setError] = useState("");
  function switchRole(next: string) {
    setRole(next);
    setPermissionKey(`perm-${next}`);
  }
  return <main style={{padding: 12, maxWidth: 1180, margin: 0, boxSizing: "border-box",
    fontFamily: "system-ui", color: "#e8eef7", background: "#0c121c"}}>
    <p data-testid="harness-scope" data-project={project}>{project} / {permissionKey}</p>
    {error && <p data-testid="harness-error" role="alert">{error}</p>}
    <div style={{display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 6}}>
      <button type="button" data-testid="harness-refresh"
        onClick={() => setRefreshVersion(value => value + 1)}>Refresh</button>
      <button type="button" data-testid="harness-switch-project"
        onClick={() => { setProject("proj-2"); setPermissionKey("perm-2"); }}>Switch project</button>
      <button type="button" data-testid="harness-admin-role"
        onClick={() => switchRole("admin")}>Admin role</button>
      <button type="button" data-testid="harness-human-role"
        onClick={() => switchRole("human")}>Human role</button>
      <button type="button" data-testid="harness-observer-role"
        onClick={() => switchRole("observer")}>Observer role</button>
      <button type="button" data-testid="harness-agent-role"
        onClick={() => switchRole("agent")}>Agent role</button>
    </div>
    <ReviewsView project={project} role={role} refreshVersion={refreshVersion}
      permissionKey={permissionKey} onError={setError} agents={AGENTS}/>
  </main>;
}

createRoot(document.getElementById("root")!).render(<Harness/>);
