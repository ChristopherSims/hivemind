import React, {useEffect, useRef, useState} from "react";
import {createPortal} from "react-dom";
import {CheckCircle, Smartphone} from "lucide-react";
import {QRCodeSVG} from "qrcode.react";
import {api} from "./api";
import {ConfirmDialog} from "./ConfirmDialog";

function localHost(value: string) {
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(value)
      && value.split(".").length === 4 && value.split(".").every(n => /^\d+$/.test(n) && +n < 256)) return value;
  return /^[a-z0-9][a-z0-9-]{0,62}(\.local)?$/i.test(value)
    ? value.replace(/\.local$/i, "") + ".local" : "";
}

type Phone = {id: string; paired_at: number};

function phoneLabel(phone: Phone) {
  return "Phone " + phone.id.slice(0, 6).toUpperCase();
}

export function PairPhone() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [code, setCode] = useState("");
  const [pairingId, setPairingId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [fingerprint, setFingerprint] = useState("");
  const [hosts, setHosts] = useState<string[]>([]);
  const [address, setAddress] = useState("");
  const targets = Array.from(new Set([localHost(address.trim()), ...hosts].filter(Boolean))).slice(0, 6);
  useEffect(() => {
    if (!code || !fingerprint || !window.RTCPeerConnection) return;
    // No external ICE servers. Keep temporary browser mDNS names alive until expiry.
    const peer = new RTCPeerConnection({iceServers: []});
    peer.onicecandidate = ({candidate}) => {
      const host = localHost(candidate?.address || "");
      if (host) setHosts(previous => [...previous, host]);
    };
    peer.createDataChannel("pair");
    void peer.setLocalDescription().catch(() => {});
    return () => peer.close();
  }, [code, fingerprint]);
  const [until, setUntil] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [busy, setBusy] = useState(false);
  const [phones, setPhones] = useState<Phone[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [removing, setRemoving] = useState("");
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState<{kind: "one"; phone: Phone} | {kind: "all"} | null>(null);
  useEffect(() => {
    if (!code) return;
    const timer = window.setInterval(() => {
      const left = Math.ceil((until - Date.now()) / 1000);
      if (left <= 0) { setCode(""); setNotice("Code expired. Generate another if needed."); }
      else setSeconds(left);
    }, 500);
    return () => clearInterval(timer);
  }, [code, until]);

  useEffect(() => {
    if (!confirmed) return;
    const timer = window.setTimeout(() => setConfirmed(false), 5000);
    return () => clearTimeout(timer);
  }, [confirmed]);

  useEffect(() => {
    if (!code || !pairingId) return;
    const controller = new AbortController();
    const {signal} = controller;
    let timer: number;
    async function check() {
      try {
        const result = await api<{pairing_id: string | null; status: string}>(
          "phone-pairing", "GET", undefined, undefined, undefined, {signal, timeoutMs: 4000});
        if (signal.aborted || !dialog.current?.open) return;
        if (result.status === "inactive" || result.pairing_id !== pairingId) {
          setCode("");
          setNotice("This code is no longer active. Generate another to pair.");
          return;
        }
        if (result.status === "paired") {
          dialog.current.close();
          setConfirmed(true);
          return;
        }
      } catch {
        // A temporary connection failure is not evidence of pairing.
      }
      if (!signal.aborted) timer = window.setTimeout(check, 1000);
    }
    timer = window.setTimeout(check, 1000);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [code, pairingId]);

  async function loadPhones() {
    setLoading(true);
    setLoadFailed(false);
    try {
      setPhones(await api<Phone[]>("phone-pairing/phones"));
    } catch {
      setLoadFailed(true);
    } finally { setLoading(false); }
  }

  async function disconnect(phone: Phone) {
    setRemoving(phone.id);
    setNotice("");
    try {
      await api("phone-pairing/phones/" + phone.id, "DELETE");
      setPhones(current => current.filter(item => item.id !== phone.id));
      setNotice(`${phoneLabel(phone)} disconnected.`);
    } catch {
      setNotice("Could not confirm disconnection. Check the updated phone list.");
      await loadPhones();
    } finally { setRemoving(""); }
  }

  async function manage(revoke: boolean) {
    setConfirmed(false);
    setBusy(true);
    setNotice("");
    setCode("");
    try {
      if (revoke) {
        const result = await api<{disconnected: number}>("phone-pairing", "DELETE");
        setPhones([]);
        setLoadFailed(false);
        setNotice(`Disconnected phones: ${result.disconnected}. Pending code cancelled.`);
      } else {
        const result = await api<{pairing_id: string; code: string; expires_in: number; fingerprint?: string; host?: string}>("phone-pairing", "POST", {});
        if (!dialog.current?.open) return;
        setPairingId(result.pairing_id);
        setFingerprint(result.fingerprint || "");
        setHosts([localHost(result.host || "")]);
        setUntil(Date.now() + result.expires_in * 1000);
        setSeconds(result.expires_in);
        setCode(result.code);
      }
    } catch { setNotice("Could not update phone access. Check your desktop session."); }
    finally { setBusy(false); }
  }

  return <>
    <button className="header-icon-btn" title="Pair phone" aria-label="Pair phone"
      disabled={busy || loading || !!removing} onClick={() => {
        void loadPhones();
        dialog.current?.showModal();
        void manage(false);
      }}><Smartphone className="ui-icon"/><span>Pair phone</span></button>
    {confirmed && createPortal(<div className="phone-paired" role="status">
      <CheckCircle size={20} aria-hidden="true"/> Phone paired successfully
    </div>, document.body)}
    <dialog className="pair-phone" ref={dialog} aria-label="Pair phone" onClose={() => {setCode(""); setNotice("");}}>
      <h2>Pair phone</h2>
      <p>Scan with the Hivemind Android app or enter the code manually. Pairing grants owner access for up to one year.</p>
      {code && <div role="status">
        {fingerprint && targets.length > 0 && <QRCodeSVG size={224} marginSize={4} level="M"
          title="Scan to pair this phone" value={["HM1", code, fingerprint, ...targets].join("|")}/>}
        <strong>{code}</strong>Expires in {seconds}s
        {fingerprint ? <details open={targets.length === 0}>
          <summary>Help the phone find this computer</summary>
          <label>Docker host LAN IP <input placeholder="192.168.1.20" value={address}
            onChange={event => setAddress(event.target.value)}/></label>
        </details> : <p>QR pairing needs the mobile HTTPS proxy. Use the code or check Compose.</p>}
      </div>}
      <section className="paired-phones" aria-label="Paired phones">
        <h3>Paired phones</h3>
        {loading ? <p>Loading phones...</p> : loadFailed
          ? <p>Could not load phones. <button onClick={() => void loadPhones()}>Retry</button></p>
          : !phones.length ? <p>No paired phones.</p>
          : <ul>{phones.map(phone => <li key={phone.id}>
              <span>{phoneLabel(phone)}<small>Paired {new Date(phone.paired_at * 1000).toLocaleString()}</small></span>
              <button disabled={busy || !!removing} aria-label={`Disconnect ${phoneLabel(phone)}`}
                onClick={() => setConfirm({kind: "one", phone})}>{removing === phone.id ? "Disconnecting..." : "Disconnect"}</button>
            </li>)}</ul>}
      </section>
      {notice && <p role="status">{notice}</p>}
      <button disabled={busy} className="primary" onClick={() => void manage(false)}>
        {busy ? "Working..." : code ? "Replace code" : "Generate code"}</button>
      <button disabled={busy || loading || !!removing || (!loadFailed && !phones.length && !code)}
        onClick={() => setConfirm({kind: "all"})}>Disconnect all phones</button>
      <button onClick={() => dialog.current?.close()}>Close</button>
    </dialog>
    <ConfirmDialog open={confirm !== null}
      title={confirm?.kind === "one" ? `Disconnect ${phoneLabel(confirm.phone)}?` : "Disconnect all phones?"}
      body={confirm?.kind === "one" ? "It will need to pair again to reconnect."
        : "Every paired phone is signed out and any pending pairing code is cancelled."}
      confirmLabel={confirm?.kind === "one" ? "Disconnect phone" : "Disconnect all phones"}
      danger busy={busy || !!removing}
      onConfirm={() => {
        const next = confirm; setConfirm(null);
        if (next?.kind === "one") void disconnect(next.phone);
        else if (next?.kind === "all") void manage(true);
      }}
      onCancel={() => { if (!busy && !removing) setConfirm(null); }}/>
  </>;
}
