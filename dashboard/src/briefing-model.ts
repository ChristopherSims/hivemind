/**
 * Pure types and payload normalization for the Briefing Room view.
 *
 * The server returns untrusted, agent-authored content. Normalizers keep only
 * known field shapes and every renderer treats a block as data, never code.
 */

export type BriefingAgent = {id: string; display_name: string; zone: string | null};

export type BriefingAuthor = {
  kind: string;
  agent_id?: string;
  role?: string;
  user_hash?: string;
  instance_hash?: string;
};

export type BriefingSummary = {
  page_id: string;
  agent_id: string;
  agent: BriefingAgent | null;
  title: string;
  summary: string | null;
  block_count: number;
  revision: number | null;
  updated_at: number | null;
  author: BriefingAuthor | null;
};

export type BriefingRoomPayload = {
  project_id: string;
  agents: BriefingAgent[];
  pages: BriefingSummary[];
  truncated: boolean;
  generated_at: number | null;
};

export type BriefingBlock = {type: string; [key: string]: unknown};

export type BriefingAttachment = {
  id: string;
  kind: string;
  media_type: string | null;
  filename?: string;
  width?: number;
  height?: number;
  size_bytes?: number;
};

export type BriefingPage = {
  id: string;
  project_id: string;
  agent_id: string;
  agent: BriefingAgent | null;
  title: string;
  summary: string | null;
  blocks: BriefingBlock[];
  attachments: Record<string, BriefingAttachment>;
  author: BriefingAuthor | null;
  created_at: number | null;
  updated_at: number | null;
  revision: number | null;
};

export type BriefingRevision = {
  revision: number;
  updated_at: number | null;
  author: BriefingAuthor | null;
  block_count: number;
  title: string;
  summary: string | null;
  current: boolean;
};

export type BriefingResponse = {
  id: string;
  revision: number | null;
  text: string;
  author: BriefingAuthor | null;
  created_at: string | null;
};

export type BriefingUpdateRequest = {
  id: string;
  note: string;
  author: BriefingAuthor | null;
  created_at: string | null;
};

export type BriefingDetail = {
  agent: BriefingAgent | null;
  published: boolean;
  page: BriefingPage | null;
  revisions: BriefingRevision[];
  responses: BriefingResponse[];
  update_request: BriefingUpdateRequest | null;
};

const IMAGE_ID = /^chat_image_[A-Za-z0-9-]{8,80}$/;
const MEDIA_ID = /^chat_media_[A-Za-z0-9-]{8,80}$/;
const FILE_ID = /^chat_file_[A-Za-z0-9-]{8,80}$/;
const ISO_TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function str(value: unknown, max = 100000): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function strOrNull(value: unknown, max = 512): string | null {
  return typeof value === "string" && value.trim() ? value.slice(0, max) : null;
}

/** Normalize backend timestamps (epoch seconds or ISO-8601) to epoch seconds. */
function timestampOrNull(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!ISO_TIMESTAMP.test(text)) return null;
  const millis = Date.parse(text);
  return Number.isFinite(millis) ? millis / 1000 : null;
}

/** Normalize a text timestamp (epoch seconds or ISO-8601) to canonical UTC ISO. */
function isoTimestampOrNull(value: unknown): string | null {
  const epoch = timestampOrNull(value);
  return epoch === null ? null : new Date(epoch * 1000).toISOString();
}

function intOrNull(value: unknown): number | null {
  return Number.isInteger(value) ? value as number : null;
}

export function asBriefingAgent(raw: unknown): BriefingAgent | null {
  const item = record(raw);
  if (!item) return null;
  const id = str(item.id, 128);
  if (!id) return null;
  return {id, display_name: str(item.display_name, 200) || id, zone: strOrNull(item.zone, 64)};
}

function asAuthor(raw: unknown): BriefingAuthor | null {
  const item = record(raw);
  if (!item) return null;
  const kind = str(item.kind, 32);
  if (!kind) return null;
  const author: BriefingAuthor = {kind};
  const agentId = str(item.agent_id, 128);
  if (agentId) author.agent_id = agentId;
  const role = str(item.role, 32);
  if (role) author.role = role;
  const userHash = str(item.user_hash, 128);
  if (userHash) author.user_hash = userHash;
  const instanceHash = str(item.instance_hash, 128);
  if (instanceHash) author.instance_hash = instanceHash;
  return author;
}

function asSummary(raw: unknown): BriefingSummary | null {
  const item = record(raw);
  if (!item) return null;
  const pageId = str(item.page_id, 160);
  const agentId = str(item.agent_id, 128);
  if (!pageId || !agentId) return null;
  return {
    page_id: pageId,
    agent_id: agentId,
    agent: asBriefingAgent(item.agent),
    title: str(item.title, 160),
    summary: strOrNull(item.summary, 320),
    block_count: intOrNull(item.block_count) ?? 0,
    revision: intOrNull(item.revision),
    updated_at: timestampOrNull(item.updated_at),
    author: asAuthor(item.author),
  };
}

function asAttachment(raw: unknown): BriefingAttachment | null {
  const item = record(raw);
  if (!item) return null;
  const id = str(item.id, 160);
  const kind = str(item.kind, 16);
  if (!id || !kind) return null;
  const attachment: BriefingAttachment = {id, kind, media_type: strOrNull(item.media_type, 100)};
  const filename = strOrNull(item.filename, 255);
  if (filename) attachment.filename = filename;
  const width = intOrNull(item.width);
  if (width !== null) attachment.width = width;
  const height = intOrNull(item.height);
  if (height !== null) attachment.height = height;
  const size = intOrNull(item.size_bytes);
  if (size !== null) attachment.size_bytes = size;
  return attachment;
}

function asAttachments(raw: unknown): Record<string, BriefingAttachment> {
  const out: Record<string, BriefingAttachment> = {};
  const item = record(raw);
  if (!item) return out;
  for (const value of Object.values(item)) {
    const attachment = asAttachment(value);
    if (attachment) out[attachment.id] = attachment;
  }
  return out;
}

function asRevision(raw: unknown): BriefingRevision | null {
  const item = record(raw);
  if (!item) return null;
  const revision = intOrNull(item.revision);
  if (revision === null || revision < 1) return null;
  return {
    revision,
    updated_at: timestampOrNull(item.updated_at),
    author: asAuthor(item.author),
    block_count: intOrNull(item.block_count) ?? 0,
    title: str(item.title, 160),
    summary: strOrNull(item.summary, 320),
    current: item.current === true,
  };
}

function asRevisions(raw: unknown): BriefingRevision[] {
  if (!Array.isArray(raw)) return [];
  const out: BriefingRevision[] = [];
  for (const value of raw) {
    const revision = asRevision(value);
    if (revision) out.push(revision);
  }
  return out;
}

function asResponse(raw: unknown): BriefingResponse | null {
  const item = record(raw);
  if (!item) return null;
  const id = str(item.id, 160);
  if (!id) return null;
  const text = str(item.text, 2000).trim();
  if (!text) return null;
  return {
    id,
    revision: intOrNull(item.revision),
    text,
    author: asAuthor(item.author),
    created_at: isoTimestampOrNull(item.created_at),
  };
}

function asResponses(raw: unknown): BriefingResponse[] {
  if (!Array.isArray(raw)) return [];
  const out: BriefingResponse[] = [];
  for (const value of raw) {
    const response = asResponse(value);
    if (response) out.push(response);
  }
  return out;
}

function asUpdateRequest(raw: unknown): BriefingUpdateRequest | null {
  const item = record(raw);
  if (!item) return null;
  const id = str(item.id, 160);
  if (!id) return null;
  return {
    id,
    note: str(item.note, 300),
    author: asAuthor(item.author),
    created_at: isoTimestampOrNull(item.created_at),
  };
}

export function asBriefingRoom(raw: unknown): BriefingRoomPayload | null {
  const item = record(raw);
  if (!item) return null;
  const projectId = str(item.project_id, 160);
  if (!projectId) return null;
  const agents = Array.isArray(item.agents)
    ? item.agents.map(asBriefingAgent).filter((a): a is BriefingAgent => a !== null) : [];
  const pages = Array.isArray(item.pages)
    ? item.pages.map(asSummary).filter((p): p is BriefingSummary => p !== null) : [];
  return {
    project_id: projectId, agents, pages,
    truncated: item.truncated === true,
    generated_at: timestampOrNull(item.generated_at),
  };
}

export function asBriefingPage(raw: unknown): BriefingPage | null {
  const item = record(raw);
  if (!item) return null;
  const id = str(item.id, 160);
  if (!id) return null;
  const blocks: BriefingBlock[] = [];
  if (Array.isArray(item.blocks)) {
    for (const value of item.blocks) {
      const block = record(value);
      if (block && typeof block.type === "string") blocks.push(block as BriefingBlock);
    }
  }
  return {
    id,
    project_id: str(item.project_id, 160),
    agent_id: str(item.agent_id, 128),
    agent: asBriefingAgent(item.agent),
    title: str(item.title, 160),
    summary: strOrNull(item.summary, 320),
    blocks,
    attachments: asAttachments(item.attachments),
    author: asAuthor(item.author),
    created_at: timestampOrNull(item.created_at),
    updated_at: timestampOrNull(item.updated_at),
    revision: intOrNull(item.revision),
  };
}

export function asBriefingDetail(raw: unknown): BriefingDetail | null {
  const item = record(raw);
  if (!item) return null;
  const agent = asBriefingAgent(item.agent);
  const revisions = asRevisions(item.revisions);
  const responses = asResponses(item.responses);
  const updateRequest = asUpdateRequest(item.update_request);
  if (item.published !== true) {
    return {
      agent,
      published: false,
      page: null,
      revisions,
      responses,
      update_request: updateRequest,
    };
  }
  const page = asBriefingPage(item.page);
  if (!page) return null;
  return {
    agent: agent ?? page.agent,
    published: true,
    page,
    revisions,
    responses,
    update_request: updateRequest,
  };
}

export function imageUrl(id: unknown): string | null {
  return typeof id === "string" && IMAGE_ID.test(id)
    ? `/v1/chat-images/${encodeURIComponent(id)}` : null;
}

export function mediaId(id: unknown): string | null {
  return typeof id === "string" && MEDIA_ID.test(id) ? id : null;
}

export function fileUrl(id: unknown): string | null {
  return typeof id === "string" && FILE_ID.test(id)
    ? `/v1/chat-files/${encodeURIComponent(id)}` : null;
}

export function httpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || text.length > 500 || /\s/.test(text)) return null;
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function progressValue(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < 0 || value > 100) return null;
  return Math.round(value);
}

export function updatedLabel(epoch: unknown, nowMs: number = Date.now()): string {
  if (typeof epoch !== "number" || !Number.isFinite(epoch)) return "Update time unknown";
  const ms = epoch * 1000;
  const diff = Math.max(0, nowMs - ms);
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "Updated just now";
  if (minutes < 60) return `Updated ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Updated ${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `Updated ${days} d ago`;
  return `Updated ${new Date(ms).toISOString().slice(0, 10)}`;
}

export function summaryFor(room: BriefingRoomPayload | null, agentId: string): BriefingSummary | null {
  return room?.pages.find(page => page.agent_id === agentId) ?? null;
}

/**
 * v3 roster order: published pages with a known update time sorted most
 * recently updated first (ties keep the server's canonical order), then
 * published pages with an unknown update time, then unpublished agents in the
 * server's canonical order.
 */
export function orderedAgents(room: BriefingRoomPayload | null): BriefingAgent[] {
  if (!room) return [];
  const summaries = new Map<string, BriefingSummary>();
  for (const page of room.pages) summaries.set(page.agent_id, page);
  const decorated = room.agents.map((agent, index) => ({
    agent, index, page: summaries.get(agent.id) ?? null,
  }));
  decorated.sort((left, right) => {
    const leftPublished = left.page !== null;
    const rightPublished = right.page !== null;
    if (leftPublished !== rightPublished) return leftPublished ? -1 : 1;
    const leftAt = left.page?.updated_at ?? null;
    const rightAt = right.page?.updated_at ?? null;
    if (leftAt !== rightAt) {
      if (leftAt === null) return 1;
      if (rightAt === null) return -1;
      return rightAt - leftAt;
    }
    return left.index - right.index;
  });
  return decorated.map(item => item.agent);
}
