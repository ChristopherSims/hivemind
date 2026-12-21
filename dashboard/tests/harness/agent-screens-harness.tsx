// Isolated mount for dashboard/tests/agent-screens-view.spec.ts.
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {AgentScreensView} from "../../src/AgentScreensView";
import "../../src/tokens.css";

function Harness() {
  const [openedAgent, setOpenedAgent] = useState("");
  const [error, setError] = useState("");
  return <main style={{padding: 0, fontFamily: "system-ui", color: "#e8eef7", background: "#12151c",
    minHeight: "100dvh"}}>
    <p style={{margin: 0}} data-testid="harness-opened-agent">{openedAgent}</p>
    {error && <p role="alert" data-testid="harness-error">{error}</p>}
    <AgentScreensView project="proj-1" onOpenAgent={setOpenedAgent} onError={setError} />
  </main>;
}

createRoot(document.getElementById("root")!).render(<Harness/>);
