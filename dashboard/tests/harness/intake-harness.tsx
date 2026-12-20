// Isolated mount for dashboard/tests/intake.spec.ts. Network is stubbed per
// test with page.route; nothing here touches a Hivemind store.
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {IntakeDrawer} from "../../src/IntakeDrawer";
import type {IntakeSource} from "../../src/intake-model";
import "../../src/tokens.css";

const params = new URLSearchParams(location.search);
const SOURCE: IntakeSource = {kind: "board_post", id: "post_1", revision: 3};
const AGENTS = [
  {id: "agent-1", display_name: "Ada Lovelace"},
  {id: "agent-2", display_name: "Bram"},
];

function Harness() {
  const [role] = useState(params.get("role") ?? "human");
  const [open, setOpen] = useState(params.get("open") !== "0");
  const [created, setCreated] = useState("");
  const [createdCalls, setCreatedCalls] = useState(0);
  return <main style={{padding: 12, fontFamily: "system-ui", color: "#e8eef7",
    background: "#0c121c", minHeight: "100vh", boxSizing: "border-box"}}>
    <p data-testid="harness-created">{created}</p>
    <p data-testid="harness-created-calls">{createdCalls}</p>
    <button type="button" data-testid="harness-open" onClick={() => setOpen(true)}>Open triage</button>
    {open && <IntakeDrawer project="proj-1" role={role} source={SOURCE} agents={AGENTS}
      onClose={() => setOpen(false)}
      onCreated={id => { setCreated(id); setCreatedCalls(count => count + 1); }}/>}
  </main>;
}

createRoot(document.getElementById("root")!).render(<Harness/>);
