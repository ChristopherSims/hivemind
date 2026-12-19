// Isolated admin GoalBoard mount for dashboard/tests/goal-plan-proposal.spec.ts.
// Network is stubbed per test with page.route; nothing here touches a Hivemind store.
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {GoalBoardView} from "../../src/GoalBoardView";
import "../../src/tokens.css";

const params = new URLSearchParams(location.search);

function Harness() {
  const [role, setRole] = useState(params.get("role") ?? "admin");
  const [project, setProject] = useState(params.get("project") ?? "proj-1");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [openedTask, setOpenedTask] = useState("");
  const [error, setError] = useState("");
  return <main style={{padding: 12, minWidth: 0, fontFamily: "system-ui",
    color: "var(--text)", background: "var(--bg)"}}>
    <p data-testid="harness-role" data-role={role}>{role}</p>
    {error && <p data-testid="harness-error" role="alert">{error}</p>}
    {openedTask && <p data-testid="harness-opened-task">{openedTask}</p>}
    <button type="button" data-testid="harness-set-admin"
      onClick={() => setRole("admin")}>Admin</button>
    <button type="button" data-testid="harness-set-human"
      onClick={() => setRole("human")}>Human</button>
    <button type="button" data-testid="harness-set-observer"
      onClick={() => setRole("observer")}>Observer</button>
    <button type="button" data-testid="harness-switch-project"
      onClick={() => { setProject("proj-2"); setRefreshVersion(v => v + 1); }}>Switch project</button>
    <GoalBoardView project={project} role={role} refreshVersion={refreshVersion}
      permissionKey={project} agents={[{id: "agent-1", display_name: "Ada"}]}
      onError={setError} onOpenTask={setOpenedTask}/>
  </main>;
}

createRoot(document.getElementById("root")!).render(<Harness/>);
