/**
 * Presentational pieces for Workfloor messaging, ported from the approved visual contract
 * sketches/workfloor/28-neon-messaging-comms-clear-outside.html:
 *
 * - CommsBar: the scrollable comms history dock under the floor window plus its CLEAR pill
 *   (positioned just outside the dock by CSS) and the right-click hint tooltip below it.
 * - StationMenu: the right-click context menu for a station (Send message / Open agent /
 *   Live screen / Copy id, plus admin-only Delete agent with an explicit confirmation
 *   step), clamped into the viewport.
 * - ChatComposer: the honey composer bubble with a single-line input and SEND button.
 * - ChatBubble: an incoming / operator / agent-chat bubble that lands above a station.
 * - CourierPacket: the pixel envelope pill that travels from sender to receiver.
 *
 * Every class name matches the sketch; all styling lives in workfloor-chat.css, scoped
 * under .workfloor[data-wf-theme="neon"] .wf-neon so the short names (.composer, .ctx)
 * never touch the rest of the dashboard.
 */
import React, {useEffect, useLayoutEffect, useRef, useState} from "react";
import {MentionComposer, type MentionSelection} from "./MentionComposer";
import {ComposerAttach} from "./ComposerAttach";
import {SegmentList} from "./SegmentList";
import {imageUrl, type ChatFile, type ChatImage} from "./chat-images";
import type {ChatMediaRecord} from "./ChatMediaAttach";
import {ConfirmDialog} from "./ConfirmDialog";
import "./workfloor-chat.css";
import {
  chatLineParts, chatStamp, commsHint, emptyCommsText, mentionLabels, normalizeChatText,
  type WorkfloorAttachment, type WorkfloorChatItem,
} from "./workfloor-chat";

const HONEY = "var(--wf-honey)";
const NEAR_BOTTOM_PX = 24;
const FRESH_MS = 1200;
const FLASH_MS = 1400;

/** Shared state/handlers for the composer `+` attachment controls on the Workfloor. */
export type WorkfloorAttachmentDraft = {
  images: ChatImage[];
  files: ChatFile[];
  clips: ChatMediaRecord[];
  onImage: (image: ChatImage) => void;
  onImageRemove: (imageId: string) => void;
  onFile: (file: ChatFile) => void;
  onFileRemove: (fileId: string) => void;
  onClip: (clip: ChatMediaRecord) => void;
  onClipRemove: (mediaId: string) => void;
  onError?: (message: string) => void;
};

/** Compact pending-attachment chips for the neon composer and honey bubble. */
export function WorkfloorAttachmentChips({images, files, clips, disabled = false,
  onRemoveImage, onRemoveFile, onRemoveClip}: {
  images: readonly ChatImage[];
  files: readonly ChatFile[];
  clips: readonly ChatMediaRecord[];
  disabled?: boolean;
  onRemoveImage: (imageId: string) => void;
  onRemoveFile: (fileId: string) => void;
  onRemoveClip: (mediaId: string) => void;
}) {
  if (images.length === 0 && files.length === 0 && clips.length === 0) return null;
  return (
    <div className="wf-attach-chips" data-testid="wf-attach-chips" aria-label="Pending attachments">
      {images.map(image => (
        <span key={`image:${image.id}`} className="wf-attach-chip"
          data-testid="chat-image-pending" data-image-id={image.id}>
          <img src={imageUrl(image.id)} alt="" width={22} height={22} />
          <span className="wf-attach-name">
            {image.alt_text || `${image.media_type.replace("image/", "").toUpperCase()} image`}
          </span>
          <button type="button" className="wf-attach-x" disabled={disabled}
            aria-label={`Remove attached image ${image.alt_text || image.id}`}
            onClick={() => onRemoveImage(image.id)}>×</button>
        </span>
      ))}
      {files.map(file => (
        <span key={`file:${file.id}`} className="wf-attach-chip"
          data-testid="chat-file-pending" data-file-id={file.id}>
          <span className="wf-attach-kind">FILE</span>
          <span className="wf-attach-name">{file.filename}</span>
          <button type="button" className="wf-attach-x" disabled={disabled}
            aria-label={`Remove attached file ${file.filename}`}
            onClick={() => onRemoveFile(file.id)}>×</button>
        </span>
      ))}
      {clips.map(clip => (
        <span key={`media:${clip.id}`} className="wf-attach-chip"
          data-testid="chat-media-pending" data-media-id={clip.id}>
          <span className="wf-attach-kind">CLIP</span>
          <span className="wf-attach-name">{clip.filename}</span>
          <button type="button" className="wf-attach-x" disabled={disabled}
            aria-label={`Remove attached clip ${clip.filename}`}
            onClick={() => onRemoveClip(clip.id)}>×</button>
        </span>
      ))}
    </div>
  );
}

/* =====================================================================================
   CommsBar: comms history dock + CLEAR pill + hint tooltip
   ===================================================================================== */

export function CommsBar({items, names, colors, flashKey, onClear, reply, filtered, size}: {
  items: readonly WorkfloorChatItem[];
  names: (agentId: string) => string;
  colors: (agentId: string) => string | undefined;
  size?: string;
  reply?: (item: WorkfloorChatItem) => void;
  filtered?: boolean;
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
  const [coarse] = useState(() => typeof window !== "undefined"
    && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches);
  const [confirmClear, setConfirmClear] = useState(false);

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

  // Row wrapping changes with the dock size. Keep readers at the end pinned.
  useLayoutEffect(() => {
    const node = linesRef.current;
    if (!node) return;
    const pin = () => {
      if (atBottomRef.current) node.scrollTop = node.scrollHeight;
    };
    pin();
    const observer = new ResizeObserver(pin);
    observer.observe(node);
    return () => observer.disconnect();
  }, [size]);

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
              <div className="cd-empty">{filtered ? "No matching messages" : reply ? "No messages yet" : emptyCommsText(coarse)}</div>
            ) : items.map((item, index) => {
              const parts = chatLineParts(item, names);
              const latest = index === items.length - 1;
              const fresh = freshIds.has(item.id);
              const dot = item.kind === "operator" ? HONEY : (colors(item.from) ?? HONEY);
              const fromLabel = parts.fromLabel.toUpperCase();
              const toLabel = parts.toLabel.toUpperCase();
              const mentions = mentionLabels(item.mentions, names);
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
                  {mentions.length > 0 && (
                    <span className="mentions" aria-label="Mentions">
                      {mentions.map(label => (
                        <span key={label} className="mn">{label.toUpperCase()}</span>
                      ))}
                    </span>
                  )}
                  {parts.text.length > 0 ? (
                    <span className="msg">{`\u201C${parts.text}\u201D`}</span>
                  ) : (item.attachments?.length ?? 0) > 0 ? (
                    <span className="msg attach-only">(attachment)</span>
                  ) : (
                    <span className="msg">{`\u201C\u201D`}</span>
                  )}
                  {(item.attachments?.length ?? 0) > 0 && (
                    <span className="wf-attachments" aria-label="Attachments">
                      <SegmentList segments={item.attachments} />
                    </span>
                  )}
                  <span className="stamp">{chatStamp(item.created_at)}</span>
                  {item.demo === true && <span className="wf-demo" data-testid="wf-demo">DEMO</span>}
                  {reply && <button className="wf-reply" onClick={() => reply(item)}>Reply</button>}
                </div>
              );
            })}
          </div>
          <button type="button" className={`cd-jump${jumpIsNew ? " new" : ""}`}
            hidden={!away} onClick={handleJump}>
            {jumpIsNew ? "↓ NEW MESSAGE" : "↓ LATEST"}
          </button>
        </div>
        <button type="button" className="cd-clear" aria-label="Clear local history"
          onClick={() => setConfirmClear(true)}>CLEAR</button>
      </footer>
      <div className="comms-tip" role="note" title={commsHint(coarse)}>{commsHint(coarse)}</div>
      <ConfirmDialog open={confirmClear} title="Clear history on this device?"
        body="The floor keeps its messages; this only clears the dock on this device."
        confirmLabel="Clear history" danger
        onConfirm={() => { setConfirmClear(false); onClear(); }}
        onCancel={() => setConfirmClear(false)}/>
    </>
  );
}

/* =====================================================================================
   StationMenu: right-click context menu, clamped into the viewport
   ===================================================================================== */

export function StationMenu({x, y, name, onSend, onOpen, onScreen, onCopy, onClose, canDelete = false, onDelete}: {
  x: number;
  y: number;
  name: string;
  onSend: () => void;
  onOpen: () => void;
  /** Opens the live screen view overlay for this station's agent. */
  onScreen: () => void;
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
    // Keep opening the menu from scrolling the contained .workfloor section: that scroll
    // fires the host's scroll listener, which would close the menu it just opened.
    if (confirming) cancelRef.current?.focus({preventScroll: true});
    else firstRef.current?.focus({preventScroll: true});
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
          <button type="button" role="menuitem" data-act="screen" onClick={onScreen}>
            LIVE SCREEN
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

export function ChatComposer({toName, color, value, onChange, onSend, onClose, busy, error, style,
  project, attachments}: {
  toName: string;
  color?: string;
  value: string;
  onChange: (text: string) => void;
  onSend: () => void;
  onClose: () => void;
  busy?: boolean;
  error?: string | null;
  style?: React.CSSProperties;
  /** Project id for uploading the `+` attachment controls. */
  project?: string;
  /** Pending attachments and upload handlers; omit to render a text-only composer. */
  attachments?: WorkfloorAttachmentDraft;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pendingCount = (attachments?.images.length ?? 0)
    + (attachments?.files.length ?? 0) + (attachments?.clips.length ?? 0);
  const canSend = !busy && (normalizeChatText(value).length > 0 || pendingCount > 0);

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
          // The attachment menu owns Escape while it is open; do not close the bubble too.
          if (event.currentTarget.querySelector(".composer-attach-menu")) return;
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
        {attachments && (
          // Pending chips are drawn by WorkfloorAttachmentChips below; keep the shared
          // controls' own lists empty so the single-row composer never grows a second list.
          <ComposerAttach project={project ?? ""} disabled={busy}
            images={[]} files={[]} clips={[]}
            onImage={attachments.onImage} onImageRemove={attachments.onImageRemove}
            onFile={attachments.onFile} onFileRemove={attachments.onFileRemove}
            onClip={attachments.onClip} onClipRemove={attachments.onClipRemove}
            onError={attachments.onError}/>
        )}
        <input ref={inputRef} type="text" aria-label="Message text" maxLength={280}
          placeholder="Type a one-line message…" value={value} disabled={busy}
          onChange={event => onChange(event.target.value)} />
        <button type="button" className="csend" disabled={!canSend}
          onClick={() => { if (canSend) onSend(); }}>SEND</button>
      </div>
      {attachments && (
        <WorkfloorAttachmentChips images={attachments.images} files={attachments.files}
          clips={attachments.clips} disabled={busy}
          onRemoveImage={attachments.onImageRemove} onRemoveFile={attachments.onFileRemove}
          onRemoveClip={attachments.onClipRemove}/>
      )}
      <div className="chint">ENTER SENDS · ESC CANCELS</div>
      {error ? <p className="cerror" role="alert">{error}</p> : null}
    </div>
  );
}

/* =====================================================================================
   WorkfloorDockComposer: persistent in-window composer below the comms dock
   ===================================================================================== */

export type WorkfloorDockComposerProps = {
  project: string;
  permissionKey?: string;
  value: string;
  onChange: (text: string) => void;
  /** Selected mention chips in selection order; the first one is the message target. */
  mentions: MentionSelection[];
  onMention: (agent: MentionSelection) => void;
  onRemoveMention: (agentId: string) => void;
  onSend: () => void;
  busy?: boolean;
  error?: string | null;
  disabled?: boolean;
  /** True when attachments make an otherwise empty text draft sendable. */
  hasAttachments?: boolean;
  /** Resolves an agent's card colour for chip styling (falls back to base_color_token). */
  colorOf?: (agentId: string) => string | undefined;
  /** Slot rendered before the text field, for a future attach button. */
  leading?: React.ReactNode;
  /** Slot rendered under the input row, for a future attachment chips row. */
  below?: React.ReactNode;
};

export function WorkfloorDockComposer({
  project, permissionKey, value, onChange, mentions, onMention, onRemoveMention,
  onSend, busy = false, error, disabled = false, hasAttachments = false, colorOf,
  leading, below,
}: WorkfloorDockComposerProps) {
  const canSend = !busy && !disabled
    && (hasAttachments || normalizeChatText(value).length > 0);
  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter") return;
    const target = event.target;
    if (!(target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement)) return;
    // MentionComposer stops propagation while its option list is open, so Enter there
    // selects a mention; otherwise Enter sends the single-line message.
    event.preventDefault();
    if (canSend) onSend();
  };
  return (
    <div className={`wf-dock-composer${busy ? " busy" : ""}`} data-testid="wf-dock-composer"
      role="group" aria-label="Workfloor message composer"
      data-busy={busy ? "true" : undefined} onKeyDown={handleKeyDown}>
      <div className="wfd-head">
        <span className="wfd-label">MESSAGE FLOOR</span>
        {error ? <p className="cerror wfd-error" role="alert">{error}</p> : null}
      </div>
      {mentions.length > 0 && (
        <div className="wfd-chips" aria-label="Mentioned agents">
          {mentions.map(agent => {
            const token = agent.base_color_token;
            const color = colorOf?.(agent.id)
              ?? (token && /^[a-z0-9_-]+$/i.test(token) ? `var(--agent-${token})` : undefined);
            return (
              <button key={agent.id} type="button" className="wfd-chip"
                data-testid="wf-dock-mention-chip" data-agent-id={agent.id}
                style={color ? {"--wfd-chip": color} as React.CSSProperties : undefined}
                aria-label={`Remove mention ${agent.display_name}`}
                disabled={busy}
                onClick={() => onRemoveMention(agent.id)}>
                <span className="wfd-chip-name">@{agent.display_name}</span>
                <span className="wfd-chip-x" aria-hidden="true">×</span>
              </button>
            );
          })}
        </div>
      )}
      <div className="wfd-row">
        {leading}
        <div className="wfd-field">
          <MentionComposer
            value={value} onChange={onChange} onMention={onMention}
            project={project} permissionKey={permissionKey}
            disabled={disabled || busy}
            placeholder="Message or @mention"
            ariaLabel="Workfloor message" maxLength={280}
            selections={mentions} showUnresolvedWarning={false} />
        </div>
        <button type="button" className="csend wfd-send" disabled={!canSend}
          aria-busy={busy ? "true" : undefined}
          onClick={() => { if (canSend) onSend(); }}>SEND</button>
      </div>
      {below}
      <div className="wfd-hint">ENTER SENDS · TYPE @ TO MENTION AN AGENT</div>
    </div>
  );
}

/* =====================================================================================
   ChatBubble + CourierPacket: FX layer children
   ===================================================================================== */

export function ChatBubble({variant, tag, text, color, style, attachments, expand}: {
  expand?: () => void;
  variant: "incoming" | "you" | "chat";
  tag: string;
  text: string;
  color?: string;
  style?: React.CSSProperties;
  attachments?: readonly WorkfloorAttachment[];
}) {
  const variantClass = variant === "you" ? " you" : variant === "chat" ? " chat" : "";
  const merged = {...style, ...(color ? {"--pc": color} : {})} as React.CSSProperties;
  const hasAttachments = Array.isArray(attachments) && attachments.length > 0;
  return (
    <div className={`fx-inc${variantClass}`} role="status" style={merged}>
      <span className="ifrom">
        <i style={color ? {background: color} : undefined} aria-hidden="true" />
        {tag}
      </span>
      {expand ? <button className="itext" onClick={expand} title="Open in comms">{text || "View attachments"}</button>
        : text.length > 0 && <span className="itext">{text}</span>}
      {hasAttachments && (
        <span className="wf-attachments iatt" aria-label="Attachments">
          <SegmentList segments={attachments} />
        </span>
      )}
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

export function CourierPacket({fromLabel, toLabel, style, kind = "courier"}: {
  fromLabel: string;
  toLabel: string;
  style?: React.CSSProperties;
  /** "operator" marks an operator message packet flying from the composer to its target. */
  kind?: "courier" | "operator";
}) {
  return (
    <div className={`fx-packet${kind === "operator" ? " operator" : ""}`}
      data-packet-kind={kind} aria-hidden="true" style={style}>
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
