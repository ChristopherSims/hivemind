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
import {useStudio} from "./useStudio";
import {fetchWorkfloorHistory} from "./workfloor-history";
import {ChatBubble, ChatComposer, CommsBar, CourierPacket, StationMenu} from "./WorkfloorChat";
import {
  mergeChatHistory, normalizeChatText, sendWorkfloorOperatorMessage, useWorkfloorChatFeed,
  type WorkfloorChatItem,
} from "./workfloor-chat";
import {
  buildRooms, deskSprite, filterMatches, pixelSprite, spriteRects,
  stateCounts, stateSince, windowPlan,
  NEON_BANG_HEIGHT, NEON_BANG_PAL, NEON_BANG_ROWS, NEON_BANG_WIDTH,
  NEON_PLANT_HEIGHT, NEON_PLANT_L_ROWS, NEON_PLANT_PAL, NEON_PLANT_R_ROWS, NEON_PLANT_WIDTH,
  NEON_WIN_HEIGHT, NEON_WIN_PAL_DIM, NEON_WIN_PAL_LIT, NEON_WIN_ROWS, NEON_WIN_WIDTH,
  PIXEL_DESK_HEIGHT, PIXEL_DESK_WIDTH, PIXEL_SPRITE_HEIGHT, PIXEL_SPRITE_WIDTH, WORKFLOOR_STATES,
  WORKFLOOR_STATE_LABEL,
  type WorkfloorCard, type WorkfloorFilter, type WorkfloorRoom, type WorkfloorState,
} from "./workfloor-model";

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

function NeonStation({card, dim, sinceAt, onOpen, onContextMenu, onMenuKey, fxClass}: {
  card: WorkfloorCard; dim: boolean; sinceAt?: number; onOpen: () => void;
  onContextMenu: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onMenuKey: (x: number, y: number) => void;
  fxClass?: string;
}) {
  const last = card.lastActiveAt ? ageLabel(card.lastActiveAt) : "no recent activity";
  const sub = `${card.tool ? card.tool.name : card.line} · ${last}`;
  const label = `${card.name}, ${card.role}: ${WORKFLOOR_STATE_LABEL[card.state]}. ${card.task ?? card.line}`;
  const sprite = pixelSprite(card.id);
  const desk = deskSprite();
  return (
    <button type="button" className={`station${dim ? " dim" : ""}${fxClass ? ` ${fxClass}` : ""}`}
      data-id={card.id} data-state={card.state} aria-label={label}
      tabIndex={dim ? -1 : 0} onClick={onOpen} onContextMenu={onContextMenu}
      onKeyDown={event => {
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
      </span>
      <span className="plate">
        <i className="dot" aria-hidden="true" style={{background: NEON_STATE_COLOR[card.state]}} />
        <b>{card.name}</b>
      </span>
      <span className="meta">{sub}</span>
      {typeof sinceAt === "number" && (
        <span className="meta meta-since wf-since">in state since {ageLabel(sinceAt)}</span>
      )}
    </button>
  );
}

function NeonRoom({room, filter, since, onOpenAgent, onStationContext, onStationMenuKey, fxClassFor}: {
  room: WorkfloorRoom; filter: WorkfloorFilter; since: Record<string, number>;
  onOpenAgent: (agentId: string) => void;
  onStationContext: (agentId: string, event: React.MouseEvent<HTMLButtonElement>) => void;
  onStationMenuKey: (agentId: string, x: number, y: number) => void;
  fxClassFor: (agentId: string) => string | undefined;
}) {
  const wins = windowPlan(room.name);
  const matched = room.cards.some(card => filterMatches(card, filter));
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
              sinceAt={since[card.id]} onOpen={() => onOpenAgent(card.id)}
              onContextMenu={event => onStationContext(card.id, event)}
              onMenuKey={(x, y) => onStationMenuKey(card.id, x, y)}
              fxClass={fxClassFor(card.id)} />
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

  /* ----- messaging state: comms dock, menu, composer and FX layer ----- */
  const [dockHistory, setDockHistory] = useState<WorkfloorChatItem[]>([]);
  const [dockFlashKey, setDockFlashKey] = useState(0);
  const [menu, setMenu] = useState<{agentId: string; x: number; y: number} | null>(null);
  const [composer, setComposer] = useState<{agentId: string; left: number; top: number} | null>(null);
  const [composerText, setComposerText] = useState("");
  const [composerBusy, setComposerBusy] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [packet, setPacket] = useState<WorkfloorPacket | null>(null);
  const [bubbles, setBubbles] = useState<WorkfloorBubble[]>([]);
  const [stationFx, setStationFx] = useState<Record<string, string>>({});

  const sectionRef = useRef<HTMLElement | null>(null);
  const mapRef = useRef<HTMLElement | null>(null);
  /** Feed ids already handled, so a replayed poll never re-fires a bubble or courier. */
  const seenIdsRef = useRef<Set<string>>(new Set());
  const fxTokenRef = useRef<Record<string, number>>({});
  const genRef = useRef(0);
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const rafRef = useRef<number | null>(null);
  const keyRef = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    setSince({});
    fetchWorkfloorHistory(project, controller.signal)
      .then(history => {
        if (!controller.signal.aborted) setSince(stateSince(history.states));
      })
      .catch(() => { /* history is an enhancement; failure is silent */ });
    return () => controller.abort();
  }, [project, refreshVersion, permissionKey]);

  const snapshot = studio.snapshot;
  const rooms = useMemo(() => buildRooms(snapshot?.agents ?? []), [snapshot]);
  const counts = useMemo(() => stateCounts(rooms), [rooms]);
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
    fxTokenRef.current = {};
    seenIdsRef.current = new Set();
    setDockHistory([]);
    setDockFlashKey(0);
    setBubbles([]);
    setPacket(null);
    setStationFx({});
    setMenu(null);
    setComposer(null);
    setComposerText("");
    setComposerError(null);
    setComposerBusy(false);
    return () => {
      genRef.current += 1;
      for (const timer of timersRef.current) clearTimeout(timer);
      timersRef.current.clear();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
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
    tag: string, text: string, color: string | undefined, ms: number) => {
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
    setBubbles(current => [...current, {key, agentId, variant, tag, text, color, left, top}]);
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
      showBubble(to, "incoming", `FROM ${fromLabel}`, item.text, fromColor, BUBBLE_MS.incoming);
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
          showBubble(target, "you", `YOU → ${nameOf(target).toUpperCase()}`, item.text,
            undefined, BUBBLE_MS.you);
        }
      } else if (item.kind === "agent_chat") {
        appendDock(item);
        showBubble(item.from, "chat", "CHAT", item.text, colorOf(item.from), BUBBLE_MS.chat);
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
  };

  const sendComposer = async () => {
    if (!composer || composerBusy) return;
    const text = normalizeChatText(composerText);
    if (!text) return;
    const targetId = composer.agentId;
    const gen = genRef.current;
    setComposerBusy(true);
    setComposerError(null);
    try {
      const item = await sendWorkfloorOperatorMessage(project, targetId, text);
      if (gen !== genRef.current) return;
      // The next poll repeats this row until the cursor passes it: skip it by id.
      seenIdsRef.current.add(item.id);
      appendDock(item);
      showBubble(targetId, "you", `YOU → ${nameOf(targetId).toUpperCase()}`,
        item.text || text, undefined, BUBBLE_MS.you);
      closeComposer();
    } catch (error) {
      if (gen !== genRef.current) return;
      const raw = error instanceof Error ? error.message : String(error);
      const message = raw.length > 160 ? `${raw.slice(0, 157)}...` : raw;
      setComposerError(message || "Send failed");
      setComposerBusy(false);
    }
  };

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
                {rooms.map(room => (
                  <NeonRoom key={room.name} room={room} filter={filter} since={since}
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
                  {bubbles.map(bubble => (
                    <ChatBubble key={bubble.key} variant={bubble.variant} tag={bubble.tag}
                      text={bubble.text} color={bubble.color}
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
              {menu && (
                <StationMenu x={menu.x} y={menu.y} name={nameOf(menu.agentId)}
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
