export type MemoryStewardCluster = {
  memory_ids: string[];
  titles: string[];
  shared_tokens: string[];
};

export type MemoryStewardPayload = {
  enabled: boolean;
  threshold?: number;
  clusters?: MemoryStewardCluster[];
};

export const STEWARD_THRESHOLDS = [0.3, 0.5, 0.7, 1.0] as const;

export function stewardThresholdLabel(threshold: number): string {
  return `${Math.round(threshold * 100)}% shared wording`;
}

export function asMemoryStewardPayload(raw: unknown): MemoryStewardPayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as {enabled?: unknown; threshold?: unknown; clusters?: unknown};
  if (typeof value.enabled !== "boolean") return null;
  if (!value.enabled) return {enabled: false};
  if (!Array.isArray(value.clusters)) return null;
  const clusters: MemoryStewardCluster[] = [];
  for (const item of value.clusters) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const cluster = item as Partial<MemoryStewardCluster>;
    if (!Array.isArray(cluster.memory_ids) || !Array.isArray(cluster.titles)
        || !Array.isArray(cluster.shared_tokens)) continue;
    if (!cluster.memory_ids.every(id => typeof id === "string")
        || !cluster.titles.every(title => typeof title === "string")
        || !cluster.shared_tokens.every(token => typeof token === "string")) continue;
    clusters.push({
      memory_ids: cluster.memory_ids,
      titles: cluster.titles,
      shared_tokens: cluster.shared_tokens,
    });
  }
  return {
    enabled: true,
    threshold: typeof value.threshold === "number" ? value.threshold : undefined,
    clusters,
  };
}
