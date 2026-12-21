// Isolated mount for dashboard/tests/workfloor-harness.spec.ts. Network is stubbed per
// test with page.route; nothing here touches a Hivemind store.
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {api} from "../../src/api";
import {Workfloor} from "../../src/Workfloor";
import "../../src/tokens.css";

const harnessRole = new URLSearchParams(window.location.search).get("role") ?? "human";

function Harness() {
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [openedAgent, setOpenedAgent] = useState("");
  const [error, setError] = useState("");
  return <main style={{padding: 0, fontFamily: "system-ui", color: "#e8eef7",
    background: "#12151c", height: "calc(100dvh - 16px)", display: "flex", flexDirection: "column"}}>
    <p style={{margin: 0}} data-testid="harness-opened-agent">{openedAgent}</p>
    {error && <p role="alert">{error}</p>}
    <button type="button" data-testid="harness-refresh"
      onClick={() => setRefreshVersion(v => v + 1)}>Refresh</button>
    <Workfloor project="proj-1" projectTitle="Example workspace" role={harnessRole} refreshVersion={refreshVersion}
      permissionKey="perm-1" chatPollMs={150} screensPollMs={150} onError={setError} onOpenAgent={setOpenedAgent}
      overviewHref={window.location.search.includes("overview") ? "/projects/proj-1/board" : undefined} />
  </main>;
}

async function mount() {
  if (new URLSearchParams(location.search).has("identity")) await api("session");
  createRoot(document.getElementById("root")!).render(<Harness/>);
}
void mount();
