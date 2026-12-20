/** Local `datetime-local` value to a Z-suffixed UTC instant, or null when empty/invalid. */
export function localInputToUtc(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Canonical UTC instant to the local `datetime-local` value for a picker. */
export function utcToLocalInput(value?: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Empty-state wording distinguishes a filtered view from an unpopulated queue. */
export function memoryEmptyCopy(filter: string, total: number): string {
  return filter === "all" || total === 0
    ? "No memories have been recorded yet."
    : "No memories match this status.";
}

export type PerspectiveId = "memories" | "proposals" | "contradictions" | "duplicates" | "history" | "evidence";

export type PerspectiveDefinition = {
  id: PerspectiveId;
  name: string;
  hint: string;
  heading: string;
  title?: string;
  ariaLabel?: string;
};

export const MEMORY_PERSPECTIVES: PerspectiveDefinition[] = [
  {id: "memories", name: "Memories", hint: "Memory records", heading: "Memories"},
  {id: "proposals", name: "Proposals", hint: "Open version proposals", heading: "Proposal comparison"},
  {id: "contradictions", name: "Contradictions", hint: "Open contradiction reports", heading: "Contradiction pairs"},
  {id: "duplicates", name: "Duplicates", hint: "Advisory duplicate wording", heading: "Duplicate candidates"},
  {id: "history", name: "History", hint: "Revisions of each memory", heading: "Version history",
    title: "Version history", ariaLabel: "History perspective: version history"},
  {id: "evidence", name: "Evidence", hint: "Evidence references", heading: "Evidence references"},
];

/** A derived count is null when the loaded data cannot supply an honest number. */
export type PerspectiveCounts = Record<PerspectiveId, number | null>;

export type PerspectiveCountInput = {
  loaded: boolean;
  memories: {id?: string; evidence_refs?: unknown[] | null}[];
  proposals: {status?: string | null}[];
  disputes: {status?: string | null}[];
  versionsByMemory: Record<string, unknown[] | undefined>;
  duplicates: number | null;
};

function statusCount(items: {status?: string | null}[], match: (status: string) => boolean): number | null {
  if (items.some(item => typeof item.status !== "string" || item.status === "")) return null;
  return items.filter(item => match(item.status as string)).length;
}

/**
 * Derive all perspective tab counts from loaded records only.
 * Missing fields stay null (rendered as unknown) instead of being invented as zero.
 */
export function perspectiveCounts(input: PerspectiveCountInput): PerspectiveCounts {
  if (!input.loaded) {
    return {memories: null, proposals: null, contradictions: null, duplicates: null,
      history: null, evidence: null};
  }
  const memories = input.memories.length;
  const proposals = statusCount(input.proposals, status => status === "proposed");
  const contradictions = statusCount(input.disputes,
    status => status === "reported" || status === "confirmed");
  let evidence: number | null = 0;
  for (const memory of input.memories) {
    if (!Array.isArray(memory.evidence_refs)) { evidence = null; break; }
    evidence += memory.evidence_refs.length;
  }
  let history: number | null = 0;
  for (const memory of input.memories) {
    const id = memory.id;
    const versions = id ? input.versionsByMemory[id] : undefined;
    if (!Array.isArray(versions)) { history = null; break; }
    history += versions.length;
  }
  return {memories, proposals, contradictions, duplicates: input.duplicates ?? null, history, evidence};
}

export function perspectiveCountText(value: number | null): string {
  return value == null ? "?" : String(value);
}

/** Screen-reader friendly count wording; unknown is spoken as unknown, never zero. */
export function perspectiveCountLabel(name: string, value: number | null): string {
  return value == null ? `${name}: count unknown` : `${name}: ${value}`;
}
