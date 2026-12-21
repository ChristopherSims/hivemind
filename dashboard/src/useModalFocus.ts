/**
 * Modal focus management for the Workfloor overlays (live view and screens wall).
 *
 * While the dialog is mounted it:
 *  - marks every sibling branch around the dialog as inert + aria-hidden so Tab
 *    and assistive tech cannot reach the dimmed floor, header or dock behind it,
 *  - moves focus into the dialog (initialFocusRef or the first focusable control),
 *  - traps Tab / Shift+Tab inside the dialog,
 *  - closes on Escape, and
 *  - restores the original inert/aria-hidden state and returns focus to the
 *    invoking control (or a caller-supplied fallback) on unmount.
 */
import {useEffect, useRef, type RefObject} from "react";

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

function focusableIn(dialog: HTMLElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(element =>
    element.getAttribute("aria-hidden") !== "true"
    && (element.offsetWidth > 0 || element.offsetHeight > 0 || element === document.activeElement));
}

type SavedInert = {element: Element; inert: boolean; ariaHidden: string | null};

/**
 * Mark every sibling branch around `dialog` (up to <body>) inert/aria-hidden.
 * Elements carrying `data-wf-modal` stay live so stacked overlays keep working.
 */
function inertBackground(dialog: HTMLElement): () => void {
  const saved: SavedInert[] = [];
  let node: Element | null = dialog;
  while (node && node !== document.body) {
    const parent: Element | null = node.parentElement;
    if (!parent) break;
    for (const sibling of Array.from(parent.children)) {
      if (sibling === node || sibling.hasAttribute("data-wf-modal")) continue;
      const element = sibling as HTMLElement;
      saved.push({element: sibling, inert: Boolean(element.inert),
        ariaHidden: sibling.getAttribute("aria-hidden")});
      element.inert = true;
      sibling.setAttribute("aria-hidden", "true");
    }
    node = parent;
  }
  return () => {
    for (const entry of saved) {
      (entry.element as HTMLElement).inert = entry.inert;
      if (entry.ariaHidden === null) entry.element.removeAttribute("aria-hidden");
      else entry.element.setAttribute("aria-hidden", entry.ariaHidden);
    }
  };
}

export type ModalFocusOptions = {
  /** Control focused when the dialog opens; defaults to the first focusable one. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Fallback focus target when the original invoker is no longer in the document. */
  returnFocus?: () => HTMLElement | null;
};

export function useModalFocus(dialogRef: RefObject<HTMLElement | null>, onClose: () => void,
  options: ModalFocusOptions = {}): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const initialRef = useRef(options.initialFocusRef);
  initialRef.current = options.initialFocusRef;
  const returnRef = useRef(options.returnFocus);
  returnRef.current = options.returnFocus;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const active = document.activeElement;
    const invoker = active instanceof HTMLElement && active !== document.body
      && active !== document.documentElement ? active : null;
    const restore = inertBackground(dialog);
    const initial = initialRef.current?.current ?? focusableIn(dialog)[0] ?? dialog;
    initial.focus({preventScroll: true});

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusableIn(dialog);
      if (items.length === 0) {
        event.preventDefault();
        dialog.focus({preventScroll: true});
        return;
      }
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const index = active ? items.indexOf(active) : -1;
      if (index === -1) {
        event.preventDefault();
        (event.shiftKey ? items[items.length - 1] : items[0]).focus({preventScroll: true});
      } else if (event.shiftKey && index === 0) {
        event.preventDefault();
        items[items.length - 1].focus({preventScroll: true});
      } else if (!event.shiftKey && index === items.length - 1) {
        event.preventDefault();
        items[0].focus({preventScroll: true});
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      restore();
      // Defer focus restore one frame: if closing the dialog also opened something
      // else (a wall tile opening the station panel), that surface keeps focus.
      window.requestAnimationFrame(() => {
        const active = document.activeElement;
        const lost = !active || active === document.body || !document.contains(active);
        if (!lost) return;
        const fallback = returnRef.current?.() ?? null;
        if (invoker && invoker !== document.body && document.contains(invoker)) {
          invoker.focus({preventScroll: true});
        } else if (fallback && fallback !== document.body) {
          fallback.focus({preventScroll: true});
        }
      });
    };
    // Focus restoration and inert cleanup run on unmount; refs keep the latest callbacks.
  }, []);
}
