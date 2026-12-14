// Isolated mount for dashboard/tests/git-surface.spec.ts. Every request is stubbed
// per test with page.route; nothing here touches a Hivemind store. The harness only
// hosts the panel and surfaces what it reported through onError.
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {GitSurface} from "../../src/GitSurface";
import "../../src/tokens.css";

const params = new URLSearchParams(location.search);

function Harness() {
  const [error, setError] = useState("");
  return <main style={{padding: 12, maxWidth: 720, fontFamily: "system-ui",
    color: "#e8eef7", background: "#0c121c"}}>
    {error && <p data-testid="harness-error" role="alert">{error}</p>}
    <GitSurface project={params.get("project") ?? "proj-1"} onError={setError}/>
  </main>;
}

createRoot(document.getElementById("root")!).render(<Harness/>);
