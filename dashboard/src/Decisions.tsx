import React, {useEffect, useRef, useState} from "react";
import {createPortal} from "react-dom";
import {api, ApiError} from "./api";
import "./decisions.css";

type Ref = {kind: string; id: string; revision: number};
type EffectiveStrategy = {mode:string|null; max_mode:string; min_confidence:number; min_margin:number; available:boolean};
type Effective = {mode:string; strategies:Record<string,EffectiveStrategy>};
type Settings = {revision:number; mode:string; profile:string; strategies:Record<string,string>;
  background?:boolean; demo_agents?:string[]; effective?:Effective};
type StrategyPolicy = {sources:string[]; max_mode:string; min_confidence?:number; min_margin?:number};
type Status = {enabled:boolean; profiles:Record<string,{model:string; revision:string; strategies:string[]}>;
  strategies:Record<string,StrategyPolicy>};
export type Flight = {decision_id:string; strategy:string; mode:string; status:string; agent_id?:string; origin_agent_id?:string; demo?:boolean};
type Pair = {agent_id:string; run_id:string};
type Metrics = {count:number; p95_ms:number|null; observed_assignments:number; matching_assignments:number};
type TestResult = {choice?:string; status:string; reason?:string; latency_ms:number};
type Result = Omit<Flight,"decision_id"> & {id:string; source:Ref; profile:string; model_revision:string; ingestion_seq:number;
  actual?:Pair & {outcome?:string}; reasoning?:{runtime?:string; model?:string; review?:string};
  scores?:Record<string,number>; margin?:number;
  recommendation?:Pair|string; baseline?:Pair; confidence?:number; latency_ms:number; updated_at:string; reason?:string};

const MODES = ["off", "shadow", "advisory", "automatic"];
const PAGE_SIZE = 50;
const AUTOMATIC_NOTE = "Automatic requires agent routing selected with a maximum mode of automatic.";

function choice(value?:Pair|string) {
  return !value ? "None" : typeof value === "string" ? value : value.agent_id + " / " + value.run_id;
}
const label = (s:string) => s.replaceAll("_"," ");
function formKey(mode:string|undefined, profile:string|undefined, strategies:Record<string,string>|undefined) {
  return JSON.stringify([mode, profile, Object.entries(strategies ?? {}).sort(([a],[b])=>a.localeCompare(b))]);
}
function modeRank(mode?:string|null) {
  const index = MODES.indexOf(mode ?? "");
  return index < 0 ? 0 : index;
}
function observed(r:Result) {
  return r.actual ? r.actual.agent_id + " / " + r.actual.run_id : "";
}
/** A row disagrees when the observed assignment differs from the suggestion or the baseline. */
function disagreements(r:Result) {
  const found:string[] = [];
  const actual = observed(r);
  if (!actual) return found;
  if (r.recommendation != null && choice(r.recommendation) !== actual) found.push("Differs from suggestion");
  if (r.baseline && actual !== choice(r.baseline)) found.push("Differs from baseline");
  return found;
}
/** Paired comparisons compare two memories, a task with a memory, or the same kind for duplicate detection. */
function otherKindFor(strategy:string, refKind:string) {
  return strategy === "duplicate" ? refKind : "memory";
}

export function Decisions({project, source, replay, focus, children}: {
  project:string; source?:Ref; replay?:(f:Flight)=>void; focus?:string; children?:React.ReactNode;
}) {
  const [open,setOpen] = useState(false);
  return <>
    <button type="button" aria-label="Decisions" title="Decisions" className="outline-button decision-trigger"
      onClick={()=>setOpen(true)}>{children ?? "Decisions"}</button>
    {open && createPortal(<Inspector key={JSON.stringify([project,source])} project={project} source={source}
      replay={replay} focus={focus} close={()=>setOpen(false)}/>,document.body)}
  </>;
}

function Inspector({project, source, close, replay, focus}: {
  project:string; source?:Ref; close:()=>void; replay?:(f:Flight)=>void; focus?:string;
}) {
  const root = useRef<HTMLDialogElement>(null);
  const base = "projects/" + encodeURIComponent(project) + "/";
  const [status,setStatus] = useState<Status>();
  const [settings,setSettings] = useState<Settings>();
  const [rows,setRows] = useState<Result[]>([]);
  const [metrics,setMetrics] = useState<Metrics>();
  const [models,setModels] = useState("");
  const [note,setNote] = useState("");
  const [busy,setBusy] = useState(false);
  const [filter,setFilter] = useState("");
  const [sourceQuery,setSourceQuery] = useState("");
  const [modeFilter,setModeFilter] = useState("");
  const [statusFilter,setStatusFilter] = useState("");
  const [disagreeOnly,setDisagreeOnly] = useState(false);
  const [focusId,setFocusId] = useState(focus ?? "");
  const [exhausted,setExhausted] = useState(false);
  const [savedForm,setSavedForm] = useState("");
  const [strategy,setStrategy] = useState("");
  const [ref,setRef] = useState(source ?? {kind:"task",id:"",revision:1});
  const [other,setOther] = useState({kind:"memory",id:"",revision:1});
  const [effects,setEffects] = useState(()=>localStorage.getItem("decision-fx") !== "off");
  async function run(action:()=>Promise<void>) {
    setBusy(true); setNote("");
    try { await action(); } catch (e) { setNote(e instanceof Error ? e.message : "Unavailable"); }
    finally { setBusy(false); }
  }
  async function refresh() {
    const [catalog,prefs,history,stats] = await Promise.all([api<Status>("decision-engine/status"),
      api<Settings>(base+"decision-settings"),api<Result[]>(base+"decisions"),api<Metrics>(base+"decisions:metrics")]);
    setMetrics(stats);
    setStatus(catalog); setSettings(prefs); setRows(history);
    setSavedForm(formKey(prefs.mode, prefs.profile, prefs.strategies));
    setExhausted(!Array.isArray(history) || history.length < PAGE_SIZE);
  }
  async function save() {
    setBusy(true); setNote("");
    const requested = settings!.mode;
    try {
      const saved = await api<Settings>(base+"decision-settings","PUT",{profile:settings!.profile,mode:requested,
        background:settings!.background??false,strategies:settings!.strategies,expected_revision:settings!.revision});
      // Keep the demo agents when the server omits them so the Demo fairy flight stays available.
      const merged: Settings = {...saved, demo_agents: saved.demo_agents ?? settings!.demo_agents};
      setSettings(merged);
      setSavedForm(formKey(merged.mode, merged.profile, merged.strategies));
      const effectiveMode = merged.effective?.mode ?? saved.mode;
      if (merged.mode !== requested) {
        setNote("Saved · mode reset to " + merged.mode + " because models, strategies or trusted policy changed");
      } else {
        setNote("Saved · effective mode " + effectiveMode + (modeRank(effectiveMode) < modeRank(requested)
          ? " · clamped by policy from requested mode " + requested : ""));
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 412) {
        try {
          const latest = await api<Settings>(base+"decision-settings");
          setSettings({...latest, demo_agents: latest.demo_agents ?? settings!.demo_agents});
          setSavedForm(formKey(latest.mode, latest.profile, latest.strategies));
        } catch { /* keep the note below so the operator can retry after the refresh */ }
        setNote("Settings changed elsewhere; review and save again.");
      } else {
        setNote(e instanceof Error ? e.message : "Unavailable");
      }
    } finally { setBusy(false); }
  }
  useEffect(()=>{
    const node=root.current!;
    const previous = document.body.style.overflow;
    node.showModal();
    document.body.style.overflow = "hidden";
    void run(refresh);
    return ()=>{document.body.style.overflow = previous;node.close();};
  },[]);
  const choices=Object.keys(settings?.strategies ?? {}).filter(s=>status?.strategies[s]?.sources.includes(ref.kind));
  const selected=choices.includes(strategy)?strategy:choices[0];
  const paired=["context","conflict","duplicate"].includes(selected ?? "");
  useEffect(()=>{
    if (!paired) return;
    const kind = otherKindFor(selected ?? "", ref.kind);
    setOther(prev => prev.kind === kind ? prev : {...prev, kind});
  },[paired, selected, ref.kind]);
  const strategyKeys = (()=>{
    const keys = new Set<string>(Object.keys(settings?.strategies ?? {}));
    for (const key of Object.keys(status?.strategies ?? {})) keys.add(key);
    return [...keys];
  })();
  const automaticAllowed = Object.hasOwn(settings?.strategies ?? {}, "agent_routing")
    && status?.strategies.agent_routing?.max_mode === "automatic";
  const dirty = savedForm !== "" && savedForm !== formKey(settings?.mode, settings?.profile, settings?.strategies);
  const effectiveMode = settings?.effective?.mode;
  const clampedByPolicy = !dirty && !!effectiveMode && modeRank(effectiveMode) < modeRank(settings?.mode);
  const modes = Array.from(new Set([...MODES.filter(m=>m!=="off"), ...rows.map(r=>r.mode)]));
  const statuses = Array.from(new Set(["recommended","fallback","abstained", ...rows.map(r=>r.status)]));
  const visible=rows.filter(r=>(!source || r.source.id===source.id) &&
    (!focusId || r.id===focusId) &&
    (!modeFilter || r.mode===modeFilter) &&
    (!statusFilter || r.status===statusFilter) &&
    (!sourceQuery.trim() || r.source.id.toLowerCase().includes(sourceQuery.trim().toLowerCase())) &&
    (!disagreeOnly || disagreements(r).length>0) &&
    [r.strategy,r.profile,r.source.id,r.mode,r.status].join(" ").toLowerCase().includes(filter.toLowerCase()));
  function reference(r:Ref,change:(v:Ref)=>void) {
    return <div className="dc-row">
      <select aria-label="Source kind" value={r.kind} onChange={e=>change({...r,kind:e.target.value})}>
        {["task","taskboard_task","memory","artifact","goal","message","workfloor_message"].map(k=><option key={k}>{k}</option>)}</select>
      <input placeholder="Resource ID" aria-label="Source ID" value={r.id} onChange={e=>change({...r,id:e.target.value})}/>
      <label>Revision <input type="number" min={1} value={r.revision} onChange={e=>change({...r,revision:+e.target.value})}/></label>
    </div>;
  }
  return <dialog ref={root} className="dc-panel" aria-label="Workspace decisions" onCancel={close}
    onClick={e=>{
      if(e.target!==e.currentTarget) return;
      const r=e.currentTarget.getBoundingClientRect();
      if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom) close();
    }}>
    <header><strong>Decisions</strong><button onClick={close}>Close</button></header>
    <div role="status">{note || (busy?"Working...":"")}</div>
    {status && settings && <>
      <p>{status.enabled ? "Local inference allowed" : "Inference disabled by server policy"} · Baseline fallback</p>
      <fieldset disabled={busy}><legend>Workspace settings</legend>
        {Object.keys(status.profiles).length>2 && <input type="search" placeholder="Find a model"
          aria-label="Find a model" value={models} onChange={e=>setModels(e.target.value)}/>}
        <div className="dc-row"><label>Decision model <select value={settings.profile}
          onChange={e=>setSettings({...settings,profile:e.target.value})}>
          {!status.profiles[settings.profile] && <option value={settings.profile}>{settings.profile} (unavailable)</option>}
          {Object.entries(status.profiles).filter(([id,p])=>id===settings.profile||
            (id+" "+p.model).toLowerCase().includes(models.toLowerCase())).map(([id,p])=>
            <option key={id} value={id}>{id} / {p.model}</option>)}
        </select></label>
        <label>Mode <select value={settings.mode} onChange={e=>setSettings({...settings,mode:e.target.value})}>
          {MODES.map(m=><option key={m} value={m}
            disabled={(m!=="off"&&!status.enabled)||(m==="automatic"&&!automaticAllowed)}
            title={m==="automatic"&&!automaticAllowed?AUTOMATIC_NOTE:undefined}>{m}</option>)}
        </select></label></div>
        <small>Model revision {status.profiles[settings.profile]?.revision ?? "unavailable"} · Settings revision {settings.revision}.
          Changing models or strategies resets active use to shadow.</small>
        <small>Laya requires a trusted loopback inference service provisioned locally. TAMEV requires a local weights
          directory configured on the server. Inference stays off until it is enabled and saved here.</small>
        {clampedByPolicy && <p className="dc-note">Policy clamps the requested {settings.mode} mode to the effective {effectiveMode} mode.</p>}
        {settings.mode==="automatic" && !automaticAllowed && <p className="dc-note">{AUTOMATIC_NOTE}</p>}
        {strategyKeys.map(k=>{
          const policy = status.strategies[k];
          const enabled = Object.hasOwn(settings.strategies,k);
          const eff = settings.effective?.strategies?.[k];
          const supported = Object.entries(status.profiles).filter(([,p])=>p.strategies.includes(k));
          const override = settings.strategies[k];
          const maxMode = policy ? (k!=="agent_routing"&&policy.max_mode==="automatic"?"advisory":policy.max_mode) : "";
          const effectiveText = eff && !dirty ? (eff.available
            ? "effective " + (eff.mode ?? "off") + " · min confidence " + eff.min_confidence +
              (eff.min_margin > 0 ? " · min margin " + eff.min_margin : "")
            : "effective unavailable") : "";
          const rowClamped = !dirty && !!eff?.mode && modeRank(eff.mode) < modeRank(settings.mode);
          return <div className={"dc-row" + (policy ? "" : " dc-unavailable")} key={k}>
            <label><input type="checkbox" checked={enabled} onChange={e=>{
              const next={...settings.strategies};
              if(e.target.checked) next[k]=""; else delete next[k];
              setSettings({...settings,strategies:next});
            }}/> {label(k)}{policy ? " · up to " + maxMode : " · unavailable (policy disabled)"}{effectiveText ? " · " + effectiveText : ""}</label>
            {enabled && policy && <select aria-label={label(k)+" model"} value={override}
              onChange={e=>setSettings({...settings,strategies:{...settings.strategies,[k]:e.target.value}})}>
              <option value="">Workspace model</option>
              {override && !supported.some(([id])=>id===override) &&
                <option value={override}>{override} (unavailable)</option>}
              {supported.map(([id])=><option key={id}>{id}</option>)}
            </select>}
            {rowClamped && <small>Clamped below the requested {settings.mode} mode: effective {eff?.mode}.</small>}
          </div>;
        })}
        <p><label><input type="checkbox" checked={settings.background??false}
          onChange={e=>setSettings({...settings,background:e.target.checked})}/>
          Evaluate recent items in the background, including existing records for enabled strategies.
          Pair comparisons stay manual.</label></p>
        <div className="dc-row"><button disabled={!status.enabled} onClick={()=>void run(async()=>{
          const test=await api<TestResult>(base+"decision-settings:test","POST",{profile:settings.profile});
          const detail = test.reason ? test.status + " / " + test.reason : test.status;
          setNote((test.choice==="red"?"Synthetic test passed":"Test failed ("+detail+")")+" · "+test.latency_ms+" ms");
        })}>Test model</button>
        <button className="dc-primary" onClick={()=>void save()}>Save settings</button></div>
      </fieldset>
      <label><input type="checkbox" checked={effects} onChange={e=>{
        localStorage.setItem("decision-fx",e.target.checked?"on":"off");setEffects(e.target.checked);
      }}/> Fairy effects on this device</label>
      {replay && settings.demo_agents?.length===2 && <button onClick={()=>{
        close();replay({decision_id:"demo",demo:true,strategy:"agent_routing",mode:"advisory",status:"recommended",
          origin_agent_id:settings.demo_agents?.[0],agent_id:settings.demo_agents?.[1]});
      }}>Demo fairy flight</button>}
      {status.enabled && settings.mode!=="off" && <fieldset disabled={busy}><legend>Evaluate saved configuration</legend>
        {source?<p>{source.kind} {source.id} · revision {source.revision}</p>:reference(ref,setRef)}
        {paired && reference(other,setOther)}
        <div className="dc-row"><select aria-label="Strategy" value={selected ?? ""} onChange={e=>setStrategy(e.target.value)}>
          {choices.map(k=><option value={k} key={k}>{label(k)}</option>)}</select>
          <button disabled={!selected||!ref.id||(paired&&!other.id)} onClick={()=>void run(async()=>{
            const row=await api<Result>(base+"decisions:evaluate","POST",{strategy:selected,source:ref,...(paired?{other}:{})});
            setRows([row,...rows]);setNote(row.status+" / "+choice(row.recommendation));
          })}>Evaluate</button></div>
      </fieldset>}
      <div className="dc-row"><strong>Recent decisions · {visible.length}</strong>
        <button disabled={busy} onClick={()=>void run(refresh)}>Refresh</button></div>
      {metrics && <p>Metrics · correlation over the newest 200 visible records · sample {metrics.count} · p95 {metrics.p95_ms==null?"unknown":metrics.p95_ms+" ms"} ·
        {" "}{metrics.observed_assignments ? metrics.matching_assignments+" of "+metrics.observed_assignments+
        " observed assignments matched":"No observed assignments"} · Matching assignments are a correlation, not a measured improvement.</p>}
      {focusId && <p className="dc-focus">Tracing decision {focusId}
        {" "}<button type="button" onClick={()=>setFocusId("")}>Clear focus</button></p>}
      <div className="dc-row dc-filters">
        <input aria-label="Filter decisions" placeholder="Filter by model, source, status or strategy" value={filter}
          onChange={e=>setFilter(e.target.value)}/>
        <input type="search" aria-label="Search source ID" placeholder="Search source ID" value={sourceQuery}
          onChange={e=>setSourceQuery(e.target.value)}/>
        <select aria-label="Filter by mode" value={modeFilter} onChange={e=>setModeFilter(e.target.value)}>
          <option value="">Any mode</option>
          {modes.map(m=><option key={m} value={m}>{m}</option>)}
        </select>
        <select aria-label="Filter by status" value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}>
          <option value="">Any status</option>
          {statuses.map(s=><option key={s} value={s}>{label(s)}</option>)}
        </select>
        <label><input type="checkbox" checked={disagreeOnly} onChange={e=>setDisagreeOnly(e.target.checked)}/>
          Show disagreements only</label>
      </div>
      {visible.map(r=>{
        const diffs = disagreements(r);
        return <article key={r.id} data-focus={r.id===focusId ? "true" : undefined}>
          <strong>{label(r.strategy)} / {r.status}</strong>
          <p>{r.mode} · {r.profile} · {r.latency_ms} ms · {new Date(r.updated_at).toLocaleString()}</p>
          <p>{r.source.id} · Model revision {r.model_revision}</p>
          {r.baseline && <p>Baseline {choice(r.baseline)}</p>}
          {r.actual && <p>Observed assignment {choice(r.actual)} · {r.actual.outcome??"outcome unknown"}</p>}
          {diffs.length>0 && <p className="dc-disagree">{diffs.join(" · ")}</p>}
          {r.reasoning && <p>Reasoning route {r.reasoning.review??(r.reasoning.runtime+" / "+r.reasoning.model)}</p>}
          <p>Suggestion {choice(r.recommendation)} · Confidence {r.confidence==null?"unknown":Math.round(r.confidence*100)+"%"}</p>
          {r.reason && <p>{label(r.reason)}</p>}
          {r.margin!=null && <p>Winning margin {(r.margin*100).toFixed(1)} percentage points</p>}
          {r.scores && <details><summary>Model scores</summary>
            {Object.entries(r.scores).sort((a,b)=>b[1]-a[1]).map(([k,v])=>
              <p key={k}>{label(k)} · {(v*100).toFixed(1)}%</p>)}</details>}
          {replay&&<button onClick={()=>{close();replay({...r,decision_id:r.id,
            agent_id:typeof r.recommendation==="object"?r.recommendation?.agent_id:undefined});}}>Replay fairy</button>}
        </article>;
      })}
      {rows.length>=PAGE_SIZE && !exhausted && <button disabled={busy} onClick={()=>void run(async()=>{
        const more=await api<Result[]>(base+"decisions?before="+rows[rows.length-1].ingestion_seq);
        if(more.length<PAGE_SIZE) setExhausted(true);
        if(!more.length) setNote("End of recent decisions");
        setRows([...rows,...more]);
      })}>Load earlier decisions</button>}
    </>}
  </dialog>;
}
