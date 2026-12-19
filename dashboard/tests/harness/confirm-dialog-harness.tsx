/*
 * Browser harness for ConfirmDialog accessible names.
 *
 * Two dialogs are mounted at once, mirroring the real shell where PairPhone keeps a closed
 * ConfirmDialog in the header before any view-level dialog. Each dialog must resolve its own
 * title, so a fixed heading id is a bug.
 */
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {ConfirmDialog} from "../../src/ConfirmDialog";

function Harness() {
  const [open, setOpen] = useState(false);
  return <div>
    <ConfirmDialog open={false} title="Disconnect all phones?" body="Header dialog stays mounted."
      confirmLabel="Disconnect" onConfirm={() => {}} onCancel={() => {}} />
    <button type="button" onClick={() => setOpen(true)}>Open target dialog</button>
    <ConfirmDialog open={open} title="Delete timer" body="Delete this timer?"
      confirmLabel="Delete timer" danger onConfirm={() => setOpen(false)} onCancel={() => setOpen(false)} />
  </div>;
}

createRoot(document.getElementById("root")!).render(<Harness />);
