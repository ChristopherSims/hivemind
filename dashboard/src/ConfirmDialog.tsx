import React, {useEffect, useId, useRef} from "react";
import "./confirm-dialog.css";

export type ConfirmDialogProps = {
  open: boolean;
  title: string;
  body?: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  /** Element that receives focus after close; defaults to whatever was focused on open. */
  returnFocusTo?: HTMLElement | null;
  onConfirm: () => void;
  onCancel: () => void;
};

export function ConfirmDialog({open, title, body, confirmLabel, cancelLabel = "Cancel",
  danger = false, busy = false, returnFocusTo, onConfirm, onCancel}: ConfirmDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open && !node.open) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      node.showModal();
      requestAnimationFrame(() => cancelButton.current?.focus());
    } else if (!open && node.open) {
      node.close();
      const target = returnFocusTo ?? opener.current;
      requestAnimationFrame(() => { if (target?.isConnected) target.focus(); });
    }
  }, [open, returnFocusTo]);

  return <dialog ref={dialog} className="confirm-dialog" aria-modal="true"
    aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!busy) onCancel(); }}>
    <h2 id={titleId}>{title}</h2>
    {body && <p className="confirm-dialog-body">{body}</p>}
    <div className="confirm-dialog-actions">
      <button type="button" ref={cancelButton} disabled={busy} onClick={onCancel}>{cancelLabel}</button>
      <button type="button" className={danger ? "danger-button" : "primary"} disabled={busy}
        onClick={onConfirm}>{busy ? "Working..." : confirmLabel}</button>
    </div>
  </dialog>;
}
