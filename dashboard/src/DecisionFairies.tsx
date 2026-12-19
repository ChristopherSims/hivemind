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
      width="1" height="1" fill={p==="#"?"currentColor":p==="o"?"#ffdca9":p==="."?"#201133":"white"}/>))}
  </svg>;
}

export function DecisionFairies({project}:{project:string}) {
  const beacon=useRef<HTMLDivElement>(null);
  const [message,setMessage]=useState("");
  const [count,setCount]=useState(0);
  const launch=useRef<(f:Flight)=>void>(()=>{});
  useEffect(()=>{
    const node=beacon.current!;
    const floor=node.closest(".workfloor")!;
    const controller=new AbortController();
    const active=new Set<HTMLElement>();
    const pending:Flight[]=[];
    const timers=new Set<number>();
    let cursor:number|undefined;
    let frame=0, last=0;
    const media=matchMedia("(prefers-reduced-motion: reduce)");
    function animate(now:number) {
      if(pending.length && active.size<6 && now-last>100) {
        last=now;
        const f=pending.shift()!;
        const item=document.createElement("div");
        item.className="dc-flight";
        const fallback=f.status!=="recommended";
        const shadow=f.mode==="shadow";
        item.dataset.tone=fallback?"pause":shadow?"shadow":f.mode;
        item.setAttribute("aria-hidden","true");
        item.append(node.querySelector("svg")!.cloneNode(true));
        const glyph=document.createElement("b");
        glyph.textContent=fallback?"Ⅱ":shadow?"☆":f.mode==="automatic"?"➜":"?";
        item.append(glyph);
        for(let n=0;n<4;n++) item.append(document.createElement("i"));
        document.body.append(item); active.add(item);
        const station=(id?:string)=>id?floor.querySelector<HTMLElement>(
          '.station[data-id="'+CSS.escape(id)+'"]'):null;
        const origin=station(f.origin_agent_id);
        const dest=!fallback&&!shadow?station(f.agent_id):null;
        const start=now;
        const move=(t:number)=>{
          if(!active.has(item)) return;
          const elapsed=t-start;
          if(elapsed>=960 || document.hidden || media.matches) {item.remove();active.delete(item);return;}
          const beaconBox=node.getBoundingClientRect();
          const from=origin?.isConnected?origin.getBoundingClientRect():beaconBox;
          const to=dest?.isConnected?dest.getBoundingClientRect():beaconBox;
          const p=Math.min(1,Math.max(0,(elapsed-120)/640));
          const x=from.left+from.width/2, y=from.top+from.height/2;
          const dx=to.left+to.width/2-x,dy=to.top+to.height/2-y;
          const arc=Math.sin(p*Math.PI);
          const px=x+dx*p-(to===from?112:0)*arc;
          const py=y+dy*p+(to===from?96*Math.sin(p*Math.PI*2):Math.min(100,Math.abs(dx)*.24+30)*arc);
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
      frame=pending.length?requestAnimationFrame(animate):0;
    }
    launch.current=f=>{
      setMessage((f.demo?"Demo / ":"")+f.strategy.replaceAll("_"," ")+" / "+f.mode+" / "+f.status);
      if(media.matches||document.hidden||localStorage.getItem("decision-fx")==="off") return;
      if(pending.length>=18) {pending.shift(); setCount(n=>n+1);}
      pending.push(f);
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
          for(const f of data.events) launch.current(f);
        } catch { /* Reconnect without losing the last cursor. */ }
      } else {cursor=undefined;pending.length=0;}
      if(!controller.signal.aborted) {
        const timer=window.setTimeout(()=>{timers.delete(timer);void poll();},2000);
        timers.add(timer);
      }
    }
    function privateFlight(event:Event) {
      const {agent_id,status}=(event as CustomEvent).detail;
      launch.current({decision_id:"preview",strategy:"chat",mode:"advisory",status,agent_id});
    }
    floor.addEventListener("private-decision",privateFlight);
    void poll();
    return ()=>{floor.removeEventListener("private-decision",privateFlight);
      controller.abort();timers.forEach(clearTimeout);cancelAnimationFrame(frame);
      active.forEach(item=>item.remove());active.clear();};
  },[project]);
  return <div ref={beacon} className="dc-beacon" title={message||"Decisions"} onClick={()=>setCount(0)}>
    <Decisions project={project} replay={f=>launch.current(f)}><Fairy/></Decisions>
    {count>0 && <small aria-label="Additional decisions">+{count}</small>}
    {createPortal(<span role="status" className="dc-reader">{message}</span>,document.body)}
  </div>;
}
