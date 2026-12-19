import React, {useEffect, useMemo, useRef, useState} from "react";
import {Search} from "lucide-react";

export type PaletteAction = {
  id: string;
  group: string;
  label: string;
  hint?: string;
  keywords?: string;
  onSelect: () => void;
};

type Props = {
  open: boolean;
  onClose: () => void;
  actions: PaletteAction[];
};

export function CommandPalette({open, onClose, actions}: Props) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(action =>
      `${action.group} ${action.label} ${action.hint ?? ""} ${action.keywords ?? ""}`
        .toLowerCase()
        .includes(q),
    );
  }, [actions, query]);

  useEffect(() => {
    if (open) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setQuery("");
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (opener.current) {
      const target = opener.current;
      opener.current = null;
      requestAnimationFrame(() => { if (target.isConnected) target.focus(); });
    }
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  function choose(action: PaletteAction) {
    onClose();
    action.onSelect();
  }

  return (
    <div
      className="palette-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onClick={event => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        } else if (event.key === "ArrowDown") {
          event.preventDefault();
          setActiveIndex(i => (filtered.length ? (i + 1) % filtered.length : 0));
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          setActiveIndex(i => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
        } else if (event.key === "Enter" && filtered[activeIndex]) {
          event.preventDefault();
          choose(filtered[activeIndex]);
        }
      }}
    >
      <div className="palette-panel">
        <div className="palette-input-row">
          <Search className="ui-icon" aria-hidden="true"/>
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Jump to workspace, agent, run, or action…"
            aria-label="Filter commands"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls="palette-listbox"
            aria-activedescendant={filtered[activeIndex] ? `palette-opt-${filtered[activeIndex].id}` : undefined}
          />
          <kbd className="palette-kbd">Esc</kbd>
        </div>
        <ul id="palette-listbox" className="palette-list" role="listbox" aria-label="Available commands">
          {filtered.length === 0 && <li className="palette-empty">No matching commands.</li>}
          {filtered.map((action, index) => (
            <li
              key={action.id}
              id={`palette-opt-${action.id}`}
              role="option"
              aria-selected={index === activeIndex}
              className={`palette-item ${index === activeIndex ? "active" : ""}`}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => choose(action)}
            >
              <span className="palette-group">{action.group}</span>
              <span className="palette-label">{action.label}</span>
              {action.hint && <span className="palette-hint">{action.hint}</span>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
