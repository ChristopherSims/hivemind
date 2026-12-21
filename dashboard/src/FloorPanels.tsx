import React, {useEffect, useMemo, useRef, useState} from "react";
import {Maximize2, MessageSquare, MoreHorizontal, Search, X} from "lucide-react";
import {operatorLabel} from "./api";
import {AgentSettings} from "./AgentSettings";
import {AgentScreenshots} from "./AgentScreenshots";
import {AgentFrame, useAgentFrame} from "./AgentFrame";
import type {AgentScreen} from "./screens";
import {ageLabel, type StudioSnapshot} from "./agent-studio";
import {ComputerUseIcon, isComputerUseRuntime} from "./ComputerUseIcon";
import {attentionReason, pixelSprite, spriteRects, roomName, WORKFLOOR_STATE_LABEL, type WorkfloorCard,
  type WorkfloorHistoryRow, type WorkfloorRoom} from "./workfloor-model";
import {bindingBadge, bindingHistory, runtimeLabel, type AgentActivityEntry} from "./runtime-binding";
import {chatStamp, type WorkfloorChatItem} from "./workfloor-chat";

export function ActivityGlyph() {
  return <svg width="20" height="16" viewBox="0 0 10 8" shapeRendering="crispEdges" aria-hidden="true">
    <path fill="currentColor" d="M0 5h2v3H0zM3 2h2v6H3zM6 4h2v4H6zM9 0h1v8H9z"/>
  </svg>;
}

function Portrait({card}: {card: WorkfloorCard}) {
  const {rows, palette} = pixelSprite(card.id);
  const token = /^[a-z0-9_-]+$/i.test(card.colorToken) ? card.colorToken : "blue";
  return <svg className="wf-portrait" viewBox="0 0 10 11" shapeRendering="crispEdges" aria-hidden="true"
    style={{"--wf-agent": `var(--agent-${token},#7aa2ff)`} as React.CSSProperties}>
    {spriteRects(rows, palette).map((r,i) =>
      <rect key={i} x={r.x} y={r.y} width={r.w} height="1" fill={r.fill}/>)}
  </svg>;
}

type Cards = Map<string, WorkfloorCard>;
type PickAgent = (id: string) => void;

export function FloorSearch({rooms, inspect, focusRoom, close}: {
  rooms: WorkfloorRoom[]; inspect: PickAgent; focusRoom: PickAgent; close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  useEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const term = query.trim().toLowerCase();
  return <dialog className="wf-find" ref={ref} onCancel={close} aria-label="Find on floor">
    <div className="wf-row"><Search size={18}/>
      <input type="search" aria-label="Search agents, rooms and tasks" placeholder="Agents, rooms, tasks"
        value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => {
          if (e.key === "Enter") ref.current?.querySelector<HTMLButtonElement>(".wf-result")?.click();
        }}/>
      <button aria-label="Close search" onClick={close}><X size={16}/></button>
    </div>
    <div className="wf-results">
      {rooms.map(room => {
        const match = room.name.toLowerCase().includes(term);
        return <React.Fragment key={room.name}>
          {match && <button className="wf-result" onClick={() => focusRoom(room.name)}>
            <b>{room.name}</b> Room · {room.cards.length}</button>}
          {room.cards.filter(c => match || [c.id, c.name, c.roleLabel, c.task, c.tool?.name,
            ...c.agent.tasks.map(t => t.title)].join(" ").toLowerCase().includes(term)).map(c =>
            <button className="wf-result" key={c.id} onClick={() => inspect(c.id)}>
              <b>{c.name}</b> {c.task ?? c.roleLabel} · {room.name}
              {c.agent.tasks.filter(t => term && t.title?.toLowerCase().includes(term) && t.title !== c.task)
                .map(t => <small key={t.task_id}>{t.title}</small>)}
            </button>)}
        </React.Fragment>;
      })}
    </div>
    <small>Enter selects first match · Esc closes</small>
  </dialog>;
}

type Entry = {id: string; at: number; label: string};

function timeline(snapshot: StudioSnapshot, history: WorkfloorHistoryRow[], messages: WorkfloorChatItem[],
  cards: Cards): Entry[] {
  const entries = history.map(h => ({id: h.agent_id, at: h.observed_at * 1000,
    label: h.state.charAt(0).toUpperCase() + h.state.slice(1) + " · " + h.reason.replace(/^run_(?:status_)?/, "").replaceAll("_", " ")}));
  for (const a of snapshot.recent_activity) {
    if (a.at) entries.push({id: a.agent_id, at: Date.parse(a.at), label: "Reported · " + a.label});
  }
  for (const m of messages) {
    const dest = m.to ? cards.get(m.to)?.name ?? m.to : "floor";
    entries.push({id: m.kind === "operator" ? m.to ?? "" : m.from, at: Date.parse(m.created_at),
      label: m.kind === "operator" ? "Message from " + operatorLabel(m) : "Message to " + dest});
  }
  return entries.filter(e => cards.has(e.id) && Number.isFinite(e.at)).sort((a,b) => b.at - a.at);
}

export function FloorPanel({role, refresh, snapshot, history, messages, activity, cards, selected, inspect, close, back,
  message, open, task, menu, links, toggleLinks, project, liveScreen, onLiveScreen}: {
  role: string; refresh: () => void; snapshot: StudioSnapshot; history: WorkfloorHistoryRow[]; messages: WorkfloorChatItem[];
  activity?: ReadonlyMap<string, AgentActivityEntry>;
  cards: Cards; selected?: WorkfloorCard; inspect: PickAgent; close: () => void; back: () => void;
  message: PickAgent; open: PickAgent; task?: PickAgent; menu: (id: string, x: number, y: number) => void;
  links: boolean; toggleLinks: () => void;
  project: string; liveScreen?: AgentScreen | null;
  /** Opens the enlarged live view overlay for one agent (clicking the panel frame). */
  onLiveScreen?: (agentId: string) => void;
}) {
  const events = useMemo(() => timeline(snapshot, history, messages, cards), [snapshot, history, messages, cards]);
  const alerts = [...cards.values()].filter(c => c.state === "attention")
    .sort((a,b) => Number(b.agent.status === "failed") - Number(a.agent.status === "failed"));
  const a = selected?.agent;
  const selectedBadge = selected ? bindingBadge(selected.runtimeBinding) : null;
  const selectedComputerUse = selected ? (isComputerUseRuntime(selected.agent.runtime)
    || isComputerUseRuntime(selected.runtimeBinding.binding?.runtime)) : false;
  const panelFrame = useAgentFrame(liveScreen ?? null, selected?.id ?? "");
  const panelName = a ? a.display_name ?? a.id : "";
  const panelCaption = panelFrame.state === "loaded" && liveScreen
    ? `Runtime-provided frame · ${ageLabel(liveScreen.updated_at)} · not evidence`
    : panelFrame.state === "failed"
      ? "Runtime-provided frame · unavailable · not evidence"
      : "Runtime-provided frame · none yet · not evidence";
  const selectedHistory = selected ? bindingHistory(activity?.get(selected.id)) : [];
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.scrollTo(0, 0);
    if (selected) ref.current?.focus({preventScroll: true});
  }, [selected?.id]);
  return <aside className="wf-panel" aria-label={selected ? "Agent inspector" : "Floor activity"}
    ref={ref} tabIndex={-1}>
    <div className="wf-row wf-panel-head">
      <button onClick={back} disabled={!selected}><ActivityGlyph/> Activity</button>
      <button onClick={close} aria-label="Close panel"><X size={17}/></button>
    </div>
    {selected && a ? <>
      <h2><Portrait card={selected}/> {selected.name}<ComputerUseIcon runtime={a.runtime}
        bindingRuntime={selected.runtimeBinding.binding?.runtime}
        state={selected.runtimeBinding.binding?.state} /></h2>
      <p>{selected.roleLabel} · {roomName(a)}</p>
      <strong data-state={selected.state}>{WORKFLOOR_STATE_LABEL[selected.state]}
        {selected.state === "attention" && " · " + attentionReason(selected)}</strong>
      <p>Heartbeat · {a.presence} {a.run_status && " / Run · " + a.run_status}</p>
      {/* Live screen sits above Runtime binding and Settings so the frame and its
          provenance caption are visible without scrolling when a station is clicked. */}
      <div className="wf-live-screen" data-testid="wf-panel-screen" data-frame-state={panelFrame.state}>
        <h3>Live screen</h3>
        <button type="button" className="wf-live-screen-open"
          aria-label={`Open live view for ${panelName}`}
          onClick={() => onLiveScreen?.(a.id)}>
          <AgentFrame project={project} agentId={a.id} agentName={panelName}
            screen={liveScreen ?? null} frame={panelFrame}
            imgClassName="wf-live-screen-img" emptyClassName="wf-live-screen-empty"
            alt={liveScreen?.alt_text || `Live screen of ${panelName}`} />
          <span className="wf-live-screen-hint" aria-hidden="true">
            <Maximize2 size={11}/> Open live view
          </span>
        </button>
        <small>{panelCaption}</small>
      </div>
      {selectedBadge && <>
        <h3>Runtime binding</h3>
        <p data-testid="wf-runtime-detail"
          data-runtime-state={selectedComputerUse ? "computer-use" : selectedBadge.kind}>
          {selectedComputerUse ? "Runtime · NOCA computer-use" : `Runtime · ${selectedBadge.label}`}
          {selected.runtimeBinding.binding && selected.runtimeBinding.kind === "bound" && <>
            {selected.runtimeBinding.binding.mode && ` · ${selected.runtimeBinding.binding.mode}`}
            {selected.runtimeBinding.binding.role && ` · ${selected.runtimeBinding.binding.role}`}
            {selected.runtimeBinding.binding.model && ` · ${selected.runtimeBinding.binding.model}`}
            {selected.runtimeBinding.binding.adapter_version && ` · adapter ${selected.runtimeBinding.binding.adapter_version}`}
          </>}
          {selected.runtimeBinding.binding && selected.runtimeBinding.kind === "unbound"
            && ` · last binding ${runtimeLabel(selected.runtimeBinding.binding.runtime)} (${selected.runtimeBinding.binding.state ?? "state unknown"})`}
        </p>
        {selectedHistory.length > 0 && (
          <ul className="wf-runtime-history" data-testid="wf-runtime-history" aria-label="Recent runtime bindings">
            {selectedHistory.slice(0, 6).map((item, index) => (
              <li key={`${item.run_id || "run"}-${index}`} data-binding-state={item.binding.state ?? undefined}>
                <b>{runtimeLabel(item.binding.runtime)}</b> · {item.binding.state ?? "state unknown"}
                {item.binding.mode ? ` · ${item.binding.mode}` : ""}
                {item.binding.role ? ` · ${item.binding.role}` : ""}
                {item.binding.model ? ` · ${item.binding.model}` : ""}
                {item.binding.adapter_version ? ` · adapter ${item.binding.adapter_version}` : ""}
              </li>
            ))}
          </ul>
        )}
      </>}
      <div className="wf-row">
        <button onClick={() => message(a.id)}><MessageSquare size={14}/> Message</button>
        <button onClick={() => open(a.id)}>Open agent</button>
        <button aria-label="Agent actions" onClick={e => {
          const r = e.currentTarget.getBoundingClientRect();
          menu(a.id, r.left, r.bottom);
        }}><MoreHorizontal size={16}/></button>
      </div>
      <AgentSettings key={a.id} agent={a.id} canEdit={role === "admin"} refresh={refresh}/>
      <h3>Current task</h3>
      <b>{selected.task ?? "No title reported"}</b>
      {a.current_task && <p>{a.current_task.status} · {selected.progress === null
        ? "PROGRESS UNKNOWN" : selected.progress + "% self-reported"}</p>}
      {task && a.current_task && <button onClick={() => task(a.current_task!.id)}>View task</button>}
      {task && a.tasks.filter(t => t.task_id !== a.current_task?.id).map(t =>
        <button key={t.task_id} onClick={() => task(t.task_id)}>{t.title} · {t.status}</button>)}
      <h3>Agent report</h3>
      <p>Tool · {selected.tool ? selected.tool.name + " / " + selected.tool.state : "Unknown"}</p>
      <p>{a.summary ?? a.current_task?.summary ?? a.recent_activity?.label ?? selected.tool?.detail ?? "No summary reported"}</p>
      {a.recent_edits.map((edit,i) => <p key={i}>{edit.change} {edit.path}
        {edit.at && " · " + ageLabel(edit.at)}</p>)}
      <AgentScreenshots screenshots={a.screenshots} compact/>
      <button aria-pressed={links} onClick={toggleLinks}>Show recent connections</button>
    </> : alerts.length > 0 && <>
      <h3>Needs attention · {alerts.length}</h3>
      {alerts.map(c => <button key={c.id} className="wf-result wf-alert" data-failed={c.agent.status === "failed"} onClick={() => inspect(c.id)}>
        <Portrait card={c}/><b>{c.name}</b> {attentionReason(c)}</button>)}
    </>}
    <h3>{selected ? "State and activity" : "Recent activity"}</h3>
    <div className="wf-events">
      {events.filter(e => !selected || e.id === selected.id).slice(0, 60).map((event,i) =>
        <button className="wf-result" key={i} onClick={() => inspect(event.id)}>
          <Portrait card={cards.get(event.id)!}/>
          <time title={new Date(event.at).toLocaleString()}>{chatStamp(new Date(event.at).toISOString())}</time>
          <b>{cards.get(event.id)?.name}</b>{event.label}
        </button>)}
    </div>
  </aside>;
}
