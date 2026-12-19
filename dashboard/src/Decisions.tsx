import React, {useEffect, useRef, useState} from "react";
import {createPortal} from "react-dom";
import {api} from "./api";
import "./decisions.css";

type Ref = {kind: string; id: string; revision: number};
type Settings = {revision:number; mode:string; profile:string; strategies:Record<string,string>; background?:boolean; demo_agents?:string[]};
type Status = {enabled:boolean; profiles:Record<string,{model:string; revision:string; strategies:string[]}>;
  strategies:Record<string,{sources:string[]; max_mode:string; min_confidence:number}>};
export type Flight = {decision_id:string; strategy:string; mode:string; status:string; agent_id?:string; origin_agent_id?:string; demo?:boolean};
type Pair = {agent_id:string; run_id:string};
type Metrics = {count:number; p95_ms:number|null; observed_assignments:number; matching_assignments:number};
type Result = Omit<Flight,"decision_id"> & {id:string; source:Ref; profile:string; model_revision:string; ingestion_seq:number;
  actual?:Pair & {outcome?:string}; reasoning?:{runtime?:string; model?:string; review?:string};
  scores?:Record<string,number>; margin?:number;
  recommendation?:Pair|string; baseline?:Pair; confidence?:number; latency_ms:number; updated_at:string; reason?:string};

function choice(value?:Pair|string) {
  return !value ? "None" : typeof value === "string" ? value : value.agent_id + " / " + value.run_id;
}
const label = (s:string) => s.replaceAll("_"," ");
export function Decisions({project, source, replay, children}: {
  project:string; source?:Ref; replay?:(f:Flight)=>void; children?:React.ReactNode;
}) {
  const [open,setOpen] = useState(false);
  return <>
    <button type="button" aria-label="Decisions" title="Decisions" className="outline-button decision-trigger"
      onClick={()=>setOpen(true)}>{children ?? "Decisions"}</button>
    {open && createPortal(<Inspector key={JSON.stringify([project,source])} project={project} source={source}
      replay={replay} close={()=>setOpen(false)}/>,document.body)}
  </>;
}

function Inspector({project, source, close, replay}: {
  project:string; source?:Ref; close:()=>void; replay?:(f:Flight)=>void;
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
  }
  useEffect(()=>{
    const node=root.current!;
    node.showModal();
    void run(refresh);
    return ()=>node.close();
  },[]);
  const choices=Object.keys(settings?.strategies ?? {}).filter(s=>status?.strategies[s]?.sources.includes(ref.kind));
  const selected=choices.includes(strategy)?strategy:choices[0];
  const paired=["context","conflict","duplicate"].includes(selected);
  const visible=rows.filter(r=>(!source || r.source.id===source.id) &&
    [r.strategy,r.profile,r.source.id,r.mode,r.status].join(" ").toLowerCase().includes(filter.toLowerCase()));
  function reference(r:Ref,change:(v:Ref)=>void) {
    return <div className="dc-row">
      <select aria-label="Source kind" value={r.kind} onChange={e=>change({...r,kind:e.target.value})}>
        {["task","taskboard_task","memory","artifact","goal","message","workfloor_message"].map(k=><option key={k}>{k}</option>)}</select>
      <input placeholder="Resource ID" aria-label="Source ID" value={r.id} onChange={e=>change({...r,id:e.target.value})}/>
      <label>Revision <input type="number" min={1} value={r.revision} onChange={e=>change({...r,revision:+e.target.value})}/></label>
    </div>;
  }
  return <dialog ref={root} className="dc-panel" aria-label="Workspace decisions" onCancel={close}>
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
          {["off","shadow","advisory","automatic"].map(m=><option key={m} disabled={m!=="off"&&!status.enabled}>{m}</option>)}
        </select></label></div>
        <small>Revision {status.profiles[settings.profile]?.revision ?? "unavailable"}. Changing models or strategies resets active use to shadow.</small>
        {Object.entries(status.strategies).map(([k,v])=><div className="dc-row" key={k}>
          <label><input type="checkbox" checked={Object.hasOwn(settings.strategies,k)} onChange={e=>{
            const next={...settings.strategies};
            if(e.target.checked) next[k]=""; else delete next[k];
            setSettings({...settings,strategies:next});
          }}/> {label(k)} · up to {k!=="agent_routing"&&v.max_mode==="automatic"?"advisory":v.max_mode}</label>
          {Object.hasOwn(settings.strategies,k)&&<select aria-label={label(k)+" model"} value={settings.strategies[k]}
            onChange={e=>setSettings({...settings,strategies:{...settings.strategies,[k]:e.target.value}})}>
            <option value="">Workspace model</option>
            {Object.entries(status.profiles).filter(([,p])=>p.strategies.includes(k)).map(([id])=><option key={id}>{id}</option>)}
          </select>}
        </div>)}
        <p><label><input type="checkbox" checked={settings.background??false}
          onChange={e=>setSettings({...settings,background:e.target.checked})}/>
          Evaluate recent items in the background, including existing records for enabled strategies.
          Pair comparisons stay manual.</label></p>
        <div className="dc-row"><button disabled={!status.enabled} onClick={()=>void run(async()=>{
          const test=await api<{choice?:string;status:string;latency_ms:number}>(base+"decision-settings:test","POST",{profile:settings.profile});
          setNote((test.choice==="red"?"Synthetic test passed":"Test failed ("+test.status+")")+" · "+test.latency_ms+" ms");
        })}>Test model</button>
        <button className="dc-primary" onClick={()=>void run(async()=>{
          const saved=await api<Settings>(base+"decision-settings","PUT",{profile:settings.profile,mode:settings.mode,
            background:settings.background??false,strategies:settings.strategies,expected_revision:settings.revision});
          setSettings(saved);setNote("Saved in "+saved.mode+" mode");
        })}>Save settings</button></div>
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
      {metrics && <p>Workspace sample {metrics.count} · p95 {metrics.p95_ms==null?"unknown":metrics.p95_ms+" ms"} ·
        {" "}{metrics.observed_assignments ? metrics.matching_assignments+" of "+metrics.observed_assignments+
        " observed assignments matched":"No observed assignments"}</p>}
      <input aria-label="Filter decisions" placeholder="Filter by model, source, status or strategy" value={filter}
        onChange={e=>setFilter(e.target.value)}/>
      {visible.map(r=><article key={r.id}>
        <strong>{label(r.strategy)} / {r.status}</strong>
        <p>{r.mode} · {r.profile} · {r.latency_ms} ms · {new Date(r.updated_at).toLocaleString()}</p>
        <p>{r.source.id} · Model revision {r.model_revision}</p>
        {r.baseline && <p>Baseline {choice(r.baseline)}</p>}
        {r.actual && <p>Observed assignment {choice(r.actual)} · {r.actual.outcome??"outcome unknown"}</p>}
        {r.reasoning && <p>Reasoning route {r.reasoning.review??(r.reasoning.runtime+" / "+r.reasoning.model)}</p>}
        <p>Suggestion {choice(r.recommendation)} · Confidence {r.confidence==null?"unknown":Math.round(r.confidence*100)+"%"}</p>
        {r.reason && <p>{label(r.reason)}</p>}
        {r.margin!=null && <p>Winning margin {(r.margin*100).toFixed(1)} percentage points</p>}
        {r.scores && <details><summary>Model scores</summary>
          {Object.entries(r.scores).sort((a,b)=>b[1]-a[1]).map(([k,v])=>
            <p key={k}>{label(k)} · {(v*100).toFixed(1)}%</p>)}</details>}
        {replay&&<button onClick={()=>{close();replay({...r,decision_id:r.id,
          agent_id:typeof r.recommendation==="object"?r.recommendation?.agent_id:undefined});}}>Replay fairy</button>}
      </article>)}
      {rows.length>=50 && <button disabled={busy} onClick={()=>void run(async()=>{
        const more=await api<Result[]>(base+"decisions?before="+rows[rows.length-1].ingestion_seq);
        if(!more.length) setNote("End of recent decisions");
        setRows([...rows,...more]);
      })}>Load earlier decisions</button>}
    </>}
  </dialog>;
}
