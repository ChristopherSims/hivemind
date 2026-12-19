import React from "react";
import {createRoot} from "react-dom/client";
import {ConnectAgentPanel} from "../../src/ConnectAgentPanel";
import "../../src/tokens.css";

const role = new URLSearchParams(location.search).get("role") ?? "admin";
createRoot(document.getElementById("root")!).render(
  <main style={{padding: 16, maxWidth: 760, fontFamily: "system-ui", color: "#e8eef7", background: "#0c121c"}}>
    <ConnectAgentPanel project="proj-1" role={role}
      agents={[{id: "agent-1", display_name: "Ada"}]}/>
  </main>,
);
