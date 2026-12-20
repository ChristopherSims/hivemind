// Isolated mount for dashboard/tests/memory-decision-tools.spec.ts. Network is
// stubbed per test with page.route; nothing here touches a Hivemind store.
import React from "react";
import {createRoot} from "react-dom/client";
import {MemoryReview} from "../../src/MemoryReview";
import "../../src/tokens.css";
import "../../src/style.css";

function Harness() {
  const params = new URLSearchParams(location.search);
  const admin = params.get("admin") !== "0";
  const role = params.get("role") ?? (admin ? "admin" : "observer");
  return <main style={{padding: 12, fontFamily: "system-ui", color: "#e8eef7", background: "#0c121c"}}>
    <p data-testid="harness-scope" data-project="proj-1" data-admin={admin ? "true" : "false"}
      data-role={role}>proj-1</p>
    <MemoryReview project="proj-1" admin={admin} role={role} refreshVersion={0}/>
  </main>;
}

createRoot(document.getElementById("root")!).render(<Harness/>);
