/**
 * Workfloor view: the live agent roster as rooms of state-sorted agent cards.
 *
 * Every number and label comes from the studio projection through the pure
 * workfloor model; the view never shows an unmeasured value as zero. Clicking an
 * agent opens the real agent tab through `onOpenAgent`. The theme (Studio or
 * Neon) is one per-browser preference attribute on the root; CSS swaps the look.
 */
import React, {useEffect, useMemo, useState} from "react";
import "@fontsource/press-start-2p/400.css";
import "@fontsource/vt323/400.css";
import "./workfloor.css";
import {ageLabel} from "./agent-studio";
import {useStudio} from "./useStudio";
import {
  buildRooms, filterMatches, pixelSprite, readWorkfloorTheme, ringFraction, stateCounts,
  writeWorkfloorTheme, WORKFLOOR_STATES, WORKFLOOR_STATE_LABEL, WORKFLOOR_THEMES,
  type WorkfloorCard, type WorkfloorFilter, type WorkfloorTheme,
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

function Card({card, dim, onOpen}: {card: WorkfloorCard; dim: boolean; onOpen: () => void}) {
  const last = card.lastActiveAt ? ageLabel(card.lastActiveAt) : "no recent activity";
  const label = `${card.name}, ${card.role}: ${WORKFLOOR_STATE_LABEL[card.state]}. ${card.task ?? card.line}`;
  const sprite = pixelSprite(card.id);
  return (
    <button type="button" className={`wf-card wf-${card.state}${dim ? " wf-dim" : ""}`}
      data-id={card.id} data-state={card.state} aria-label={label} onClick={onOpen}
      style={agentStyle(card)}>
      <span className="wf-avatar wf-avatar-initials">{card.initials}</span>
      <span className="wf-avatar wf-avatar-pixel" aria-hidden="true">
        <svg viewBox="0 0 8 8" shapeRendering="crispEdges" width="34" height="34">
          {sprite.flatMap((row, y) => [...row].map((ch, x) => ch === "." ? null :
            <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1"
              className={ch === "#" ? "wf-px-ink" : ch === "o" ? "wf-px-accent" : "wf-px-color"} />))}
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
        </span>
      </span>
    </button>
  );
}

export function Workfloor({project, role, refreshVersion = 0, permissionKey = "",
  onError, onOpenAgent}: WorkfloorProps) {
  const studio = useStudio({
    project, refreshVersion, permissionKey: JSON.stringify([role, permissionKey]), onError});
  const [theme, setTheme] = useState<WorkfloorTheme>(() => readWorkfloorTheme(window.localStorage));
  const [filter, setFilter] = useState<WorkfloorFilter>("all");

  useEffect(() => { writeWorkfloorTheme(window.localStorage, theme); }, [theme]);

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

  return (
    <section className="workfloor" data-wf-theme={theme} aria-label="Workfloor">
      <div className="wf-head">
        <h1 className="wf-title">Workfloor</h1>
        <span className="wf-live" data-on={fresh ? "true" : "false"}><i aria-hidden="true" />LIVE</span>
        {snapshot && <span className="wf-updated">updated {ageLabel(snapshot.generated_at)}</span>}
        <div className="wf-theme" role="group" aria-label="Workfloor theme">
          {WORKFLOOR_THEMES.map(name => (
            <button key={name} type="button" aria-pressed={theme === name}
              onClick={() => setTheme(name)}>{THEME_LABEL[name]}</button>
          ))}
        </div>
      </div>
      {studio.loading && !snapshot
        ? <p className="wf-state" role="status">Loading workfloor…</p>
        : !snapshot && studio.error
          ? <div className="wf-error" role="alert">
              <p>{studio.error}</p>
              <button type="button" onClick={() => void studio.refresh()}>Retry</button>
            </div>
          : !snapshot
            ? <p className="wf-state" role="status">Loading workfloor…</p>
            : total === 0
              ? <div className="wf-empty">
                  <p>No agents in this project yet.</p>
                  <p>Provision an agent and it appears here.</p>
                </div>
              : <>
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
                                onOpen={() => onOpenAgent(card.id)} />
                            ))}
                          </div>
                        </section>
                      );
                    })}
                  </div>
                </>}
    </section>
  );
}
