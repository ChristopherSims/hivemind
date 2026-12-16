/**
 * Workfloor view: the live agent roster as rooms of state-sorted agent stations.
 *
 * Every number and label comes from the studio projection through the pure workfloor
 * model; the view never shows an unmeasured value as zero. Clicking an agent opens the
 * real agent tab through `onOpenAgent`. The theme (Studio or Neon) is one per-browser
 * preference attribute on the root; CSS swaps the look. The Neon tree is a faithful port
 * of sketches/workfloor/19-p1-i2-neon.html ("Neon night floor") wired to the real rooms,
 * cards, filters, history and freshness -- no demo data.
 */
import React, {useEffect, useMemo, useState} from "react";
import "@fontsource/press-start-2p/400.css";
import "@fontsource/vt323/400.css";
import "./workfloor.css";
import {ageLabel} from "./agent-studio";
import {useStudio} from "./useStudio";
import {fetchWorkfloorHistory} from "./workfloor-history";
import {
  buildRooms, deskSprite, filterMatches, pixelSprite, readWorkfloorTheme, ringFraction, spriteRects,
  stateCounts, stateSince, windowPlan, writeWorkfloorTheme,
  NEON_BANG_HEIGHT, NEON_BANG_PAL, NEON_BANG_ROWS, NEON_BANG_WIDTH,
  NEON_PLANT_HEIGHT, NEON_PLANT_L_ROWS, NEON_PLANT_PAL, NEON_PLANT_R_ROWS, NEON_PLANT_WIDTH,
  NEON_WIN_HEIGHT, NEON_WIN_PAL_DIM, NEON_WIN_PAL_LIT, NEON_WIN_ROWS, NEON_WIN_WIDTH,
  PIXEL_DESK_HEIGHT, PIXEL_DESK_WIDTH, PIXEL_SPRITE_HEIGHT, PIXEL_SPRITE_WIDTH, WORKFLOOR_STATES,
  WORKFLOOR_STATE_LABEL, WORKFLOOR_THEMES,
  type WorkfloorCard, type WorkfloorFilter, type WorkfloorRoom, type WorkfloorState, type WorkfloorTheme,
} from "./workfloor-model";

export type WorkfloorProps = {
  project: string;
  role: string;
  refreshVersion?: number;
  permissionKey?: string;
  onError?: (message: string) => void;
  onOpenAgent: (agentId: string) => void;
};

// A 26px ring: r=10, circumference = 2*pi*10 = 62.83
const C = 2 * Math.PI * 10;

const THEME_LABEL: Record<WorkfloorTheme, string> = {studio: "Studio", neon: "Neon"};

/** State colours from the Neon look (mockup STATE_VAR extended with the fifth real state). */
const NEON_STATE_COLOR: Record<WorkfloorState, string> = {
  working: "var(--n-working)",
  attention: "var(--n-attention)",
  idle: "var(--n-idle)",
  offline: "var(--n-offline)",
  unknown: "var(--n-unknown)",
};

/** Short measured reason for an attention chip; reported text only. */
function reasonTag(card: WorkfloorCard): string {
  const taskStatus = card.agent.current_task?.status;
  const raw = taskStatus !== undefined && taskStatus !== null && taskStatus !== ""
    ? taskStatus
    : card.agent.status !== "idle" ? card.agent.status : card.agent.presence;
  return raw.replace(/_/g, " ");
}

function ringText(card: WorkfloorCard): string {
  if (card.state === "attention") return "!";
  return card.progressKnown ? `${card.progress}%` : "?";
}

function Ring({card}: {card: WorkfloorCard}) {
  const f = ringFraction(card);
  return (
    <span className={`wf-ring wf-ring-${card.state}`} aria-hidden="true">
      <svg viewBox="0 0 26 26" width="26" height="26">
        <circle className="wf-ring-track" cx="13" cy="13" r="10" />
        {f !== null && <circle className="wf-ring-arc" cx="13" cy="13" r="10"
          strokeDasharray={`${(f * C).toFixed(1)} ${C.toFixed(1)}`} transform="rotate(-90 13 13)" />}
      </svg>
      <span className="wf-ring-text">{ringText(card)}</span>
    </span>
  );
}

function agentStyle(card: WorkfloorCard): React.CSSProperties | undefined {
  const token = card.colorToken;
  if (!token) return undefined;
  if (!/^[a-z0-9_-]+$/i.test(token)) return undefined;
  return {"--wf-agent": `var(--agent-${token})`} as React.CSSProperties;
}

function Card({card, dim, onOpen, sinceAt}: {
  card: WorkfloorCard; dim: boolean; onOpen: () => void; sinceAt?: number;
}) {
  const last = card.lastActiveAt ? ageLabel(card.lastActiveAt) : "no recent activity";
  const label = `${card.name}, ${card.role}: ${WORKFLOOR_STATE_LABEL[card.state]}. ${card.task ?? card.line}`;
  const sprite = pixelSprite(card.id);
  return (
    <button type="button" className={`wf-card wf-${card.state}${dim ? " wf-dim" : ""}`}
      data-id={card.id} data-state={card.state} aria-label={label} onClick={onOpen}
      style={agentStyle(card)}>
      <span className="wf-avatar wf-avatar-initials">{card.initials}</span>
      <span className="wf-avatar wf-avatar-pixel" aria-hidden="true">
        <svg viewBox={`0 0 ${PIXEL_SPRITE_WIDTH} ${PIXEL_SPRITE_HEIGHT}`} shapeRendering="crispEdges"
          width="42" height="54" focusable="false">
          {sprite.rows.flatMap((row, y) => [...row].map((ch, x) => ch === "." ? null :
            <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1"
              fill={sprite.palette[ch] ?? "#ff00ff"} />))}
        </svg>
      </span>
      <span className="wf-bubble" aria-hidden="true">{card.task ?? card.line}</span>
      <span className="wf-top">
        <span className="wf-who"><b>{card.name}</b><span>{card.role}</span></span>
        <span className="wf-pill"><i aria-hidden="true" />{WORKFLOOR_STATE_LABEL[card.state]}</span>
      </span>
      <span className={`wf-task${card.task ? "" : " none"}`}>{card.task ?? "No active task"}</span>
      <span className="wf-body">
        <Ring card={card} />
        <span className="wf-meta">
          <span className="wf-line1">{card.tool ? <code>{card.tool.name}</code> : card.line}</span>
          <span className="wf-line2">
            {card.progressKnown ? `${card.progress}% self-reported` : "Progress unknown"} · {last}
          </span>
          {typeof sinceAt === "number" && (
            <span className="wf-line3 wf-since">in state since {ageLabel(sinceAt)}</span>
          )}
        </span>
      </span>
    </button>
  );
}

/* =====================================================================================
   NEON THEME — DOM port of sketches/workfloor/19-p1-i2-neon.html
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

function NeonStation({card, dim, sinceAt, onOpen}: {
  card: WorkfloorCard; dim: boolean; sinceAt?: number; onOpen: () => void;
}) {
  const last = card.lastActiveAt ? ageLabel(card.lastActiveAt) : "no recent activity";
  const sub = `${card.tool ? card.tool.name : card.line} · ${last}`;
  const label = `${card.name}, ${card.role}: ${WORKFLOOR_STATE_LABEL[card.state]}. ${card.task ?? card.line}`;
  const sprite = pixelSprite(card.id);
  const desk = deskSprite();
  return (
    <button type="button" className={`station${dim ? " dim" : ""}`}
      data-id={card.id} data-state={card.state} aria-label={label}
      tabIndex={dim ? -1 : 0} onClick={onOpen} style={agentStyle(card)}>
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

function NeonRoom({room, filter, since, onOpenAgent}: {
  room: WorkfloorRoom; filter: WorkfloorFilter; since: Record<string, number>;
  onOpenAgent: (agentId: string) => void;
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
              sinceAt={since[card.id]} onOpen={() => onOpenAgent(card.id)} />
          ))}
        </div>
      </div>
    </section>
  );
}

export function Workfloor({project, role, refreshVersion = 0, permissionKey = "",
  onError, onOpenAgent}: WorkfloorProps) {
  const studio = useStudio({
    project, refreshVersion, permissionKey: JSON.stringify([role, permissionKey]), onError});
  const [theme, setTheme] = useState<WorkfloorTheme>(() => readWorkfloorTheme(window.localStorage));
  const [filter, setFilter] = useState<WorkfloorFilter>("all");
  const [since, setSince] = useState<Record<string, number>>({});

  useEffect(() => { writeWorkfloorTheme(window.localStorage, theme); }, [theme]);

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
  const attention = useMemo(
    () => rooms.flatMap(room => room.cards).filter(card => card.state === "attention"),
    [rooms],
  );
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

  const themeToggle = (
    <div className="wf-theme" role="group" aria-label="Workfloor theme">
      {WORKFLOOR_THEMES.map(name => (
        <button key={name} type="button" aria-pressed={theme === name}
          onClick={() => setTheme(name)}>{THEME_LABEL[name]}</button>
      ))}
    </div>
  );

  return (
    <section className="workfloor" data-wf-theme={theme} aria-label="Workfloor">
      {theme === "neon" ? (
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
            {themeToggle}
          </header>
          <div className="wrap">
            {phase === "ready" && snapshot ? (
              <>
                <div className="subbar">
                  <span className="tag">STUDIO FLOOR · NEON NIGHT</span>
                  <span>{rooms.length} {rooms.length === 1 ? "ROOM" : "ROOMS"} · {total} AGENTS · 1 SHIFT</span>
                  <span className="hint">CLICK AN AGENT TO OPEN</span>
                </div>
                <main className="map" aria-label="Studio floor">
                  {rooms.map(room => (
                    <NeonRoom key={room.name} room={room} filter={filter} since={since}
                      onOpenAgent={onOpenAgent} />
                  ))}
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
              </>
            ) : status}
          </div>
        </div>
      ) : (
        <>
          <div className="wf-head">
            <h1 className="wf-title">Workfloor</h1>
            <span className="wf-live" data-on={fresh ? "true" : "false"}><i aria-hidden="true" />LIVE</span>
            {snapshot && <span className="wf-updated">updated {ageLabel(snapshot.generated_at)}</span>}
            {themeToggle}
          </div>
          {phase === "ready" ? (
            <>
              <div className="wf-hud" role="group" aria-label="Filter agents by state">
                <div className="wf-hud-title"><h1>HIVEMIND WORKFLOOR</h1></div>
                <span className="wf-hud-live" data-on={fresh ? "true" : "false"}><i aria-hidden="true" />LIVE</span>
                <button type="button" data-filter="all" aria-pressed={filter === "all"}
                  onClick={() => setFilter("all")}>All {total}</button>
                {WORKFLOOR_STATES.map(state => (
                  <button key={state} type="button" data-filter={state}
                    aria-pressed={filter === state} onClick={() => toggleFilter(state)}>
                    {WORKFLOOR_STATE_LABEL[state].toUpperCase()} {counts[state]}
                  </button>
                ))}
              </div>
              <div className="wf-strip" role="group" aria-label="Filter agents by state">
                {WORKFLOOR_STATES.map(state => (
                  <button key={state} type="button"
                    className={`wf-count wf-count-${state}${filter === state ? " on" : ""}`}
                    data-filter={state} aria-pressed={filter === state}
                    onClick={() => toggleFilter(state)}>
                    <b>{counts[state]}</b><span>{WORKFLOOR_STATE_LABEL[state].toLowerCase()}</span>
                  </button>
                ))}
                <span className="wf-total">
                  <b>{total}</b>
                  <span>agents in {rooms.length} {rooms.length === 1 ? "room" : "rooms"}</span>
                </span>
                <span className="wf-hint">click a count to filter</span>
              </div>
              {attention.length > 0 && (
                <div className="wf-attn" role="group" aria-label="Agents needing attention">
                  <span className="wf-attn-label"><i aria-hidden="true" />Needs attention</span>
                  {attention.map(card => (
                    <button key={card.id} type="button" className="wf-attn-chip" data-id={card.id}
                      onClick={() => onOpenAgent(card.id)}>
                      <b>{card.name}</b><span> - </span><span>{card.task ?? "No active task"}</span>
                      <span className="wf-tag">{reasonTag(card)}</span>
                    </button>
                  ))}
                </div>
              )}
              <div className="wf-rooms">
                {rooms.map(room => {
                  const visible = room.cards.filter(card => filterMatches(card, filter)).length;
                  const working = room.cards.filter(card => card.state === "working").length;
                  const roomAttention = room.cards.filter(card => card.state === "attention").length;
                  return (
                    <section key={room.name}
                      className={`wf-room${filter !== "all" && visible === 0 ? " wf-room-empty" : ""}`}
                      data-zone={room.name}>
                      <div className="wf-room-head">
                        <h2>{room.name}</h2>
                        <span className="wf-rsub">{room.cards.length} agents · {working} working</span>
                        {roomAttention > 0 && (
                          <span className="wf-rfocus">
                            {roomAttention} need{roomAttention === 1 ? "s" : ""} attention
                          </span>
                        )}
                      </div>
                      <div className="wf-cards">
                        {room.cards.map(card => (
                          <Card key={card.id} card={card} dim={!filterMatches(card, filter)}
                            sinceAt={since[card.id]}
                            onOpen={() => onOpenAgent(card.id)} />
                        ))}
                      </div>
                    </section>
                  );
                })}
              </div>
            </>
          ) : status}
        </>
      )}
    </section>
  );
}
