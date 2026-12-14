// Isolated mount for dashboard/tests/quick-create.spec.ts. All network is stubbed
// per test with page.route; nothing here touches a Hivemind store. The harness
// records what the forms reported so the spec can assert the created id and the
// error copy without re-implementing the component's logic.
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {NewGoalForm, NewTaskForm} from "../../src/QuickCreate";
import "../../src/tokens.css";

const params = new URLSearchParams(location.search);

function Harness() {
  const [createdTask, setCreatedTask] = useState("");
  const [createdGoal, setCreatedGoal] = useState("");
  const [error, setError] = useState("");
  const project = params.get("project") ?? "proj-1";
  return <main style={{padding: 12, maxWidth: 640, fontFamily: "system-ui",
    color: "#e8eef7", background: "#0c121c"}}>
    <p data-testid="harness-created-task">{createdTask}</p>
    <p data-testid="harness-created-goal">{createdGoal}</p>
    {error && <p data-testid="harness-error" role="alert">{error}</p>}
    <section aria-label="Task form host">
      <NewTaskForm project={project} onCreated={setCreatedTask} onError={setError}/>
    </section>
    <section aria-label="Goal form host">
      <NewGoalForm project={project} onCreated={setCreatedGoal} onError={setError}/>
    </section>
  </main>;
}

createRoot(document.getElementById("root")!).render(<Harness/>);
