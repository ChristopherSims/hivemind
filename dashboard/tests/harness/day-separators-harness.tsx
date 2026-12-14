/*
 * Browser harness for VirtualTimeline's day separators.
 *
 * Six rows with a deliberately awkward shape: two on one day, a day boundary, a row with
 * no timestamp at all, then more rows on the day that was already open, and finally a new
 * day. The undated row is the interesting one -- it must not redraw the header above it
 * and must not silently claim the next day either.
 */
import React from "react";
import {createRoot} from "react-dom/client";
import {VirtualTimeline} from "../../src/VirtualTimeline";
import {dayLabel, localDay} from "../../src/timeline";

type Row = {id: string; text: string; created_at?: string};

const ROWS: Row[] = [
  {id: "r1", text: "First of March second", created_at: "2026-03-02T09:00:00Z"},
  {id: "r2", text: "Later that same day", created_at: "2026-03-02T18:30:00Z"},
  {id: "r3", text: "Next morning", created_at: "2026-03-03T08:00:00Z"},
  {id: "r4", text: "No timestamp on this record"},
  {id: "r5", text: "Still the third, after the undated row", created_at: "2026-03-03T20:00:00Z"},
  {id: "r6", text: "The fourth", created_at: "2026-03-04T07:00:00Z"},
];

function Harness() {
  const today = localDay(new Date().toISOString()) ?? "";
  return (
    <VirtualTimeline
      className="harness-timeline"
      items={ROWS}
      getKey={row => row.id}
      estimatedItemHeight={60}
      overscan={200}
      ariaLabel="Day separator harness"
      getDay={row => localDay(row.created_at)}
      formatDay={day => dayLabel(day, today)}
      renderItem={row => <div className="row" data-row-key={row.id}>{row.text}</div>}
    />
  );
}

createRoot(document.getElementById("root")!).render(<Harness/>);
