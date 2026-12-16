import React, {useEffect, useRef, useState} from "react";
import {Smartphone} from "lucide-react";
import {api} from "./api";

export function PairPhone() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [code, setCode] = useState("");
  const [until, setUntil] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!code) return;
    const timer = window.setInterval(() => {
      const left = Math.ceil((until - Date.now()) / 1000);
      if (left <= 0) { setCode(""); setNotice("Code expired. Generate another if needed."); }
      else setSeconds(left);
    }, 500);
    return () => clearInterval(timer);
  }, [code, until]);

  async function manage(revoke: boolean) {
    setBusy(true);
    setNotice("");
    setCode("");
    try {
      if (revoke) {
        const result = await api<{disconnected: number}>("phone-pairing", "DELETE");
        setNotice(`Disconnected phones: ${result.disconnected}. Pending code cancelled.`);
      } else {
        const result = await api<{code: string; expires_in: number}>("phone-pairing", "POST", {});
        setUntil(Date.now() + result.expires_in * 1000);
        setSeconds(result.expires_in);
        setCode(result.code);
      }
    } catch { setNotice("Could not update phone access. Check your desktop session."); }
    finally { setBusy(false); }
  }

  return <>
    <button className="header-icon-btn" title="Pair phone" aria-label="Pair phone"
      onClick={() => dialog.current?.showModal()}><Smartphone className="ui-icon"/><span>Pair phone</span></button>
    <dialog className="pair-phone" ref={dialog} aria-label="Pair phone" onClose={() => {setCode(""); setNotice("");}}>
      <h2>Pair phone</h2>
      <p>Enter the Docker host IP in the Android app, then enter this one-time code.
        Only pair your own phone. It gets owner access for up to one year.</p>
      {code && <div role="status"><strong>{code}</strong>Expires in {seconds}s</div>}
      {notice && <p role="status">{notice}</p>}
      <button disabled={busy} className="primary" onClick={() => void manage(false)}>
        {code ? "Replace code" : "Generate code"}</button>
      <button disabled={busy} onClick={() => {
        if (window.confirm("Disconnect all paired phones and cancel any pending code?")) void manage(true);
      }}>Disconnect all phones</button>
      <button onClick={() => dialog.current?.close()}>Close</button>
    </dialog>
  </>;
}
