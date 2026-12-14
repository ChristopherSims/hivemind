// Isolated mount for dashboard/tests/task-budget.spec.ts.
//
// Served by a local vite dev server. Every `/budgets/<task>` call is stubbed with
// page.route in the spec, so the four honest outcomes (measured, none, disabled,
// unavailable) can each be driven deliberately without a Hivemind store.
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {TaskBudgetPanel} from "../../src/TaskBudgetPanel";
import "../../src/tokens.css";

const params = new URLSearchParams(location.search);

function Harness() {
  const [project, setProject] = useState(params.get("project") ?? "proj-1");
  const [taskId, setTaskId] = useState(params.get("task") ?? "task-1");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [permissionKey, setPermissionKey] = useState("perm-1");
  return <main style={{padding: 12, maxWidth: 460, fontFamily: "system-ui",
    color: "#e8eef7", background: "#0c121c"}}>
    <p data-testid="harness-scope" data-project={project} data-task={taskId}
      data-permission={permissionKey}>{project} / {taskId}</p>
    <button type="button" onClick={() => setRefreshVersion(value => value + 1)}
      data-testid="harness-refresh">Refresh</button>
    <button type="button" onClick={() => {
      setTaskId(taskId === "task-1" ? "task-2" : "task-1");
    }} data-testid="harness-switch-task">Switch task</button>
    <button type="button" onClick={() => {
      setProject("proj-2"); setTaskId("task-9"); setPermissionKey("perm-2");
    }} data-testid="harness-switch-project">Switch project</button>
    <TaskBudgetPanel project={project} taskId={taskId} refreshVersion={refreshVersion}
      permissionKey={permissionKey}/>
  </main>;
}

createRoot(document.getElementById("root")!).render(<Harness/>);
