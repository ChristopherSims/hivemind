// Isolated mount for dashboard/tests/agent-screens-view.spec.ts.
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {AgentScreensView} from "../../src/AgentScreensView";
import "../../src/tokens.css";
import "../../src/themes/bento.css";

const theme = new URLSearchParams(window.location.search).get("theme") || "";
if (theme === "bento" || theme === "bento-dark") {
  document.documentElement.setAttribute("data-ui-theme", "bento");
  if (theme === "bento-dark") document.documentElement.setAttribute("data-theme", "dark");
}

function Harness() {
  const [openedAgent, setOpenedAgent] = useState("");
  const [error, setError] = useState("");
  const light = theme === "bento";
  return <main style={{padding: 0, fontFamily: "system-ui", color: light ? "#191612" : "#e8eef7",
    background: light ? "#ece6db" : "#12151c", minHeight: "100dvh"}}>
    <p style={{margin: 0}} data-testid="harness-opened-agent">{openedAgent}</p>
    {error && <p role="alert" data-testid="harness-error">{error}</p>}
    <AgentScreensView project="proj-1" onOpenAgent={setOpenedAgent} onError={setError} />
  </main>;
}

createRoot(document.getElementById("root")!).render(<Harness/>);
