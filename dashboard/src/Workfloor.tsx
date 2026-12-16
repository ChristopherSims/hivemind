/**
 * Workfloor view: the live agent roster as rooms of state-sorted agent stations.
 *
 * Every number and label comes from the studio projection through the pure workfloor
 * model; the view never shows an unmeasured value as zero. Clicking an agent opens the
 * real agent tab through `onOpenAgent`. The Workfloor is Neon only: the root carries
 * data-wf-theme="neon" and the .wf-neon tree is a faithful port of
 * sketches/workfloor/19-p1-i2-neon.html ("Neon night floor") wired to the real rooms,
 * states, filters, history and freshness -- no demo data.
 *
 * Messaging (sketches/workfloor/28-neon-messaging-comms-clear-outside.html): the message
 * feed polled from `GET /v1/projects/{id}/workfloor-messages` drives quick bubbles, the
 * courier packet arc between stations and the scrollable comms history dock under the
 * legend. Right-click (or Shift+F10 / the context-menu key) on a station opens the action
 * menu; SEND MESSAGE opens the honey composer anchored beside that station and posts
 * through `POST /v1/projects/{id}/workfloor-messages`.
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import "@fontsource/press-start-2p/400.css";
import "@fontsource/vt323/400.css";
import "./workfloor.css";
import {ageLabel} from "./agent-studio";
import {api} from "./api";
import {useStudio} from "./useStudio";
import {fetchWorkfloorHistory} from "./workfloor-history";
import {ChatBubble, ChatComposer, CommsBar, CourierPacket, StationMenu, WorkfloorAttachmentChips, WorkfloorDockComposer} from "./WorkfloorChat";
import {ComposerAttach} from "./ComposerAttach";
import type {MentionSelection} from "./MentionComposer";
import type {ChatFile, ChatImage} from "./chat-images";
import type {ChatMediaRecord} from "./ChatMediaAttach";
import {
  mergeChatHistory, messageTextWithMentions, normalizeChatText, sendWorkfloorOperatorMessage,
  useWorkfloorChatFeed,
  type WorkfloorAttachment, type WorkfloorChatItem,
} from "./workfloor-chat";
import {
  buildRooms, deskSprite, filterMatches, pixelSprite, plateStatus, roomName, spriteRects,
  stateCounts, stateSince, taskElapsed, taskStartAt, windowPlan, ROOM_ORDER,
  NEON_BANG_HEIGHT, NEON_BANG_PAL, NEON_BANG_ROWS, NEON_BANG_WIDTH,
  NEON_PLANT_HEIGHT, NEON_PLANT_L_ROWS, NEON_PLANT_PAL, NEON_PLANT_R_ROWS, NEON_PLANT_WIDTH,
  NEON_WIN_HEIGHT, NEON_WIN_PAL_DIM, NEON_WIN_PAL_LIT, NEON_WIN_ROWS, NEON_WIN_WIDTH,
  PIXEL_DESK_HEIGHT, PIXEL_DESK_WIDTH, PIXEL_SPRITE_HEIGHT, PIXEL_SPRITE_WIDTH, WORKFLOOR_STATES,
  WORKFLOOR_STATE_LABEL,
  type WorkfloorCard, type WorkfloorFilter, type WorkfloorHistoryRow, type WorkfloorRoom,
  type WorkfloorState,
} from "./workfloor-model";
import {animClassName, pickWorkfloorAnim, type WorkfloorAnim} from "./workfloor-anims";

export type WorkfloorProps = {
  project: string;
  role: string;
  refreshVersion?: number;
  permissionKey?: string;
  onError?: (message: string) => void;
  onOpenAgent: (agentId: string) => void;
  /** Poll interval for the workfloor message feed in milliseconds (default 3000). */
  chatPollMs?: number;
  /** When set, the HUD top bar shows an "Overview" link back to the main dashboard. */
  overviewHref?: string;
};

/** State colours from the Neon look (mockup STATE_VAR extended with the fifth real state). */
const NEON_STATE_COLOR: Record<WorkfloorState, string> = {
  working: "var(--n-working)",
  attention: "var(--n-attention)",
  idle: "var(--n-idle)",
  offline: "var(--n-offline)",
  unknown: "var(--n-unknown)",
};

/** Duration the courier packet spends in flight from sender station to receiver. */
const COURIER_MS = 1250;
/** Duration an operator message packet spends in flight from the composer to its target. */
const OPERATOR_FLIGHT_MS = 600;
/** Stagger between couriers when one poll batch carries several agent->agent messages. */
const COURIER_STAGGER_MS = 250;
const BUBBLE_MS: Record<"incoming" | "you" | "chat", number> = {
  incoming: 4200, you: 5200, chat: 4200,
};

type WorkfloorBubble = {
  key: number;
  agentId: string;
  variant: "incoming" | "you" | "chat";
  tag: string;
  text: string;
  color?: string;
  left: number;
  top: number;
  attachments?: WorkfloorAttachment[];
};

type WorkfloorPacket = {
  key: number;
  fromId: string;
  toId: string;
  fromLabel: string;
  toLabel: string;
  x: number;
  y: number;
  rotate?: number;
  scale?: number;
};

function agentStyle(card: WorkfloorCard): React.CSSProperties | undefined {
  const token = card.colorToken;
  if (!token) return undefined;
  if (!/^[a-z0-9_-]+$/i.test(token)) return undefined;
  return {"--wf-agent": `var(--agent-${token})`} as React.CSSProperties;
}

/** Map pending composer uploads to the segment-shaped attachments the message route takes. */
function attachmentSegments(images: readonly ChatImage[], files: readonly ChatFile[],
  clips: readonly ChatMediaRecord[]): WorkfloorAttachment[] {
  const segments: WorkfloorAttachment[] = [];
  for (const image of images) {
    segments.push({kind: "image", image_id: image.id, alt: image.alt_text || undefined});
  }
  for (const file of files) {
    segments.push({kind: "file", file_id: file.id, alt: file.alt_text || file.filename || undefined});
  }
  for (const clip of clips) {
    segments.push({kind: "media", media_id: clip.id, alt: clip.alt_text || clip.filename || undefined});
  }
  return segments;
}

/* =====================================================================================
   NEON THEME -- DOM port of sketches/workfloor/19-p1-i2-neon.html
   ===================================================================================== */

/** Pixel-art SVG from a row map; run-length merged rects exactly like the mockup sprite(). */
function PixelSvg({rows, palette, width, height, className}: {
  rows: readonly string[]; palette: Record<string, string>;
  width: number; height: number; className?: string;
}) {
  return (
    <svg className={className} viewBox={`0 0 ${width} ${height}`} shapeRendering="crispEdges"
      aria-hidden="true" focusable="false">
      {spriteRects(rows, palette).map((rect, index) => (
        <rect key={index} x={rect.x} y={rect.y} width={rect.w} height="1" style={{fill: rect.fill}} />
      ))}
    </svg>
  );
}

/** The 8x8 honeycomb mark from the mockup's HUD. */
function LogoSvg() {
  const cells: React.ReactNode[] = [];
  for (let y = 0; y < 8; y += 1) for (let x = 0; x < 8; x += 1) {
    const dark = ((x === 1 || x === 2 || x === 5 || x === 6) && y >= 1 && y <= 6)
      || ((x >= 1 && x <= 6) && (y === 3 || y === 4));
    cells.push(<rect key={`${x}-${y}`} x={x} y={y} width="1" height="1"
      style={{fill: dark ? "#0b1029" : "#f2cc8f"}} />);
  }
  return <svg viewBox="0 0 8 8" shapeRendering="crispEdges" aria-hidden="true" focusable="false">{cells}</svg>;
}

/** Two-tone pixel speech-bubble tail (mockup TAIL). */
function BubbleTail() {
  return (
    <svg className="tail" viewBox="0 0 12 7" shapeRendering="crispEdges" aria-hidden="true" focusable="false">
      <g className="td">
        <rect x="0" y="0" width="12" height="2" /><rect x="1" y="2" width="10" height="1" />
        <rect x="2" y="3" width="8" height="1" /><rect x="3" y="4" width="6" height="1" />
        <rect x="4" y="5" width="4" height="1" /><rect x="5" y="6" width="2" height="1" />
      </g>
      <g className="tl">
        <rect x="2" y="0" width="8" height="2" /><rect x="3" y="2" width="6" height="1" />
        <rect x="4" y="3" width="4" height="1" /><rect x="5" y="4" width="2" height="1" />
      </g>
    </svg>
  );
}

function NeonBubble({card}: {card: WorkfloorCard}) {
  const text = card.task ?? card.line;
  if (card.state === "working") {
    const pct = card.progressKnown && card.progress !== null
      ? Math.max(0, Math.min(100, card.progress)) : null;
    return (
      <span className="bubble b-work">
        <span className="btask">{text}</span>
        {pct !== null ? (
          <span className="bprog">
            <span className="pbar"><i style={{width: `${pct}%`}} /></span>
            <em>{card.progress}% self-reported</em>
          </span>
        ) : (
          <span className="bnote">Progress unknown</span>
        )}
        <BubbleTail />
      </span>
    );
  }
  if (card.state === "attention") {
    return (
      <span className="bubble b-att">
        <PixelSvg rows={NEON_BANG_ROWS} palette={NEON_BANG_PAL}
          width={NEON_BANG_WIDTH} height={NEON_BANG_HEIGHT} className="bangpx" />
        <span className="btask">{text}</span>
        <BubbleTail />
      </span>
    );
  }
  if (card.state === "idle") {
    return <span className="zzz" aria-hidden="true"><span>z</span><span>z</span><span>Z</span></span>;
  }
  // offline / unknown: empty bubble slot, desaturated station as in the mockup.
  return null;
}

type GhostStation = {
  card: WorkfloorCard;
  anim: WorkfloorAnim;
  sinceAt?: number;
  taskStartedAt?: number | null;
};

type WorkfloorGhost = GhostStation & {id: number; room: string};

/** Respect the OS reduced-motion setting: skip spawn/despawn FX entirely. */
function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function NeonStation({card, dim, sinceAt, taskStartedAt, onOpen, onContextMenu, onMenuKey, fxClass, anim, ghost}: {
  card: WorkfloorCard; dim: boolean; sinceAt?: number; taskStartedAt?: number | null;
  onOpen: () => void;
  onContextMenu: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onMenuKey: (x: number, y: number) => void;
  fxClass?: string;
  anim?: WorkfloorAnim | null;
  ghost?: boolean;
}) {
  const status = plateStatus(card);
  const elapsed = typeof taskStartedAt === "number" ? taskElapsed(taskStartedAt) : null;
  const sinceText = typeof sinceAt === "number" ? ` In state since ${ageLabel(sinceAt)}.` : "";
  const elapsedText = elapsed ? ` On task ${elapsed}.` : "";
  const label = `${card.name}, ${card.roleLabel}: ${WORKFLOOR_STATE_LABEL[card.state]}, `
    + `${status.label}.${elapsedText}${sinceText} ${card.task ?? card.line}`;
  const sprite = pixelSprite(card.id);
  const desk = deskSprite();
  const AnimFx = anim ? anim.Fx : null;
  const classes = ["station"];
  if (dim) classes.push("dim");
  if (ghost) classes.push("wf-ghost");
  if (anim) classes.push(animClassName(anim.meta));
  if (fxClass) classes.push(fxClass);
  return (
    <button type="button" className={classes.join(" ")}
      data-id={card.id} data-state={card.state}
      data-anim={anim ? anim.meta.key : undefined}
      data-ghost={ghost ? "true" : undefined}
      aria-label={ghost ? `Removed agent ${label}` : label}
      aria-hidden={ghost ? true : undefined}
      tabIndex={dim || ghost ? -1 : 0}
      onClick={ghost ? undefined : onOpen}
      onContextMenu={ghost ? event => event.preventDefault() : onContextMenu}
      onKeyDown={ghost ? undefined : event => {
        if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          onMenuKey(rect.left + 16, rect.top + 20);
        }
      }}
      style={agentStyle(card)}>
      <span className="bub-slot"><NeonBubble card={card} /></span>
      <span className="stage">
        <PixelSvg rows={sprite.rows} palette={sprite.palette}
          width={PIXEL_SPRITE_WIDTH} height={PIXEL_SPRITE_HEIGHT} className="pxav" />
        <PixelSvg rows={desk.rows} palette={desk.palette}
          width={PIXEL_DESK_WIDTH} height={PIXEL_DESK_HEIGHT} className="pxdesk" />
        {AnimFx && <AnimFx card={card} />}
      </span>
      <span className="plate">
        <span className="plate-head">
          <i className="dot" aria-hidden="true" style={{background: NEON_STATE_COLOR[card.state]}} />
          <b>{card.name}</b>
          <span className="role">{card.roleLabel.toUpperCase()}</span>
        </span>
        <span className={`plate-status plate-status-${status.kind}`} data-status={status.kind}>
          {(status.kind === "progress" || status.kind === "indeterminate") && (
            <span className={`sbar${status.kind === "indeterminate" ? " indet" : ""}`} aria-hidden="true">
              {status.kind === "progress" && status.progress !== null && (
                <i style={{width: `${status.progress}%`}} />
              )}
              {status.kind === "indeterminate" && <i />}
            </span>
          )}
          <span className="stext">{status.label}</span>
          {elapsed && <span className="ontask">ON TASK {elapsed}</span>}
        </span>
      </span>
    </button>
  );
}

function NeonRoom({room, filter, since, history, onOpenAgent, onStationContext, onStationMenuKey, fxClassFor, addedFx, ghosts}: {
  room: WorkfloorRoom; filter: WorkfloorFilter; since: Record<string, number>;
  history: readonly WorkfloorHistoryRow[];
  onOpenAgent: (agentId: string) => void;
  onStationContext: (agentId: string, event: React.MouseEvent<HTMLButtonElement>) => void;
  onStationMenuKey: (agentId: string, x: number, y: number) => void;
  fxClassFor: (agentId: string) => string | undefined;
  addedFx: Record<string, WorkfloorAnim>;
  ghosts?: readonly GhostStation[];
}) {
  const wins = windowPlan(room.name);
  const matched = room.cards.some(card => filterMatches(card, filter))
    || (ghosts?.length ?? 0) > 0;
  // A crowded room (more than six stations) fans out into three columns like the mockup's
  // big Review/Discovery rooms so one room never towers over the rest of the floor.
  const dense = room.cards.length > 6;
  return (
    <section className={`room${dense ? " dense" : ""}${filter !== "all" && !matched ? " no-match" : ""}`}
      data-zone={room.name} aria-label={`${room.name} room`}>
      <div className="sign">{room.name.toUpperCase()}<span className="sn">{room.cards.length}</span></div>
      {wins.map((win, index) => (
        <span key={`${win.side}-${win.offset}-${index}`} className={`win ${win.lit ? "lit" : "dim"}`}
          style={win.side === "left" ? {left: `${win.offset}px`} : {right: `${win.offset}px`}}
          aria-hidden="true">
          <PixelSvg rows={NEON_WIN_ROWS} palette={win.lit ? NEON_WIN_PAL_LIT : NEON_WIN_PAL_DIM}
            width={NEON_WIN_WIDTH} height={NEON_WIN_HEIGHT} className="pxwin" />
        </span>
      ))}
      <PixelSvg rows={NEON_PLANT_L_ROWS} palette={NEON_PLANT_PAL}
        width={NEON_PLANT_WIDTH} height={NEON_PLANT_HEIGHT} className="pxplant plant l" />
      <PixelSvg rows={NEON_PLANT_R_ROWS} palette={NEON_PLANT_PAL}
        width={NEON_PLANT_WIDTH} height={NEON_PLANT_HEIGHT} className="pxplant plant r" />
      <div className="floor">
        <div className="stations">
          {room.cards.map(card => (
            <NeonStation key={card.id} card={card} dim={!filterMatches(card, filter)}
              sinceAt={since[card.id]}
              taskStartedAt={taskStartAt(history, card.id, card.agent.current_task?.id)}
              onOpen={() => onOpenAgent(card.id)}
              onContextMenu={event => onStationContext(card.id, event)}
              onMenuKey={(x, y) => onStationMenuKey(card.id, x, y)}
              fxClass={fxClassFor(card.id)}
              anim={addedFx[card.id] ?? null} />
          ))}
          {(ghosts ?? []).map(ghost => (
            <NeonStation key={`ghost-${ghost.card.id}`} card={ghost.card} dim={false}
              sinceAt={ghost.sinceAt} taskStartedAt={ghost.taskStartedAt}
              anim={ghost.anim} ghost
              onOpen={() => {}}
              onContextMenu={event => event.preventDefault()}
              onMenuKey={() => {}} />
          ))}
        </div>
      </div>
    </section>
  );
}

export function Workfloor({project, role, refreshVersion = 0, permissionKey = "",
  onError, onOpenAgent, chatPollMs = 3000, overviewHref}: WorkfloorProps) {
  const studio = useStudio({
    project, refreshVersion, permissionKey: JSON.stringify([role, permissionKey]), onError});
  const [filter, setFilter] = useState<WorkfloorFilter>("all");
  const [since, setSince] = useState<Record<string, number>>({});
  const [historyRows, setHistoryRows] = useState<WorkfloorHistoryRow[]>([]);

  /* ----- messaging state: comms dock, menu, composer and FX layer ----- */
  const [dockHistory, setDockHistory] = useState<WorkfloorChatItem[]>([]);
  const [dockFlashKey, setDockFlashKey] = useState(0);
  const [menu, setMenu] = useState<{agentId: string; x: number; y: number} | null>(null);
  const [composer, setComposer] = useState<{agentId: string; left: number; top: number} | null>(null);
  const [composerText, setComposerText] = useState("");
  const [composerBusy, setComposerBusy] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [composerImages, setComposerImages] = useState<ChatImage[]>([]);
  const [composerFiles, setComposerFiles] = useState<ChatFile[]>([]);
  const [composerClips, setComposerClips] = useState<ChatMediaRecord[]>([]);
  /* Persistent dock composer: always-visible floor/agent message input. */
  const [dockText, setDockText] = useState("");
  const [dockMentions, setDockMentions] = useState<MentionSelection[]>([]);
  const [dockBusy, setDockBusy] = useState(false);
  const [dockError, setDockError] = useState<string | null>(null);
  const [dockImages, setDockImages] = useState<ChatImage[]>([]);
  const [dockFiles, setDockFiles] = useState<ChatFile[]>([]);
  const [dockClips, setDockClips] = useState<ChatMediaRecord[]>([]);
  const [packet, setPacket] = useState<WorkfloorPacket | null>(null);
  const [opPacket, setOpPacket] = useState<WorkfloorPacket | null>(null);
  const [bubbles, setBubbles] = useState<WorkfloorBubble[]>([]);
  const [stationFx, setStationFx] = useState<Record<string, string>>({});
  const [addedFx, setAddedFx] = useState<Record<string, WorkfloorAnim>>({});
  const [ghosts, setGhosts] = useState<WorkfloorGhost[]>([]);
  const [notice, setNotice] = useState<{key: number; text: string} | null>(null);

  const sectionRef = useRef<HTMLElement | null>(null);
  const mapRef = useRef<HTMLElement | null>(null);
  /** Feed ids already handled, so a replayed poll never re-fires a bubble or courier. */
  const seenIdsRef = useRef<Set<string>>(new Set());
  const fxTokenRef = useRef<Record<string, number>>({});
  const prevCardsRef = useRef<Map<string, WorkfloorCard> | null>(null);
  const ghostSeqRef = useRef(0);
  const genRef = useRef(0);
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const rafRef = useRef<number | null>(null);
  const opRafRef = useRef<number | null>(null);
  /** Landing for the operator packet currently in flight, so a rapid second send flushes it
   * rather than cancelling it and losing the first message after its id was marked seen. */
  const opLandRef = useRef<(() => void) | null>(null);
  const keyRef = useRef(0);
  const noticeSeqRef = useRef(0);
  const sinceRef = useRef(since);
  sinceRef.current = since;
  const historyRef = useRef(historyRows);
  historyRef.current = historyRows;

  useEffect(() => {
    const controller = new AbortController();
    setSince({});
    setHistoryRows([]);
    fetchWorkfloorHistory(project, controller.signal)
      .then(history => {
        if (!controller.signal.aborted) {
          setSince(stateSince(history.states));
          setHistoryRows(history.states);
        }
      })
      .catch(() => { /* history is an enhancement; failure is silent */ });
    return () => controller.abort();
  }, [project, refreshVersion, permissionKey]);

  const snapshot = studio.snapshot;
  const rooms = useMemo(() => buildRooms(snapshot?.agents ?? []), [snapshot]);
  const counts = useMemo(() => stateCounts(rooms), [rooms]);
  const ghostsByRoom = useMemo(() => {
    const map = new Map<string, GhostStation[]>();
    for (const ghost of ghosts) {
      const list = map.get(ghost.room) ?? [];
      list.push({card: ghost.card, anim: ghost.anim, sinceAt: ghost.sinceAt,
        taskStartedAt: ghost.taskStartedAt});
      map.set(ghost.room, list);
    }
    return map;
  }, [ghosts]);
  // While a removed agent's despawn plays, keep its room on the floor even if the room
  // emptied out, so the ghost station does not flash out of the layout.
  const displayRooms = useMemo(() => {
    const present = new Set(rooms.map(room => room.name));
    const extra: WorkfloorRoom[] = [];
    for (const name of ghostsByRoom.keys()) {
      if (!present.has(name)) extra.push({name, cards: []});
    }
    if (extra.length === 0) return rooms;
    const rank = (name: string) => {
      const index = ROOM_ORDER.indexOf(name);
      return index === -1 ? ROOM_ORDER.length : index;
    };
    return [...rooms, ...extra].sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
  }, [rooms, ghostsByRoom]);
  const total = snapshot?.agents.length ?? 0;
  const toggleFilter = (state: WorkfloorFilter) =>
    setFilter(current => current === state ? "all" : state);
  // The LIVE lamp is lit only while a fresh snapshot is loaded: a read error or a snapshot the
  // server generated more than two minutes ago reads as not-live, never as a healthy heartbeat.
  const fresh = snapshot !== null && !studio.error
    && Date.now() / 1000 - snapshot.generated_at <= 120;

  // Same four phases as before: loading -> error -> loading (no snapshot) -> empty -> ready.
  const phase: "loading" | "error" | "empty" | "ready" = snapshot
    ? (total === 0 ? "empty" : "ready")
    : (studio.loading ? "loading" : studio.error ? "error" : "loading");

  const cardById = useMemo(() => {
    const cards = new Map<string, WorkfloorCard>();
    for (const room of rooms) for (const card of room.cards) cards.set(card.id, card);
    return cards;
  }, [rooms]);
  const cardByIdRef = useRef(cardById);
  cardByIdRef.current = cardById;

  const nameOf = useCallback(
    (agentId: string) => cardByIdRef.current.get(agentId)?.name ?? agentId, []);
  const colorOf = useCallback((agentId: string) => {
    const token = cardByIdRef.current.get(agentId)?.colorToken;
    if (!token || !/^[a-z0-9_-]+$/i.test(token)) return undefined;
    return `var(--agent-${token})`;
  }, []);

  // A project switch or unmount cancels every timer, animation frame and in-flight effect
  // (generation bump) and clears the transient dock/menu/composer/FX state.
  useEffect(() => {
    genRef.current += 1;
    for (const timer of timersRef.current) clearTimeout(timer);
    timersRef.current.clear();
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (opRafRef.current !== null) {
      cancelAnimationFrame(opRafRef.current);
      opRafRef.current = null;
    }
    opLandRef.current = null;
    fxTokenRef.current = {};
    seenIdsRef.current = new Set();
    setDockHistory([]);
    setDockFlashKey(0);
    setBubbles([]);
    setPacket(null);
    setOpPacket(null);
    setStationFx({});
    setAddedFx({});
    setGhosts([]);
    setNotice(null);
    prevCardsRef.current = null;
    setMenu(null);
    setComposer(null);
    setComposerText("");
    setComposerError(null);
    setComposerBusy(false);
    setComposerImages([]);
    setComposerFiles([]);
    setComposerClips([]);
    setDockText("");
    setDockMentions([]);
    setDockError(null);
    setDockBusy(false);
    setDockImages([]);
    setDockFiles([]);
    setDockClips([]);
    return () => {
      genRef.current += 1;
      for (const timer of timersRef.current) clearTimeout(timer);
      timersRef.current.clear();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (opRafRef.current !== null) {
        cancelAnimationFrame(opRafRef.current);
        opRafRef.current = null;
      }
      opLandRef.current = null;
    };
  }, [project]);

  const later = useCallback((fn: () => void, ms: number) => {
    const gen = genRef.current;
    const timer = setTimeout(() => {
      timersRef.current.delete(timer);
      if (gen !== genRef.current) return;
      fn();
    }, ms);
    timersRef.current.add(timer);
    return timer;
  }, []);

  const showNotice = useCallback((text: string) => {
    const key = noticeSeqRef.current + 1;
    noticeSeqRef.current = key;
    setNotice({key, text});
    later(() => {
      setNotice(current => (current && current.key === key ? null : current));
    }, 5000);
  }, [later]);

  /**
   * Admin-only station delete: read the current revision, call the canonical admin
   * DELETE route, show the outcome non-blockingly and refresh the roster so a removed
   * agent leaves through the existing despawn animation.
   */
  const deleteAgent = useCallback(async (agentId: string): Promise<"deleted" | "pending"> => {
    const path = `agents/${encodeURIComponent(agentId)}`;
    const current = await api<{revision: number}>(path, "GET");
    const result = await api<{deleted?: boolean; pending?: boolean; status?: string}>(
      path, "DELETE", {expected_revision: current.revision});
    const pending = result?.pending === true || result?.status === "delete_pending";
    showNotice(pending ? "DELETE SENT TO HARNESS" : "AGENT DELETED");
    void studio.refresh();
    return pending ? "pending" : "deleted";
  }, [showNotice, studio.refresh]);

  // Spawn/despawn FX: diff the live roster against the previous snapshot. The first snapshot
  // is the baseline (nothing animates on first load). Later additions play one of the six
  // spawn animations; removals leave a short-lived ghost station playing one of the six
  // despawn animations, then disappear.
  useEffect(() => {
    if (!snapshot) { prevCardsRef.current = null; return; }
    const current = new Map<string, WorkfloorCard>();
    for (const room of buildRooms(snapshot.agents ?? [])) {
      for (const card of room.cards) current.set(card.id, card);
    }
    const prev = prevCardsRef.current;
    prevCardsRef.current = current;
    if (!prev || prefersReducedMotion()) return;
    const addedIds: string[] = [];
    for (const id of current.keys()) if (!prev.has(id)) addedIds.push(id);
    const removedCards: WorkfloorCard[] = [];
    for (const [id, card] of prev) if (!current.has(id)) removedCards.push(card);
    if (addedIds.length > 0) {
      const entries = addedIds.map(id => ({id, anim: pickWorkfloorAnim("added", id)}));
      setAddedFx(prevFx => {
        const next = {...prevFx};
        for (const entry of entries) next[entry.id] = entry.anim;
        return next;
      });
      for (const entry of entries) {
        later(() => {
          setAddedFx(prevFx => {
            if (prevFx[entry.id] !== entry.anim) return prevFx;
            const next = {...prevFx};
            delete next[entry.id];
            return next;
          });
        }, entry.anim.meta.durationMs + 30);
      }
      setGhosts(prevGhosts => prevGhosts.filter(ghost => !addedIds.includes(ghost.card.id)));
    }
    if (removedCards.length > 0) {
      const fresh: WorkfloorGhost[] = removedCards.map(card => {
        ghostSeqRef.current += 1;
        return {
          id: ghostSeqRef.current,
          room: roomName(card.agent),
          card,
          anim: pickWorkfloorAnim("deleted", card.id),
          sinceAt: sinceRef.current[card.id],
          taskStartedAt: taskStartAt(historyRef.current, card.id, card.agent.current_task?.id),
        };
      });
      const removedIds = new Set(removedCards.map(card => card.id));
      setGhosts(prevGhosts => [
        ...prevGhosts.filter(ghost => !removedIds.has(ghost.card.id)),
        ...fresh,
      ]);
      for (const ghost of fresh) {
        later(() => setGhosts(prevGhosts => prevGhosts.filter(item => item.id !== ghost.id)),
          ghost.anim.meta.durationMs + 30);
      }
    }
  }, [snapshot, later]);

  const stationNode = useCallback((agentId: string): HTMLElement | null => {
    const map = mapRef.current;
    if (!map) return null;
    return map.querySelector<HTMLElement>(`.station[data-id="${CSS.escape(agentId)}"]`);
  }, []);

  const appendDock = useCallback((...items: WorkfloorChatItem[]) => {
    if (items.length === 0) return;
    setDockHistory(current => mergeChatHistory(current, items));
    setDockFlashKey(key => key + 1);
  }, []);

  /** Float a quick chat bubble above one station for `ms` milliseconds. */
  const showBubble = useCallback((agentId: string, variant: WorkfloorBubble["variant"],
    tag: string, text: string, color: string | undefined, ms: number,
    attachments?: readonly WorkfloorAttachment[]) => {
    const map = mapRef.current;
    if (!map) return;
    const station = stationNode(agentId);
    if (!station) return;
    const mapRect = map.getBoundingClientRect();
    const rect = station.getBoundingClientRect();
    const left = Math.max(6, Math.min(rect.left - mapRect.left + rect.width / 2 - 105,
      mapRect.width - 220));
    const top = Math.max(4, rect.top - mapRect.top - 52);
    const key = keyRef.current + 1;
    keyRef.current = key;
    setBubbles(current => [...current, {
      key, agentId, variant, tag, text, color, left, top,
      attachments: attachments && attachments.length > 0 ? [...attachments] : undefined,
    }]);
    later(() => {
      setBubbles(current => current.filter(bubble => bubble.key !== key));
    }, ms);
  }, [later, stationNode]);

  /** Toggle a station CSS helper class (fx-send / fx-flash), restarting its animation. */
  const flashStation = useCallback((agentId: string, cls: "fx-flash" | "fx-send", ms: number) => {
    const gen = genRef.current;
    const token = (fxTokenRef.current[agentId] ?? 0) + 1;
    fxTokenRef.current[agentId] = token;
    setStationFx(current => ({...current, [agentId]: ""}));
    requestAnimationFrame(() => {
      if (gen !== genRef.current || fxTokenRef.current[agentId] !== token) return;
      setStationFx(current => ({...current, [agentId]: cls}));
    });
    later(() => {
      if (fxTokenRef.current[agentId] !== token) return;
      setStationFx(current => {
        const next = {...current};
        delete next[agentId];
        return next;
      });
    }, ms);
  }, [later]);

  /** Fly the courier packet from sender station to receiver, then land it. */
  const startCourier = useCallback((item: WorkfloorChatItem) => {
    const map = mapRef.current;
    const from = item.from;
    const to = item.to;
    if (!map || !to) {
      appendDock(item);
      return;
    }
    const fromNode = stationNode(from);
    const toNode = stationNode(to);
    if (!fromNode || !toNode) {
      appendDock(item);
      return;
    }
    const mapRect = map.getBoundingClientRect();
    const fromRect = fromNode.getBoundingClientRect();
    const toRect = toNode.getBoundingClientRect();
    const startX = fromRect.left - mapRect.left + fromRect.width / 2;
    const startY = fromRect.top - mapRect.top + fromRect.height / 2;
    const endX = toRect.left - mapRect.left + toRect.width / 2;
    const endY = toRect.top - mapRect.top + toRect.height / 2;
    const fromLabel = nameOf(from).toUpperCase();
    const toLabel = nameOf(to).toUpperCase();
    const fromColor = colorOf(from);
    const key = keyRef.current + 1;
    keyRef.current = key;
    const gen = genRef.current;
    const land = () => {
      if (gen !== genRef.current) return;
      setPacket(current => (current && current.key === key ? null : current));
      flashStation(to, "fx-flash", 1900);
      showBubble(to, "incoming", `FROM ${fromLabel}`, item.text, fromColor, BUBBLE_MS.incoming,
        item.attachments);
      appendDock(item);
    };
    flashStation(from, "fx-send", 800);
    const reduced = typeof window !== "undefined" && typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      land();
      return;
    }
    setPacket({key, fromId: from, toId: to, fromLabel, toLabel,
      x: startX, y: startY, rotate: 0, scale: 1});
    const started = performance.now();
    const step = (now: number) => {
      if (gen !== genRef.current) return;
      const t = Math.min(1, (now - started) / COURIER_MS);
      if (t >= 1) {
        rafRef.current = null;
        land();
        return;
      }
      const x = startX + (endX - startX) * t;
      const y = startY + (endY - startY) * t - 34 * Math.sin(Math.PI * t);
      const rotate = Math.sin(t * Math.PI) * 16 * 0.25;
      const scale = 1 + Math.sin(t * Math.PI) * 0.12;
      setPacket(current => (current && current.key === key ? {...current, x, y, rotate, scale} : current));
      rafRef.current = requestAnimationFrame(step);
    };
    rafRef.current = requestAnimationFrame(step);
  }, [appendDock, colorOf, flashStation, nameOf, showBubble, stationNode]);

  /**
   * Fly an operator message packet from the composer SEND button (dock or right-click bubble)
   * to the target station, then land the YOU bubble and comms dock line at the target.
   * Falls back to an immediate landing when the target is missing or motion is reduced.
   */
  const flyOperator = useCallback((item: WorkfloorChatItem, targetId: string,
    anchor: "dock" | "composer") => {
    // A send can arrive while the previous packet is still flying (dock and station
    // composers have independent busy flags). Flush the pending landing first so its
    // bubble and dock line are not lost: its feed id is already in seenIdsRef.
    const pendingLand = opLandRef.current;
    if (pendingLand) {
      opLandRef.current = null;
      if (opRafRef.current !== null) {
        cancelAnimationFrame(opRafRef.current);
        opRafRef.current = null;
      }
      setOpPacket(null);
      pendingLand();
    }
    const gen = genRef.current;
    const land = () => {
      if (gen !== genRef.current) return;
      appendDock(item);
      showBubble(targetId, "you", `YOU → ${nameOf(targetId).toUpperCase()}`,
        messageTextWithMentions(item.text, item.mentions, nameOf),
        undefined, BUBBLE_MS.you, item.attachments);
    };
    const map = mapRef.current;
    const toNode = stationNode(targetId);
    if (!map || !toNode || prefersReducedMotion()) {
      land();
      return;
    }
    const section = sectionRef.current;
    const anchorSelector = anchor === "dock"
      ? '[data-testid="wf-dock-composer"] .wfd-send'
      : '[data-testid="wf-chat-composer"] .csend';
    const fallbackSelector = anchor === "dock"
      ? '[data-testid="wf-dock-composer"]'
      : '[data-testid="wf-chat-composer"]';
    const anchorEl = section?.querySelector<HTMLElement>(anchorSelector)
      ?? section?.querySelector<HTMLElement>(fallbackSelector);
    const mapRect = map.getBoundingClientRect();
    const toRect = toNode.getBoundingClientRect();
    let startX = mapRect.width / 2;
    let startY = mapRect.height + 40;
    if (anchorEl) {
      const anchorRect = anchorEl.getBoundingClientRect();
      startX = anchorRect.left - mapRect.left + anchorRect.width / 2;
      startY = anchorRect.top - mapRect.top + anchorRect.height / 2;
    }
    const endX = toRect.left - mapRect.left + toRect.width / 2;
    const endY = toRect.top - mapRect.top + toRect.height / 2;
    const toLabel = nameOf(targetId).toUpperCase();
    const key = keyRef.current + 1;
    keyRef.current = key;
    opLandRef.current = land;
    setOpPacket({key, fromId: "operator", toId: targetId, fromLabel: "YOU", toLabel,
      x: startX, y: startY, rotate: 0, scale: 1});
    const arc = Math.min(90, Math.max(34, Math.hypot(endX - startX, endY - startY) * 0.09));
    const started = performance.now();
    const step = (now: number) => {
      if (gen !== genRef.current) return;
      const t = Math.min(1, (now - started) / OPERATOR_FLIGHT_MS);
      if (t >= 1) {
        opRafRef.current = null;
        if (opLandRef.current === land) opLandRef.current = null;
        setOpPacket(current => (current && current.key === key ? null : current));
        land();
        return;
      }
      const x = startX + (endX - startX) * t;
      const y = startY + (endY - startY) * t - arc * Math.sin(Math.PI * t);
      const rotate = Math.sin(t * Math.PI) * 16 * 0.25;
      const scale = 1 + Math.sin(t * Math.PI) * 0.12;
      setOpPacket(current => (current && current.key === key
        ? {...current, x, y, rotate, scale} : current));
      opRafRef.current = requestAnimationFrame(step);
    };
    opRafRef.current = requestAnimationFrame(step);
  }, [appendDock, nameOf, showBubble, stationNode]);

  const handleBatch = useCallback((items: WorkfloorChatItem[], initial: boolean) => {
    const seen = seenIdsRef.current;
    if (initial) {
      // Historic rows load into the dock without any bubble or courier animation.
      setDockHistory(current => mergeChatHistory(current, items));
      for (const item of items) seen.add(item.id);
      return;
    }
    const fresh: WorkfloorChatItem[] = [];
    for (const item of items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      fresh.push(item);
    }
    if (fresh.length === 0) return;
    let courierIndex = 0;
    for (const item of fresh) {
      if (item.kind === "operator") {
        appendDock(item);
        const target = item.to;
        if (target) {
          showBubble(target, "you", `YOU → ${nameOf(target).toUpperCase()}`,
            messageTextWithMentions(item.text, item.mentions, nameOf),
            undefined, BUBBLE_MS.you, item.attachments);
        }
      } else if (item.kind === "agent_chat") {
        appendDock(item);
        showBubble(item.from, "chat", "CHAT", item.text, colorOf(item.from), BUBBLE_MS.chat,
          item.attachments);
      } else {
        const target = item.to;
        const valid = !!target && item.from !== target
          && stationNode(item.from) !== null && stationNode(target) !== null;
        if (!valid) {
          appendDock(item);
          continue;
        }
        const delay = courierIndex * COURIER_STAGGER_MS;
        courierIndex += 1;
        if (delay === 0) startCourier(item);
        else later(() => startCourier(item), delay);
      }
    }
  }, [appendDock, colorOf, later, nameOf, showBubble, startCourier, stationNode]);

  // Feed failures are silent: the comms bar simply keeps its empty state (no onError).
  useWorkfloorChatFeed({
    project,
    enabled: phase === "ready",
    pollMs: chatPollMs,
    onBatch: handleBatch,
  });

  const closeComposer = useCallback(() => {
    setComposer(null);
    setComposerText("");
    setComposerError(null);
    setComposerBusy(false);
    setComposerImages([]);
    setComposerFiles([]);
    setComposerClips([]);
  }, []);

  const openComposerFor = (agentId: string) => {
    const map = mapRef.current;
    const station = stationNode(agentId);
    let left = 8;
    let top = 4;
    if (map && station) {
      const mapRect = map.getBoundingClientRect();
      const rect = station.getBoundingClientRect();
      left = Math.max(8, Math.min(rect.left - mapRect.left - 10, mapRect.width - 280));
      top = Math.max(4, rect.top - mapRect.top - 110);
      const section = sectionRef.current;
      if (section) {
        // Keep the honey bubble inside the visible slice of the floor so focusing the input
        // never scrolls the section (a scroll closes the composer again).
        const sectionRect = section.getBoundingClientRect();
        const visibleTop = sectionRect.top - mapRect.top + 8;
        const visibleBottom = sectionRect.bottom - mapRect.top - 126;
        if (visibleBottom > visibleTop) {
          top = Math.min(Math.max(top, visibleTop), visibleBottom);
        }
      }
    }
    setMenu(null);
    setComposer({agentId, left, top});
    setComposerText("");
    setComposerError(null);
    setComposerBusy(false);
    setComposerImages([]);
    setComposerFiles([]);
    setComposerClips([]);
  };

  const sendComposer = async () => {
    if (!composer || composerBusy) return;
    const text = normalizeChatText(composerText);
    const attachments = attachmentSegments(composerImages, composerFiles, composerClips);
    if (!text && attachments.length === 0) return;
    const targetId = composer.agentId;
    const gen = genRef.current;
    setComposerBusy(true);
    setComposerError(null);
    try {
      const item = await sendWorkfloorOperatorMessage(project, {
        to: targetId, text,
        attachments: attachments.length > 0 ? attachments : undefined,
      });
      if (gen !== genRef.current) return;
      // The next poll repeats this row until the cursor passes it: skip it by id.
      seenIdsRef.current.add(item.id);
      const stored: WorkfloorChatItem = {
        ...item,
        text: item.text || text,
        attachments: item.attachments?.length ? item.attachments : (attachments.length ? attachments : undefined),
      };
      flyOperator(stored, targetId, "composer");
      closeComposer();
    } catch (error) {
      if (gen !== genRef.current) return;
      const raw = error instanceof Error ? error.message : String(error);
      const message = raw.length > 160 ? `${raw.slice(0, 157)}...` : raw;
      setComposerError(message || "Send failed");
      setComposerBusy(false);
    }
  };

  /** Add one selected mention chip (dedupe by agent id, selection order preserved). */
  const addDockMention = useCallback((agent: MentionSelection) => {
    setDockMentions(current => (current.some(item => item.id === agent.id)
      ? current : [...current, agent]));
  }, []);

  const removeDockMention = useCallback((agentId: string) => {
    setDockMentions(current => current.filter(item => item.id !== agentId));
  }, []);

  /**
   * Send from the persistent dock composer. The first selected mention is the message
   * target; with no mentions the message goes to the floor (to: null). Success clears the
   * draft and chips; failure keeps both so the operator can retry.
   */
  const sendDock = useCallback(async () => {
    if (dockBusy) return;
    const text = normalizeChatText(dockText);
    const attachments = attachmentSegments(dockImages, dockFiles, dockClips);
    if (!text && attachments.length === 0) return;
    const mentionIds = dockMentions.map(agent => agent.id);
    const targetId = mentionIds.length > 0 ? mentionIds[0] : null;
    const gen = genRef.current;
    setDockBusy(true);
    setDockError(null);
    try {
      const item = await sendWorkfloorOperatorMessage(project, {
        to: targetId, text, mentions: mentionIds,
        attachments: attachments.length > 0 ? attachments : undefined,
      });
      if (gen !== genRef.current) return;
      const stored: WorkfloorChatItem = {
        ...item,
        to: item.to ?? null,
        text: item.text || text,
        mentions: item.mentions?.length ? item.mentions : (mentionIds.length ? mentionIds : undefined),
        attachments: item.attachments?.length
          ? item.attachments : (attachments.length ? attachments : undefined),
      };
      if (stored.id) seenIdsRef.current.add(stored.id);
      const bubbleTarget = stored.to;
      if (bubbleTarget) {
        flyOperator(stored, bubbleTarget, "dock");
      } else {
        appendDock(stored);
      }
      setDockText("");
      setDockMentions([]);
      setDockImages([]);
      setDockFiles([]);
      setDockClips([]);
      setDockError(null);
      setDockBusy(false);
    } catch (error) {
      if (gen !== genRef.current) return;
      const raw = error instanceof Error ? error.message : String(error);
      const message = raw.length > 160 ? `${raw.slice(0, 157)}...` : raw;
      setDockError(message || "Send failed");
      setDockBusy(false);
    }
  }, [appendDock, dockBusy, dockClips, dockFiles, dockImages, dockMentions, dockText,
    flyOperator, project, showBubble]);

  const bubbleAgentIds = useMemo(
    () => new Set(bubbles.map(bubble => bubble.agentId)), [bubbles]);
  const fxClassFor = (agentId: string) => {
    const classes: string[] = [];
    if (bubbleAgentIds.has(agentId)) classes.push("fx-incoming");
    const fx = stationFx[agentId];
    if (fx) classes.push(fx);
    return classes.length > 0 ? classes.join(" ") : undefined;
  };

  const handleStationContext = (agentId: string, event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setMenu({agentId, x: event.clientX, y: event.clientY});
  };
  const handleStationMenuKey = (agentId: string, x: number, y: number) => {
    setMenu({agentId, x, y});
  };
  const handleSectionScroll = () => {
    if (menu || composer) {
      setMenu(null);
      closeComposer();
    }
  };

  const status = phase === "loading"
    ? <p className="wf-state" role="status">Loading workfloor…</p>
    : phase === "error"
      ? <div className="wf-error" role="alert">
          <p>{studio.error}</p>
          <button type="button" onClick={() => void studio.refresh()}>Retry</button>
        </div>
      : phase === "empty"
        ? <div className="wf-empty">
            <p>No agents in this project yet.</p>
            <p>Provision an agent and it appears here.</p>
          </div>
        : null;

  return (
    <section className="workfloor" data-wf-theme="neon" aria-label="Workfloor"
      ref={sectionRef} onScroll={handleSectionScroll}>
      <div className="wf-neon">
        <header className="hud">
          <div className="brand">
            <span className="logo" aria-hidden="true"><LogoSvg /></span>
            <h1>HIVEMIND <span className="slash">/</span> WORKFLOOR</h1>
          </div>
          <span className="live wf-live" data-on={fresh ? "true" : "false"} title="Live feed">
            <i aria-hidden="true" />LIVE
          </span>
          {phase === "ready" && (
            <div className="filters" role="group" aria-label="Filter agents by state">
              <button type="button" className="fbtn" data-filter="all"
                aria-pressed={filter === "all"} onClick={() => toggleFilter("all")}>
                <span>All</span><span className="n">{total}</span>
              </button>
              {WORKFLOOR_STATES.map(state => (
                <button key={state} type="button" className="fbtn" data-filter={state}
                  aria-pressed={filter === state} onClick={() => toggleFilter(state)}>
                  <i className="sw" aria-hidden="true" style={{background: NEON_STATE_COLOR[state]}} />
                  <span>{WORKFLOOR_STATE_LABEL[state]}</span><span className="n">{counts[state]}</span>
                </button>
              ))}
            </div>
          )}
          {overviewHref && (
            <a className="fbtn wf-overview-link" href={overviewHref} aria-label="Overview">Overview</a>
          )}
        </header>
        {notice && (
          <div className="wf-notice" role="status" data-testid="wf-workfloor-notice"
            key={notice.key}>{notice.text}</div>
        )}
        <div className="wrap">
          {phase === "ready" && snapshot ? (
            <>
              <div className="subbar">
                <span className="tag">STUDIO FLOOR · NEON NIGHT</span>
                <span>{rooms.length} {rooms.length === 1 ? "ROOM" : "ROOMS"} · {total} AGENTS · 1 SHIFT</span>
                <span className="hint">CLICK AN AGENT TO OPEN</span>
                <a className="wf-standalone-link" href={`/workfloor/${encodeURIComponent(project)}`}
                  target="_blank" rel="noreferrer">OPEN STANDALONE ↗</a>
              </div>
              <main className="map" aria-label="Studio floor" ref={mapRef}>
                {displayRooms.map(room => (
                  <NeonRoom key={room.name} room={room} filter={filter} since={since}
                    history={historyRows}
                    addedFx={addedFx}
                    ghosts={ghostsByRoom.get(room.name)}
                    onOpenAgent={onOpenAgent}
                    onStationContext={handleStationContext}
                    onStationMenuKey={handleStationMenuKey}
                    fxClassFor={fxClassFor} />
                ))}
                <div className="wf-fx-layer" aria-hidden={false}>
                  {packet && (
                    <CourierPacket key={packet.key} fromLabel={packet.fromLabel}
                      toLabel={packet.toLabel}
                      style={{left: packet.x, top: packet.y,
                        rotate: `${packet.rotate ?? 0}deg`, scale: String(packet.scale ?? 1)}} />
                  )}
                  {opPacket && (
                    <CourierPacket key={opPacket.key} kind="operator"
                      fromLabel={opPacket.fromLabel} toLabel={opPacket.toLabel}
                      style={{left: opPacket.x, top: opPacket.y,
                        rotate: `${opPacket.rotate ?? 0}deg`, scale: String(opPacket.scale ?? 1)}} />
                  )}
                  {bubbles.map(bubble => (
                    <ChatBubble key={bubble.key} variant={bubble.variant} tag={bubble.tag}
                      text={bubble.text} color={bubble.color}
                      attachments={bubble.attachments}
                      style={{left: bubble.left, top: bubble.top}} />
                  ))}
                </div>
                {composer && (
                  <ChatComposer
                    toName={nameOf(composer.agentId)}
                    color={colorOf(composer.agentId)}
                    value={composerText}
                    onChange={setComposerText}
                    onSend={() => { void sendComposer(); }}
                    onClose={closeComposer}
                    busy={composerBusy}
                    error={composerError}
                    project={project}
                    attachments={{
                      images: composerImages,
                      files: composerFiles,
                      clips: composerClips,
                      onImage: image => { setComposerImages(current => [...current, image]); setComposerError(null); },
                      onImageRemove: id => setComposerImages(current => current.filter(image => image.id !== id)),
                      onFile: file => { setComposerFiles(current => [...current, file]); setComposerError(null); },
                      onFileRemove: id => setComposerFiles(current => current.filter(file => file.id !== id)),
                      onClip: clip => { setComposerClips(current => [...current, clip]); setComposerError(null); },
                      onClipRemove: id => setComposerClips(current => current.filter(clip => clip.id !== id)),
                      onError: message => setComposerError(message),
                    }}
                    style={{left: composer.left, top: composer.top}} />
                )}
              </main>
              <footer className="legend" aria-label="State key">
                <span>STATE KEY</span>
                {WORKFLOOR_STATES.map(state => (
                  <span key={state} className="lg">
                    <i aria-hidden="true" style={{background: NEON_STATE_COLOR[state]}} />
                    {WORKFLOOR_STATE_LABEL[state]} {counts[state]}
                  </span>
                ))}
                <span className="stamp">ROOM CAM 1 · UPDATED {ageLabel(snapshot.generated_at)}</span>
              </footer>
              <CommsBar items={dockHistory} names={nameOf} colors={colorOf}
                flashKey={dockFlashKey} onClear={() => setDockHistory([])} />
              <WorkfloorDockComposer
                project={project}
                permissionKey={permissionKey}
                value={dockText}
                onChange={setDockText}
                mentions={dockMentions}
                onMention={addDockMention}
                onRemoveMention={removeDockMention}
                onSend={() => { void sendDock(); }}
                busy={dockBusy}
                error={dockError}
                hasAttachments={dockImages.length + dockFiles.length + dockClips.length > 0}
                colorOf={colorOf}
                leading={(
                  // Pending chips render in the `below` slot; the shared control stays list-free.
                  <ComposerAttach project={project} disabled={dockBusy}
                    images={[]} files={[]} clips={[]}
                    onImage={image => { setDockImages(current => [...current, image]); setDockError(null); }}
                    onImageRemove={id => setDockImages(current => current.filter(image => image.id !== id))}
                    onFile={file => { setDockFiles(current => [...current, file]); setDockError(null); }}
                    onFileRemove={id => setDockFiles(current => current.filter(file => file.id !== id))}
                    onClip={clip => { setDockClips(current => [...current, clip]); setDockError(null); }}
                    onClipRemove={id => setDockClips(current => current.filter(clip => clip.id !== id))}
                    onError={message => setDockError(message)} />
                )}
                below={(
                  <WorkfloorAttachmentChips images={dockImages} files={dockFiles} clips={dockClips}
                    disabled={dockBusy}
                    onRemoveImage={id => setDockImages(current => current.filter(image => image.id !== id))}
                    onRemoveFile={id => setDockFiles(current => current.filter(file => file.id !== id))}
                    onRemoveClip={id => setDockClips(current => current.filter(clip => clip.id !== id))} />
                )} />
              {menu && (
                <StationMenu x={menu.x} y={menu.y} name={nameOf(menu.agentId)}
                  canDelete={role === "admin"}
                  onDelete={role === "admin" ? () => deleteAgent(menu.agentId) : undefined}
                  onSend={() => openComposerFor(menu.agentId)}
                  onOpen={() => { const id = menu.agentId; setMenu(null); onOpenAgent(id); }}
                  onCopy={() => {
                    const id = menu.agentId;
                    try {
                      void navigator.clipboard?.writeText(id).catch(() => {});
                    } catch { /* clipboard unavailable: nothing to copy */ }
                    setMenu(null);
                  }}
                  onClose={() => setMenu(null)} />
              )}
            </>
          ) : status}
        </div>
      </div>
    </section>
  );
}
