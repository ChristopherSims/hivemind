import React, {useEffect, useRef, useState} from "react";
import {createPortal} from "react-dom";
import {api} from "./api";
import {Decisions, type Flight} from "./Decisions";

const pixels = [
  "       **       ",
  "      *  *      ",
  "      ####      ",
  "     #####*     ",
  "     #oo.o      ",
  "      oooo      ",
  "    o*####*o  * ",
  "       **    ***",
  "      *##*    * ",
  "     *####*     ",
  "    ********    ",
  "      o  o      ",
  "     ##  ##     ",
];
function Fairy() {
  return <svg viewBox="0 0 16 16" shapeRendering="crispEdges" aria-hidden="true">
    <g className="dc-wings" fill="currentColor">
      <path d="M0 2h2v1h2v2h1v3H2V7H1V5H0zM11 5h1V3h2V2h2v3h-1v1h-2v2h-2z"/>
      <path opacity=".7" d="M2 9h3v2H3v1H1v-2h1zM11 9h3v1h1v2h-2v-1h-2z"/>
    </g>
    {pixels.flatMap((row,y)=>[...row].map((p,x)=>p===" "?null:<rect key={16*y+x} x={x} y={y+1}
      width="1" height="1" fill={p==="#"?("currentColor"):p==="o"?"#ffdca9":p==="."?"#201133":"white"}/>))}
  </svg>;
}

/** Small static pixel badge shown near the beacon when motion is reduced. */
const badge = [
  "  **  ",
  " *##* ",
  "**##**",
  " *##* ",
  "  **  ",
];
function StaticBadge() {
  return <svg viewBox="0 0 6 5" shapeRendering="crispEdges" aria-hidden="true">
    {badge.flatMap((row,y)=>[...row].map((p,x)=>p===" "?null:<rect key={6*y+x} x={x} y={y}
      width="1" height="1" fill="currentColor" opacity={p==="*"?0.65:undefined}/>))}
  </svg>;
}

type Queued = {flight: Flight; receivedAt: number; counted?: boolean};

function toneFor(f: Flight) {
  return f.status !== "recommended" ? "pause" : f.mode === "shadow" ? "shadow" : f.mode;
}

export function DecisionFairies({project}:{project:string}) {
  const beacon=useRef<HTMLDivElement>(null);
  const [recent,setRecent]=useState<string[]>([]);
  const [staticTone,setStaticTone]=useState<string|null>(null);
  const [count,setCount]=useState(0);
  const [lastId,setLastId]=useState("");
  const launch=useRef<(f:Flight)=>void>(()=>{});
  useEffect(()=>{
    const node=beacon.current!;
    const floor=node.closest(".workfloor")!;
    const controller=new AbortController();
    const active=new Set<HTMLElement>();
    const pending:Queued[]=[];
    const seen=new Set<string>();
    const timers=new Set<number>();
    let cursor:number|undefined;
    let frame=0, last=0;
    const media=matchMedia("(prefers-reduced-motion: reduce)");
    setRecent([]); setStaticTone(null); setCount(0); setLastId("");

    /** A station anchor is usable only when it is visible, live and not a filter dim or despawn ghost. */
    function anchor(el:HTMLElement|null) {
      if(!el || !el.isConnected || el.classList.contains("wf-ghost") || el.classList.contains("dim")
        || el.closest("[hidden]")) return null;
      const rect=el.getBoundingClientRect();
      return rect.width>0 && rect.height>0
        ? {x:rect.left+rect.width/2, y:rect.top+rect.height/2, el}
        : null;
    }
    /** The beacon uses its own rect and falls back to the trigger button when that rect is empty. */
    function beaconAnchor() {
      const own=node.getBoundingClientRect();
      if(own.width>0 && own.height>0) return {x:own.left+own.width/2, y:own.top+own.height/2, el:node};
      const trigger=node.querySelector<HTMLElement>("button");
      if(trigger) {
        const box=trigger.getBoundingClientRect();
        if(box.width>0 && box.height>0) return {x:box.left+box.width/2, y:box.top+box.height/2, el:trigger};
      }
      return null;
    }
    /** Last resort near the top-right HUD rather than the viewport corner. */
    function fallbackPoint() {
      return {x:Math.max(40,innerWidth-40), y:40, el:null as HTMLElement|null};
    }
    function station(id?:string) {
      return id ? floor.querySelector<HTMLElement>('.station[data-id="'+CSS.escape(id)+'"]') : null;
    }
    function launchFlight(entry: Queued, now: number) {
      const f=entry.flight;
      const item=document.createElement("div");
      item.className="dc-flight";
      const fallback=f.status!=="recommended";
      const shadow=f.mode==="shadow";
      item.dataset.tone=fallback?"pause":shadow?"shadow":f.mode;
      item.dataset.decision=f.decision_id;
      item.setAttribute("aria-hidden","true");
      item.append(node.querySelector("svg")!.cloneNode(true));
      const glyph=document.createElement("b");
      glyph.textContent=fallback?"!":shadow?"*":f.mode==="automatic"?">":"?";
      item.append(glyph);
      for(let n=0;n<4;n++) item.append(document.createElement("i"));
      document.body.append(item); active.add(item);
      const originId=f.origin_agent_id;
      const destId=!fallback&&!shadow?f.agent_id:undefined;
      const start=now;
      const move=(t:number)=>{
        if(!active.has(item)) return;
        const elapsed=t-start;
        if(elapsed>=960 || document.hidden || media.matches) {item.remove();active.delete(item);return;}
        const originAnchor=anchor(station(originId));
        const destAnchor=anchor(station(destId));
        const beaconBox=beaconAnchor();
        const from=originAnchor ?? beaconBox ?? fallbackPoint();
        const to=destAnchor ?? beaconBox ?? fallbackPoint();
        // Identity, not rect equality: same element or both fell back to the beacon means orbit.
        const orbit=(originAnchor?.el ?? null)===(destAnchor?.el ?? null);
        const p=Math.min(1,Math.max(0,(elapsed-120)/640));
        const x=from.x, y=from.y;
        const dx=to.x-x, dy=to.y-y;
        const arc=Math.sin(p*Math.PI);
        const px=x+dx*p-(orbit?112:0)*arc;
        const py=y+dy*p+(orbit?96*Math.sin(p*Math.PI*2):Math.min(100,Math.abs(dx)*.24+30)*arc);
        const scale=Math.min(1,elapsed/120);
        item.style.transform="translate("+Math.max(26,Math.min(innerWidth-26,px))+"px,"+
          Math.max(26,Math.min(innerHeight-26,py))+"px) translate(-50%,-50%) scale("+scale+")";
        item.style.opacity=String(Math.min(1,(960-elapsed)/140));
        item.classList.toggle("dc-land",elapsed>=760);
        item.style.setProperty("--dir",dx>0?"1":"-1");
        requestAnimationFrame(move);
      };
      move(now);
    }
    function animate(now:number) {
      while(pending.length) {
        const head=pending[0];
        if(now-head.receivedAt>4000) {pending.shift(); if(!head.counted) {head.counted=true; setCount(n=>n+1);} continue;}
        if(active.size>=6) {
          // Count each entry that had to wait behind the active flights exactly once.
          if(!head.counted) {head.counted=true; setCount(n=>n+1);}
          break;
        }
        if(now-last<=100) break;
        last=now;
        launchFlight(pending.shift()!, now);
      }
      frame=pending.length?requestAnimationFrame(animate):0;
    }
    launch.current=(f:Flight)=>{
      const line=(f.demo?"Demo / ":"")+f.strategy.replaceAll("_"," ")+" / "+f.mode+" / "+f.status+" / "+
        (f.decision_id||"unknown");
      setRecent(prev=>[...prev,line].slice(-3));
      if(f.decision_id && f.decision_id!=="preview" && !f.demo) setLastId(f.decision_id);
      if(media.matches) {setStaticTone(toneFor(f)); return;}
      if(document.hidden||localStorage.getItem("decision-fx")==="off") return;
      if(pending.length>=18) {const dropped=pending.shift()!; if(!dropped.counted) setCount(n=>n+1);}
      pending.push({flight:f,receivedAt:performance.now()});
      if(!frame) frame=requestAnimationFrame(animate);
    };
    async function poll() {
      if(!document.hidden) {
        try {
          const data=await api<{cursor:number;events:Flight[]}>("projects/"+encodeURIComponent(project)+
            "/decisions:events"+(cursor===undefined?"":"?after="+cursor),"GET",undefined,undefined,undefined,
            {signal:controller.signal});
          if(controller.signal.aborted) return;
          cursor=data.cursor;
          for(const f of data.events ?? []) {
            if(f.decision_id) {
              if(seen.has(f.decision_id)) continue;
              seen.add(f.decision_id);
              if(seen.size>200) {const first=seen.values().next().value; if(first) seen.delete(first);}
            }
            launch.current(f);
          }
        } catch { /* Reconnect without losing the last cursor. */ }
      } else {
        cursor=undefined;
        const skipped=pending.filter(entry=>!entry.counted).length;
        pending.length=0;
        if(skipped) setCount(n=>n+skipped);
      }
      if(!controller.signal.aborted) {
        const timer=window.setTimeout(()=>{timers.delete(timer);void poll();},2000);
        timers.add(timer);
      }
    }
    function privateFlight(event:Event) {
      const detail=(((event as CustomEvent).detail ?? {}) as {agent_id?:string; status?:string});
      if(!detail.agent_id || !detail.status) return;
      launch.current({decision_id:"preview",strategy:"chat",mode:"advisory",status:detail.status,agent_id:detail.agent_id});
    }
    floor.addEventListener("private-decision",privateFlight);
    void poll();
    return ()=>{floor.removeEventListener("private-decision",privateFlight);
      controller.abort();timers.forEach(clearTimeout);cancelAnimationFrame(frame);
      active.forEach(item=>item.remove());active.clear();};
  },[project]);
  return <div ref={beacon} className="dc-beacon" title={recent.length?recent[recent.length-1]:"Decisions"}>
    <Decisions project={project} replay={f=>launch.current(f)} focus={lastId || undefined}><Fairy/></Decisions>
    {staticTone && <span className="dc-static" data-tone={staticTone} aria-hidden="true"><StaticBadge/></span>}
    {count>0 && <small aria-label="Additional decisions"
      title="Decisions queued, expired or skipped while flight slots were busy">+{count}</small>}
    {count>0 && <button type="button" className="dc-clear" aria-label="Clear additional decisions"
      title="Clear additional decisions" onClick={()=>setCount(0)}>x</button>}
    {createPortal(<div role="status" aria-live="polite" className="dc-reader">
      {recent.map((line,index)=><React.Fragment key={index}>{index>0?" | ":""}<span
        aria-hidden={index<recent.length-1?true:undefined}>{line}</span></React.Fragment>)}
    </div>,document.body)}
  </div>;
}
