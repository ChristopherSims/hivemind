/**
 * Presentational pieces for Workfloor messaging, ported from the approved visual contract
 * sketches/workfloor/28-neon-messaging-comms-clear-outside.html:
 *
 * - CommsBar: the scrollable comms history dock under the floor window plus its CLEAR pill
 *   (positioned just outside the dock by CSS) and the right-click hint tooltip below it.
 * - StationMenu: the right-click context menu for a station (Send message / Open agent /
 *   Copy id, plus admin-only Delete agent with an explicit confirmation step), clamped
 *   into the viewport.
 * - ChatComposer: the honey composer bubble with a single-line input and SEND button.
 * - ChatBubble: an incoming / operator / agent-chat bubble that lands above a station.
 * - CourierPacket: the pixel envelope pill that travels from sender to receiver.
 *
 * Every class name matches the sketch; all styling lives in workfloor-chat.css, scoped
 * under .workfloor[data-wf-theme="neon"] .wf-neon so the short names (.composer, .ctx)
 * never touch the rest of the dashboard.
 */
import React, {useEffect, useLayoutEffect, useRef, useState} from "react";
import "./workfloor-chat.css";
import {
  chatLineParts, chatStamp, normalizeChatText,
  type WorkfloorChatItem,
} from "./workfloor-chat";

const EMPTY_TEXT = "NO MESSAGES YET · RIGHT-CLICK AN AGENT TO SEND ONE";
const HONEY = "var(--wf-honey)";
const NEAR_BOTTOM_PX = 24;
const FRESH_MS = 1200;
const FLASH_MS = 1400;

/* =====================================================================================
   CommsBar: comms history dock + CLEAR pill + hint tooltip
   ===================================================================================== */

export function CommsBar({items, names, colors, flashKey, onClear}: {
  items: readonly WorkfloorChatItem[];
  names: (agentId: string) => string;
  colors: (agentId: string) => string | undefined;
  flashKey: number;
  onClear: () => void;
}) {
  const linesRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const seenRef = useRef<Set<string>>(new Set());
  const initializedRef = useRef(false);
  const atBottomRef = useRef(true);
  const freshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [away, setAway] = useState(false);
  const [hasNew, setHasNew] = useState(false);
  const [freshIds, setFreshIds] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [flash, setFlash] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (freshTimerRef.current) clearTimeout(freshTimerRef.current);
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    };
  }, []);

  const nearBottom = () => {
    const el = linesRef.current;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
  };

  const handleScroll = () => {
    const el = linesRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    atBottomRef.current = near;
    setAway(current => (current === !near ? current : !near));
    if (near) setHasNew(false);
  };

  const handleJump = () => {
    const el = linesRef.current;
    atBottomRef.current = true;
    setHasNew(false);
    setAway(false);
    if (el) el.scrollTop = el.scrollHeight;
  };

  // Append/follow rules: first non-empty batch is history (no entry animation, pinned to the
  // bottom); later ids are fresh lines. While at the bottom the list follows them; while
  // scrolled up the scroll position stays put and the jump pill flips to NEW MESSAGE.
  useLayoutEffect(() => {
    const el = linesRef.current;
    const ids = items.map(item => item.id);
    if (items.length === 0) {
      seenRef.current = new Set();
      atBottomRef.current = true;
      setAway(false);
      setHasNew(false);
      return;
    }
    const firstBatch = !initializedRef.current;
    if (firstBatch) initializedRef.current = true;
    const known = seenRef.current;
    const added = firstBatch ? ids : ids.filter(id => !known.has(id));
    seenRef.current = new Set(ids);
    if (firstBatch) {
      if (el) el.scrollTop = el.scrollHeight;
      atBottomRef.current = true;
      setAway(false);
      setHasNew(false);
      if (typeof document !== "undefined" && document.fonts?.ready) {
        // Pixel fonts can arrive after first paint and grow the lines; stay pinned if the
        // reader has not scrolled away.
        void document.fonts.ready.then(() => {
          if (!mountedRef.current || !atBottomRef.current) return;
          const node = linesRef.current;
          if (node) node.scrollTop = node.scrollHeight;
        });
      }
      return;
    }
    if (added.length === 0) return;
    if (freshTimerRef.current) clearTimeout(freshTimerRef.current);
    setFreshIds(current => {
      const next = new Set(current);
      for (const id of added) next.add(id);
      return next;
    });
    freshTimerRef.current = setTimeout(() => {
      if (!mountedRef.current) return;
      freshTimerRef.current = null;
      setFreshIds(new Set<string>());
    }, FRESH_MS);
    if (atBottomRef.current) {
      if (el) el.scrollTop = el.scrollHeight;
      setHasNew(false);
      setAway(false);
    } else {
      setHasNew(true);
      setAway(true);
    }
  }, [items]);

  useEffect(() => {
    if (flashKey <= 0) return;
    setFlash(true);
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => {
      if (!mountedRef.current) return;
      flashTimerRef.current = null;
      setFlash(false);
    }, FLASH_MS);
    return () => {
      if (flashTimerRef.current) {
        clearTimeout(flashTimerRef.current);
        flashTimerRef.current = null;
      }
    };
  }, [flashKey]);

  const jumpIsNew = away && hasNew;

  return (
    <>
      <footer className={`comms-dock${flash ? " flash" : ""}`} data-testid="wf-comms-bar"
        aria-label="Agent comms log">
        <div className="cd-scroll">
          <div ref={linesRef} className="cd-lines" tabIndex={0}
            aria-label="Message history, scrollable" aria-live="polite" onScroll={handleScroll}>
            {items.length === 0 ? (
              <div className="cd-empty">{EMPTY_TEXT}</div>
            ) : items.map((item, index) => {
              const parts = chatLineParts(item, names);
              const latest = index === items.length - 1;
              const fresh = freshIds.has(item.id);
              const dot = item.kind === "operator" ? HONEY : (colors(item.from) ?? HONEY);
              const fromLabel = parts.fromLabel.toUpperCase();
              const toLabel = parts.toLabel.toUpperCase();
              return (
                <div key={item.id}
                  className={`cd-line${latest ? " latest" : ""}${fresh ? " new" : ""}`}>
                  <i className="tdot" aria-hidden="true" style={{background: dot}} />
                  <span className="fromto">
                    {fromLabel}
                    {item.kind === "agent_chat" ? (
                      <><span className="sep"> · </span>{toLabel}</>
                    ) : (
                      <><span className="arr">→</span>{toLabel}</>
                    )}
                  </span>
                  <span className="msg">{`\u201C${parts.text}\u201D`}</span>
                  <span className="stamp">{chatStamp(item.created_at)}</span>
                </div>
              );
            })}
          </div>
          <button type="button" className={`cd-jump${jumpIsNew ? " new" : ""}`}
            hidden={!away} onClick={handleJump}>
            {jumpIsNew ? "↓ NEW MESSAGE" : "↓ LATEST"}
          </button>
        </div>
        <button type="button" className="cd-clear" onClick={onClear}>CLEAR</button>
      </footer>
      <div className="comms-tip" role="note"
        title="right-click an agent to send · scroll for history">
        right-click an agent to send · scroll for history
      </div>
    </>
  );
}

/* =====================================================================================
   StationMenu: right-click context menu, clamped into the viewport
   ===================================================================================== */

export function StationMenu({x, y, name, onSend, onOpen, onCopy, onClose, canDelete = false, onDelete}: {
  x: number;
  y: number;
  name: string;
  onSend: () => void;
  onOpen: () => void;
  onCopy: () => void;
  onClose: () => void;
  /** Admin-only destructive action: shows DELETE AGENT with an inline confirmation step. */
  canDelete?: boolean;
  /** Performs the delete; rejects with an Error whose message is shown non-blockingly. */
  onDelete?: () => Promise<"deleted" | "pending">;
}) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const firstRef = useRef<HTMLButtonElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closingRef = useRef(false);
  const busyRef = useRef(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  busyRef.current = busy;
  const [pos, setPos] = useState(() => {
    const width = typeof window === "undefined" ? 1280 : window.innerWidth;
    const height = typeof window === "undefined" ? 800 : window.innerHeight;
    return {
      left: Math.max(8, Math.min(x, width - 212 - 8)),
      top: Math.max(8, Math.min(y, height - 150 - 8)),
    };
  });

  // Measured clamp: the estimate above keeps the first paint on-screen; the layout effect
  // then fits the real menu box with an 8px viewport margin.
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const width = window.innerWidth;
    const height = window.innerHeight;
    const menuWidth = el.offsetWidth || 212;
    const menuHeight = el.offsetHeight || 150;
    const left = Math.max(8, Math.min(x, width - menuWidth - 8));
    const top = Math.max(8, Math.min(y, height - menuHeight - 8));
    setPos(current => (current.left === left && current.top === top ? current : {left, top}));
  }, [x, y, confirming, error, busy]);

  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
    else firstRef.current?.focus();
  }, [confirming]);

  useEffect(() => {
    const close = () => {
      if (closingRef.current || busyRef.current) return;
      closingRef.current = true;
      onCloseRef.current();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    };
    const onOutside = (event: Event) => {
      const el = menuRef.current;
      if (!el) return;
      const target = event.target;
      if (target instanceof Node && el.contains(target)) return;
      close();
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onOutside, true);
    document.addEventListener("click", onOutside, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onOutside, true);
      document.removeEventListener("click", onOutside, true);
    };
  }, []);

  const cancelDelete = () => {
    if (busy) return;
    setError(null);
    setConfirming(false);
  };

  const confirmDelete = async () => {
    if (!onDelete || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await onDelete();
      closingRef.current = true;
      onCloseRef.current();
    } catch (cause) {
      const raw = cause instanceof Error ? cause.message : String(cause ?? "");
      const message = raw.length > 160 ? `${raw.slice(0, 157)}...` : raw;
      setError(message || "Delete failed");
      setBusy(false);
      busyRef.current = false;
    }
  };

  const showDelete = canDelete && typeof onDelete === "function";

  return (
    <div ref={menuRef} className="ctx" role="menu" aria-label={`Actions for ${name}`}
      data-testid="wf-station-menu" style={{left: pos.left, top: pos.top}}>
      <div className="chead">{name.toUpperCase()}</div>
      {confirming && showDelete ? (
        <>
          <div className="cdelete-note">DELETE AGENT · REMOVES ITS ACCESS</div>
          <button ref={cancelRef} type="button" role="menuitem" data-act="delete-cancel"
            disabled={busy} onClick={cancelDelete}>
            CANCEL<span className="k">ESC</span>
          </button>
          <button type="button" role="menuitem" data-act="delete-confirm" className="danger"
            disabled={busy} onClick={() => { void confirmDelete(); }}>
            {busy ? "DELETING…" : `CONFIRM DELETE ${name.toUpperCase()}`}
          </button>
          {error ? <p className="cerror" role="alert">{error}</p> : null}
        </>
      ) : (
        <>
          <button ref={firstRef} type="button" role="menuitem" data-act="message" onClick={onSend}>
            SEND MESSAGE…<span className="k">↵</span>
          </button>
          <button type="button" role="menuitem" data-act="open" onClick={onOpen}>
            OPEN AGENT<span className="k">O</span>
          </button>
          <button type="button" role="menuitem" data-act="copy" onClick={onCopy}>
            COPY ID<span className="k">C</span>
          </button>
          {showDelete && (
            <button type="button" role="menuitem" data-act="delete" className="danger"
              onClick={() => { setError(null); setConfirming(true); }}>
              DELETE AGENT<span className="k">⌫</span>
            </button>
          )}
        </>
      )}
    </div>
  );
}

/* =====================================================================================
   ChatComposer: honey composer bubble anchored beside a station
   ===================================================================================== */

export function ChatComposer({toName, color, value, onChange, onSend, onClose, busy, error, style}: {
  toName: string;
  color?: string;
  value: string;
  onChange: (text: string) => void;
  onSend: () => void;
  onClose: () => void;
  busy?: boolean;
  error?: string | null;
  style?: React.CSSProperties;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const canSend = !busy && normalizeChatText(value).length > 0;

  useEffect(() => {
    // preventScroll: the composer is anchored inside the floor; focusing it must not scroll
    // the Workfloor section (a scroll closes the composer again).
    inputRef.current?.focus({preventScroll: true});
  }, []);

  return (
    <div className="composer" data-testid="wf-chat-composer" role="dialog"
      aria-label={`Message ${toName}`} style={style}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        } else if (event.key === "Enter" && event.target === inputRef.current) {
          event.preventDefault();
          if (canSend) onSend();
        }
      }}>
      <div className="cto">
        <i style={color ? {background: color} : undefined} aria-hidden="true" />
        MESSAGE TO {toName.toUpperCase()}
      </div>
      <div className="crow">
        <input ref={inputRef} type="text" aria-label="Message text" maxLength={280}
          placeholder="Type a one-line message…" value={value}
          onChange={event => onChange(event.target.value)} />
        <button type="button" className="csend" disabled={!canSend}
          onClick={() => { if (canSend) onSend(); }}>SEND</button>
      </div>
      <div className="chint">ENTER SENDS · ESC CANCELS</div>
      {error ? <p className="cerror" role="alert">{error}</p> : null}
    </div>
  );
}

/* =====================================================================================
   ChatBubble + CourierPacket: FX layer children
   ===================================================================================== */

export function ChatBubble({variant, tag, text, color, style}: {
  variant: "incoming" | "you" | "chat";
  tag: string;
  text: string;
  color?: string;
  style?: React.CSSProperties;
}) {
  const variantClass = variant === "you" ? " you" : variant === "chat" ? " chat" : "";
  const merged = {...style, ...(color ? {"--pc": color} : {})} as React.CSSProperties;
  return (
    <div className={`fx-inc${variantClass}`} role="status" style={merged}>
      <span className="ifrom">
        <i style={color ? {background: color} : undefined} aria-hidden="true" />
        {tag}
      </span>
      <span className="itext">{text}</span>
    </div>
  );
}

const ENVELOPE_ROWS = [
  "##########",
  "#kkkkkkkk#",
  "#k#kkkk#k#",
  "#kk#kk#kk#",
  "#kkk##kkk#",
  "#kkkkkkkk#",
  "##########",
];
const ENVELOPE_PALETTE: Record<string, string> = {"#": "#05070f", k: "#f2cc8f"};

function envelopeRects(): {x: number; y: number; w: number; fill: string}[] {
  const rects: {x: number; y: number; w: number; fill: string}[] = [];
  for (let y = 0; y < ENVELOPE_ROWS.length; y += 1) {
    const row = ENVELOPE_ROWS[y];
    let x = 0;
    while (x < row.length) {
      const ch = row[x];
      let w = 1;
      while (x + w < row.length && row[x + w] === ch) w += 1;
      rects.push({x, y, w, fill: ENVELOPE_PALETTE[ch] ?? "#ff00ff"});
      x += w;
    }
  }
  return rects;
}

const ENVELOPE_RECTS = envelopeRects();

export function CourierPacket({fromLabel, toLabel, style}: {
  fromLabel: string;
  toLabel: string;
  style?: React.CSSProperties;
}) {
  return (
    <div className="fx-packet" aria-hidden="true" style={style}>
      <svg className="pxenv" viewBox="0 0 10 7" shapeRendering="crispEdges"
        aria-hidden="true" focusable="false">
        {ENVELOPE_RECTS.map((rect, index) => (
          <rect key={index} x={rect.x} y={rect.y} width={rect.w} height="1" fill={rect.fill} />
        ))}
      </svg>
      <span className="pkv">{fromLabel} → {toLabel}</span>
    </div>
  );
}
