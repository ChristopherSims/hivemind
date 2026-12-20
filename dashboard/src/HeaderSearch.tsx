import React, {useEffect, useMemo, useRef, useState} from "react";
import {Search} from "lucide-react";
import type {NavGroup} from "./navigation";

export type HeaderSearchProps = {
  groups: NavGroup[];
  currentId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (id: string) => void;
};

/**
 * Header-anchored destination search. Lists every destination the current role may open,
 * grouped by Work/Agents/System, and filters by label. Local only: no network requests.
 */
export function HeaderSearch({groups, currentId, open, onOpenChange, onSelect}: HeaderSearchProps) {
  const [query, setQuery] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const total = useMemo(() => groups.reduce((count, group) => count + group.items.length, 0), [groups]);
  const normalized = query.trim().toLowerCase();
  const sections = useMemo(() => groups.map(group => ({
    ...group,
    items: group.items.filter(item => !normalized || item.label.toLowerCase().includes(normalized)),
  })).filter(group => group.items.length > 0), [groups, normalized]);
  const shown = sections.reduce((count, group) => count + group.items.length, 0);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onOpenChange(false);
      triggerRef.current?.focus();
    }
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      onOpenChange(false);
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open, onOpenChange]);

  function close(clearQuery = true) {
    if (clearQuery) setQuery("");
    onOpenChange(false);
  }

  function choose(id: string) {
    setQuery("");
    onOpenChange(false);
    onSelect(id);
  }

  return <>
    <button ref={triggerRef} type="button" className="app-icon search-toggle"
      aria-label="Search destinations" aria-expanded={open} aria-controls="header-search-panel"
      data-tip="Search destinations" onClick={() => (open ? close() : onOpenChange(true))}>
      <Search className="ui-icon" aria-hidden="true"/>
    </button>
    {open && <div ref={panelRef} id="header-search-panel" className="search-panel" role="search"
      aria-label="Destination search">
      <div className="search-row">
        <Search className="ui-icon" aria-hidden="true"/>
        <input ref={inputRef} type="text" placeholder="Search destinations..." autoComplete="off"
          spellCheck={false} aria-label="Filter destinations" value={query}
          onChange={event => setQuery(event.target.value)}/>
        <span className="kbd-hint" aria-hidden="true">ESC</span>
      </div>
      <div className="search-count">{shown} of {total} destinations</div>
      {sections.length > 0 && <div className="search-results">
        {sections.map(group => <div key={group.id} className="sr-group">
          <div className="sr-head">
            <span>{group.label}</span>
            <span className="sr-count">{group.items.length} {group.items.length === 1 ? "destination" : "destinations"}</span>
          </div>
          {group.items.map(item => <button key={item.id} type="button" className="dest"
            aria-label={`Open ${item.label}`} aria-current={item.id === currentId ? "page" : undefined}
            onClick={() => choose(item.id)}>
            <span className="dest-mark" aria-hidden="true"/>
            <span className="dest-name">{item.label}</span>
            <span className="dest-cur">{item.id === currentId ? "CURRENT" : ""}</span>
          </button>)}
        </div>)}
      </div>}
      {shown === 0 && <div className="no-match">
        <p>No destinations match</p>
        <button type="button" className="btn-clear" onClick={() => {
          setQuery("");
          onOpenChange(false);
          triggerRef.current?.focus();
        }}>Clear</button>
      </div>}
    </div>}
  </>;
}
