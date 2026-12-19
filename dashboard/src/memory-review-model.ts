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
