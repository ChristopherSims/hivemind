// Isolated mount for dashboard/tests/session-bootstrap.spec.ts. Calls the real
// openBrowserSession helper and verifies the resulting CSRF token works for a
// mutating request. Network is stubbed per test with page.route.
import React, {useEffect, useState} from "react";
import {createRoot} from "react-dom/client";
import {api, currentOperator, openBrowserSession, setCsrf} from "../../src/api";

type Session = {csrf_token: string; role: string};

function Harness() {
  const [state, setState] = useState("pending");
  const [openToken, setOpenToken] = useState("");
  const [verifyToken, setVerifyToken] = useState("");
  const [probe, setProbe] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let disposed = false;
    async function run() {
      try {
        const session = await openBrowserSession();
        if (disposed) return;
        setCsrf(session.csrf_token);
        setOpenToken(session.csrf_token);
        const again = await api<Session>("session");
        if (disposed) return;
        setVerifyToken(again.csrf_token);
        const result = await api<{ok: boolean}>("probe", "POST", {});
        if (disposed) return;
        setProbe(result?.ok ? "ok" : "bad");
        setState("done");
      } catch (failure) {
        if (disposed) return;
        setError(String(failure));
        setState("error");
      }
    }
    void run();
    return () => { disposed = true; };
  }, []);

  return <main>
    <p data-testid="state">{state}</p>
    <p data-testid="open-token">{openToken}</p>
    <p data-testid="verify-token">{verifyToken}</p>
    <p data-testid="probe">{probe}</p>
    <p data-testid="error">{error}</p>
    <p data-testid="operator">{JSON.stringify(currentOperator)}</p>
  </main>;
}

createRoot(document.getElementById("root")!).render(<Harness/>);
