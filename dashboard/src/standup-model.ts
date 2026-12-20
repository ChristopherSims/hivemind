/** Pure helpers for the standup view; kept separate for contract tests. */
import type {Segment} from "./types/timeline";

export type StandupSettings = {
  id: string | null;
  project_id: string;
  enabled: boolean;
  interval_minutes: number;
  anchor_at: string;
  revision: number | null;
  updated_at: string | null;
  stored: boolean;
};

export type StandupAuthor = {
  kind: string;
  agent_id?: string;
  user_hash?: string;
  instance_hash?: string;
};

export type StandupUpdate = {
  id: string;
  project_id: string;
  agent_id: string | null;
  agent_name: string;
  agent_zone?: string | null;
  author: StandupAuthor;
  period_start: string;
  period_end: string;
  markdown: string;
  attachments: Segment[];
  word_count: number;
  created_at: string;
  updated_at?: string;
  revision: number;
  markdown_url: string;
  demo?: boolean;
};

export type StandupPeriod = {
  period_start: string;
  period_end: string;
  updates: StandupUpdate[];
};

export type StandupPayload = {
  project_id: string;
  settings: StandupSettings;
  current_period: {start: string; end: string; next_period_at: string};
  periods: StandupPeriod[];
  agents: {id: string; display_name: string; zone?: string | null}[];
  limits: {updates: number; scan: number; attachments: number};
  truncated: boolean;
  snapshot_cursor?: string;
  generated_at: number;
};

export const INTERVAL_PRESETS = [5, 15, 30, 60, 120, 480, 1440];

export function intervalLabel(minutes: number): string {
  if (minutes % 1440 === 0 && minutes >= 1440) {
    const days = minutes / 1440;
    return days === 1 ? "Daily" : `Every ${days} days`;
  }
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return hours === 1 ? "Hourly" : `Every ${hours} hours`;
  }
  return `Every ${minutes} min`;
}

export function formatTimestamp(value: string | null | undefined): string {
  if (!value) return "unknown";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString([], {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

export function formatClock(value: string | null | undefined): string {
  if (!value) return "unknown";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"});
}

export function periodLabel(period: Pick<StandupPeriod, "period_start" | "period_end">): string {
  return `${formatTimestamp(period.period_start)} to ${formatClock(period.period_end)}`;
}

/** Show the current period first when any briefs exist, even when it has no briefs yet. */
export function periodsToDisplay(payload: StandupPayload): StandupPeriod[] {
  const current = payload.current_period.start;
  if (payload.periods.some(period => period.period_start === current)) return payload.periods;
  if (payload.periods.length === 0) return payload.periods;
  return [{
    period_start: payload.current_period.start,
    period_end: payload.current_period.end,
    updates: [],
  }, ...payload.periods];
}

export function updateInitials(update: Pick<StandupUpdate, "agent_name">): string {
  const parts = update.agent_name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export type StandupAuthorGroup = {
  key: string;
  agent_id: string | null;
  agent_name: string;
  agent_zone?: string | null;
  updates: StandupUpdate[];
};

export function authorKey(update: Pick<StandupUpdate, "agent_id">): string {
  return update.agent_id ?? "operator";
}

/** Group one period's briefs by author, sorted by name, keeping each author's order. */
export function authorsInPeriod(period: StandupPeriod): StandupAuthorGroup[] {
  const groups = new Map<string, StandupAuthorGroup>();
  for (const update of period.updates) {
    const key = authorKey(update);
    const existing = groups.get(key);
    if (existing) {
      existing.updates.push(update);
    } else {
      groups.set(key, {
        key, agent_id: update.agent_id, agent_name: update.agent_name,
        agent_zone: update.agent_zone ?? null, updates: [update],
      });
    }
  }
  return [...groups.values()].sort((a, b) =>
    a.agent_name.localeCompare(b.agent_name) || a.key.localeCompare(b.key));
}

export type StandupBriefItem = {
  update: StandupUpdate;
  period: StandupPeriod;
};

export type StandupAuthorAcross = {
  key: string;
  agent_id: string | null;
  agent_name: string;
  agent_zone?: string | null;
  items: StandupBriefItem[];
};

/** Group briefs by author across every period, newest period first, sorted by name. */
export function authorsAcrossPeriods(periods: StandupPeriod[]): StandupAuthorAcross[] {
  const groups = new Map<string, StandupAuthorAcross>();
  for (const period of periods) {
    for (const update of period.updates) {
      const key = authorKey(update);
      const existing = groups.get(key);
      if (existing) {
        if (!existing.agent_zone && update.agent_zone) existing.agent_zone = update.agent_zone;
        existing.items.push({update, period});
      } else {
        groups.set(key, {
          key, agent_id: update.agent_id, agent_name: update.agent_name,
          agent_zone: update.agent_zone ?? null, items: [{update, period}],
        });
      }
    }
  }
  return [...groups.values()].sort((a, b) =>
    a.agent_name.localeCompare(b.agent_name) || a.key.localeCompare(b.key));
}

/** First markdown heading of a brief, or an honest generic title when it has none. */
export function briefHeading(markdown: string): string {
  const match = (markdown || "").match(/^#{1,6}\s+(.+?)\s*#*\s*$/m);
  if (!match) return "Standup brief";
  const cleaned = match[1].replace(/[*`_]/g, "").trim();
  return cleaned || "Standup brief";
}

/** Whether a brief matches the reader's filter text (author, zone, period, time, markdown). */
export function matchesBriefQuery(update: StandupUpdate, period: StandupPeriod, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    periodLabel(period),
    update.agent_name,
    update.agent_zone ?? "",
    update.agent_id ?? "",
    formatTimestamp(update.created_at),
    `${update.word_count} words`,
    update.markdown,
  ].join(" ").toLowerCase();
  return haystack.includes(q);
}

/** Deterministic .md download filename derived from the author and period start. */
export function briefDownloadName(
  update: Pick<StandupUpdate, "agent_name">,
  period: Pick<StandupPeriod, "period_start">,
): string {
  const slug = update.agent_name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "standup";
  const day = (period.period_start || "").slice(0, 10).replace(/[^0-9-]/g, "");
  return `${slug}-standup${day ? `-${day}` : ""}.md`;
}

/** Most recent period that has briefs, else the current period. */
export function defaultPeriodStart(payload: StandupPayload): string {
  const displayed = periodsToDisplay(payload);
  const withBriefs = displayed.find(period => period.updates.length > 0);
  const current = displayed.find(period => period.period_start === payload.current_period.start);
  return (withBriefs ?? current)?.period_start ?? payload.current_period.start;
}

export function asStandupPayload(data: unknown): StandupPayload | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  if (!record.settings || !record.current_period || !Array.isArray(record.periods)) return null;
  return record as unknown as StandupPayload;
}
