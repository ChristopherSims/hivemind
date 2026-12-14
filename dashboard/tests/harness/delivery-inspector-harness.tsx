// Isolated mount for dashboard/tests/delivery-inspector.spec.ts. Network stubbed.
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {DeliveryInspector} from "../../src/DeliveryInspector";
import "../../src/tokens.css";

const params = new URLSearchParams(location.search);
const AGENTS = [{id: "agent-a", display_name: "Droid worker"},
  {id: "agent-b", display_name: "Pi worker"}];

function Harness() {
  const [who, setWho] = useState(params.get("as") ?? "admin");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [permissionKey, setPermissionKey] = useState("perm-1");
  const [error, setError] = useState("");
  return <main style={{padding: 12, maxWidth: 760, fontFamily: "system-ui",
    color: "#e8eef7", background: "#0c121c"}}>
    <p data-testid="harness-who" data-who={who}>{who}</p>
    {error && <p data-testid="harness-error" role="alert">{error}</p>}
    <button type="button" data-testid="harness-refresh"
      onClick={() => setRefreshVersion(v => v + 1)}>Refresh</button>
    <button type="button" data-testid="harness-human"
      onClick={() => { setWho("human"); setPermissionKey("perm-human"); }}>Human</button>
    <button type="button" data-testid="harness-observer"
      onClick={() => { setWho("observer"); setPermissionKey("perm-observer"); }}>Observer</button>
    <button type="button" data-testid="harness-agent"
      onClick={() => { setWho("agent-a"); setPermissionKey("perm-agent"); }}>Agent</button>
    <DeliveryInspector project="proj-1" role={who === "admin" ? "admin" : who === "observer" ? "observer" : "human"}
      viewerAgentId={who === "admin" || who === "human" ? null : who} agents={AGENTS}
      refreshVersion={refreshVersion} permissionKey={permissionKey} onError={setError}/>
  </main>;
}

createRoot(document.getElementById("root")!).render(<Harness/>);
