// Isolated mount for dashboard/tests/goal-board.spec.ts. Network is stubbed per
// test with page.route; nothing here touches a Hivemind store.
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {GoalBoardView} from "../../src/GoalBoardView";
import "../../src/tokens.css";

const params = new URLSearchParams(location.search);

function Harness() {
  const [project, setProject] = useState(params.get("project") ?? "proj-1");
  const [permissionKey, setPermissionKey] = useState("perm-1");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [openedAgent, setOpenedAgent] = useState("");
  const [openedTask, setOpenedTask] = useState("");
  const [error, setError] = useState("");
  return <main style={{padding: 12, maxWidth: 720, fontFamily: "system-ui",
    color: "#e8eef7", background: "#0c121c"}}>
    <p data-testid="harness-scope" data-project={project}>{project} / {permissionKey}</p>
    {error && <p data-testid="harness-error" role="alert">{error}</p>}
    {openedAgent && <p data-testid="harness-opened-agent">{openedAgent}</p>}
    {openedTask && <p data-testid="harness-opened-task">{openedTask}</p>}
    <button type="button" data-testid="harness-refresh"
      onClick={() => setRefreshVersion(v => v + 1)}>Refresh</button>
    <button type="button" data-testid="harness-switch-project"
      onClick={() => { setProject("proj-2"); setPermissionKey("perm-2"); }}>Switch project</button>
    <GoalBoardView project={project} role="human" refreshVersion={refreshVersion}
      permissionKey={permissionKey} agents={[{id: "agent-1", display_name: "Ada"}]} onError={setError}
      onOpenAgent={setOpenedAgent} onOpenTask={setOpenedTask}/>
  </main>;
}

createRoot(document.getElementById("root")!).render(<Harness/>);
