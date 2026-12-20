import {test, expect, type Locator, type Page} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  asBriefingDetail, asBriefingRoom, fileUrl, httpUrl, imageUrl, mediaId,
  orderedAgents, progressValue, summaryFor, updatedLabel,
} from "../src/briefing-model";

test.describe("briefing-model contract", () => {
  test("normalizes a room payload and drops malformed rows", () => {
    const room = asBriefingRoom({
      project_id: "proj-1",
      agents: [{id: "agent-1", display_name: "Ada", zone: "Build"},
               {display_name: "No id"}, {id: "agent-2", display_name: ""}],
      pages: [{page_id: "briefing_page_agent-1", agent_id: "agent-1",
               agent: {id: "agent-1", display_name: "Ada", zone: "Build"},
               title: "Build", summary: null, block_count: 3, revision: 2,
               updated_at: 1797700500, author: {kind: "agent", agent_id: "agent-1"}},
              {page_id: "", agent_id: "agent-2"}],
      truncated: true,
      generated_at: 1797700600,
    });
    expect(room).not.toBeNull();
    expect(room!.agents.map(a => a.id)).toEqual(["agent-1", "agent-2"]);
    expect(room!.agents[1].display_name).toBe("agent-2");
    expect(room!.pages).toHaveLength(1);
    expect(room!.pages[0].updated_at).toBe(1797700500);
    expect(room!.truncated).toBe(true);
    expect(summaryFor(room, "agent-1")?.title).toBe("Build");
    expect(summaryFor(room, "agent-2")).toBeNull();
    expect(asBriefingRoom({agents: []})).toBeNull();
    expect(asBriefingRoom(null)).toBeNull();
  });

  test("normalizes detail payloads for published and unpublished agents", () => {
    const hidden = asBriefingDetail({agent: {id: "agent-2", display_name: "Bram", zone: null},
      published: false, page: null});
    expect(hidden).toEqual({agent: {id: "agent-2", display_name: "Bram", zone: null},
      published: false, page: null, revisions: [], responses: [], update_request: null});
    const shown = asBriefingDetail({
      agent: {id: "agent-1", display_name: "Ada", zone: "Build"},
      published: true,
      page: {id: "briefing_page_agent-1", project_id: "proj-1", agent_id: "agent-1",
        agent: null, title: "T", summary: null, revision: 1, created_at: 1, updated_at: 2,
        author: {kind: "agent", agent_id: "agent-1"},
        blocks: [{type: "markdown", content: "hi"}, {nope: true}, {"type": 7}],
        attachments: {"chat_image_abcd1234": {id: "chat_image_abcd1234", kind: "image",
          media_type: "image/png", width: 24, height: 16, size_bytes: 99}}},
    });
    expect(shown?.published).toBe(true);
    expect(shown?.page?.blocks).toEqual([{type: "markdown", content: "hi"}]);
    expect(shown?.page?.attachments["chat_image_abcd1234"].width).toBe(24);
    expect(shown?.revisions).toEqual([]);
    expect(shown?.responses).toEqual([]);
    expect(shown?.update_request).toBeNull();
    expect(asBriefingDetail({published: true, page: null})).toBeNull();
    expect(asBriefingDetail("nope")).toBeNull();
  });

  test("normalizes v3 revisions, responses and the update request", () => {
    const detail = asBriefingDetail({
      agent: {id: "agent-1", display_name: "Ada", zone: "Build"},
      published: true,
      page: {id: "briefing_page_agent-1", project_id: "proj-1", agent_id: "agent-1",
        title: "Latest", summary: null, revision: 3, blocks: [], attachments: {}},
      revisions: [
        {revision: 3, title: "Latest", summary: "Now", updated_at: 1797700500,
          author: {kind: "agent", agent_id: "agent-1"}, block_count: 2, current: true},
        {revision: 2, title: "Older", summary: null, updated_at: 1797700400,
          author: {kind: "operator", role: "admin"}, block_count: 1, current: false},
        {title: "Missing revision"},
        {revision: 0, title: "Zero revision"},
        "nope",
      ],
      responses: [
        {id: "res-1", revision: 3, text: "Looks good",
          author: {kind: "operator", role: "human"}, created_at: "2026-12-19T00:00:00Z",
          project_id: "proj-1", page_id: "briefing_page_agent-1"},
        {id: "", revision: 3, text: "Missing id"},
        {id: "res-2", revision: 3, text: "   "},
        null,
      ],
      update_request: {id: "req-1", note: "Refresh the render",
        author: {kind: "operator", role: "admin", user_hash: "uh"},
        created_at: "2026-12-19T00:05:00Z", revision: 3, project_id: "proj-1"},
    });
    expect(detail).not.toBeNull();
    expect(detail!.revisions).toEqual([
      {revision: 3, updated_at: 1797700500,
        author: {kind: "agent", agent_id: "agent-1"}, block_count: 2,
        title: "Latest", summary: "Now", current: true},
      {revision: 2, updated_at: 1797700400,
        author: {kind: "operator", role: "admin"}, block_count: 1,
        title: "Older", summary: null, current: false},
    ]);
    expect(detail!.responses).toEqual([
      {id: "res-1", revision: 3, text: "Looks good",
        author: {kind: "operator", role: "human"}, created_at: "2026-12-19T00:00:00.000Z"},
    ]);
    expect(detail!.update_request).toEqual({
      id: "req-1", note: "Refresh the render",
      author: {kind: "operator", role: "admin", user_hash: "uh"},
      created_at: "2026-12-19T00:05:00.000Z",
    });
    const unpublished = asBriefingDetail({
      agent: {id: "agent-2", display_name: "Bram", zone: null},
      published: false, page: null, revisions: null, responses: null,
      update_request: {id: "req-2", note: "", author: {kind: "operator", role: "human"},
        created_at: "2026-12-19T00:06:00Z"},
    });
    expect(unpublished?.revisions).toEqual([]);
    expect(unpublished?.responses).toEqual([]);
    expect(unpublished?.update_request?.id).toBe("req-2");
    expect(unpublished?.update_request?.note).toBe("");
    expect(asBriefingDetail({agent: null, published: false, page: null,
      update_request: {note: "No id"}})?.update_request).toBeNull();
    expect(asBriefingDetail({agent: null, published: false, page: null,
      update_request: "nope"})?.update_request).toBeNull();
  });

  test("orders agents by most recently updated page, then unpublished canonically", () => {
    const room = asBriefingRoom({
      project_id: "proj-1",
      agents: [
        {id: "agent-1", display_name: "Ada", zone: "Build"},
        {id: "agent-2", display_name: "Bram", zone: null},
        {id: "agent-3", display_name: "Cleo", zone: "Ops"},
        {id: "agent-4", display_name: "Dax", zone: "Build"},
      ],
      pages: [
        {page_id: "briefing_page_agent-1", agent_id: "agent-1", updated_at: 100},
        {page_id: "briefing_page_agent-3", agent_id: "agent-3", updated_at: null},
        {page_id: "briefing_page_agent-4", agent_id: "agent-4", updated_at: 300},
        {page_id: "briefing_page_ghost", agent_id: "ghost", updated_at: 999},
      ],
    });
    expect(orderedAgents(room).map(agent => agent.id))
      .toEqual(["agent-4", "agent-1", "agent-3", "agent-2"]);
    const tied = asBriefingRoom({
      project_id: "proj-1",
      agents: [
        {id: "agent-1", display_name: "Ada", zone: null},
        {id: "agent-4", display_name: "Dax", zone: null},
      ],
      pages: [
        {page_id: "briefing_page_agent-1", agent_id: "agent-1", updated_at: 100},
        {page_id: "briefing_page_agent-4", agent_id: "agent-4", updated_at: 100},
      ],
    });
    expect(orderedAgents(tied).map(agent => agent.id)).toEqual(["agent-1", "agent-4"]);
    const unpublished = asBriefingRoom({
      project_id: "proj-1",
      agents: [
        {id: "agent-2", display_name: "Bram", zone: null},
        {id: "agent-5", display_name: "Eli", zone: null},
      ],
      pages: [],
    });
    expect(orderedAgents(unpublished).map(agent => agent.id)).toEqual(["agent-2", "agent-5"]);
    expect(orderedAgents(null)).toEqual([]);
  });

  test("normalizes ISO-8601 timestamps with fractional seconds and Z on every timestamp field", () => {
    const summaryIso = "2026-12-19T00:00:00.250Z";
    const generatedIso = "2026-12-19T00:01:00.5Z";
    const pageCreatedIso = "2026-12-18T22:00:00Z";
    const pageUpdatedIso = "2026-12-19T00:00:00.125Z";
    const revisionIso = "2026-12-18T23:59:59.75Z";
    const responseIso = "2026-12-19T00:00:00.123456Z";
    const requestIso = "2026-12-19T00:05:00.600Z";
    const room = asBriefingRoom({
      project_id: "proj-1",
      agents: [{id: "agent-1", display_name: "Ada", zone: "Build"}],
      pages: [{page_id: "briefing_page_agent-1", agent_id: "agent-1",
        updated_at: summaryIso}],
      generated_at: generatedIso,
    });
    expect(room!.pages[0].updated_at).toBe(Date.parse(summaryIso) / 1000);
    expect(room!.generated_at).toBe(Date.parse(generatedIso) / 1000);
    expect(updatedLabel(room!.pages[0].updated_at, Date.parse(summaryIso) + 15 * 60000))
      .toBe("Updated 15 min ago");

    const detail = asBriefingDetail({
      agent: {id: "agent-1", display_name: "Ada", zone: "Build"},
      published: true,
      page: {id: "briefing_page_agent-1", project_id: "proj-1", agent_id: "agent-1",
        title: "ISO page", summary: null, revision: 2, created_at: pageCreatedIso,
        updated_at: pageUpdatedIso, blocks: [], attachments: {}},
      revisions: [{revision: 2, title: "ISO page", summary: null,
        updated_at: revisionIso, author: {kind: "agent", agent_id: "agent-1"},
        block_count: 0, current: true}],
      responses: [{id: "res-iso", revision: 2, text: "Fractional seconds",
        author: {kind: "operator", role: "human"}, created_at: responseIso},
        {id: "res-num", revision: 2, text: "Epoch seconds",
          author: {kind: "operator", role: "human"}, created_at: 1797638400}],
      update_request: {id: "req-iso", note: "ISO request",
        author: {kind: "operator", role: "admin"}, created_at: requestIso},
    });
    expect(detail!.page!.created_at).toBe(Date.parse(pageCreatedIso) / 1000);
    expect(detail!.page!.updated_at).toBe(Date.parse(pageUpdatedIso) / 1000);
    expect(detail!.revisions[0].updated_at).toBe(Date.parse(revisionIso) / 1000);
    expect(detail!.responses[0].created_at)
      .toBe(new Date(Date.parse(responseIso)).toISOString());
    expect(detail!.responses[1].created_at).toBe("2026-12-19T00:00:00.000Z");
    expect(detail!.update_request!.created_at)
      .toBe(new Date(Date.parse(requestIso)).toISOString());

    const invalid = asBriefingDetail({
      agent: null,
      published: true,
      page: {id: "briefing_page_agent-1", project_id: "proj-1", agent_id: "agent-1",
        title: "Bad times", created_at: "yesterday", updated_at: 42,
        blocks: [], attachments: {}},
      revisions: [{revision: 1, title: "Bad revision", updated_at: "not-a-time"}],
      responses: [{id: "res-bad", text: "Bad response", created_at: "2026-13-40T99:99:99Z"}],
      update_request: {id: "req-bad", note: "Bad request", created_at: ""},
    });
    expect(invalid!.page!.created_at).toBeNull();
    expect(invalid!.page!.updated_at).toBe(42);
    expect(invalid!.revisions[0].updated_at).toBeNull();
    expect(invalid!.responses[0].created_at).toBeNull();
    expect(invalid!.update_request!.created_at).toBeNull();
    const badRoom = asBriefingRoom({
      project_id: "proj-1",
      agents: [{id: "agent-1", display_name: "Ada", zone: null}],
      pages: [{page_id: "briefing_page_agent-1", agent_id: "agent-1", updated_at: "soon"}],
      generated_at: "never",
    });
    expect(badRoom!.pages[0].updated_at).toBeNull();
    expect(badRoom!.generated_at).toBeNull();
  });

  test("orders agents newest-first when page timestamps arrive as ISO strings", () => {
    const room = asBriefingRoom({
      project_id: "proj-1",
      agents: [
        {id: "agent-1", display_name: "Ada", zone: "Build"},
        {id: "agent-2", display_name: "Bram", zone: null},
        {id: "agent-3", display_name: "Cleo", zone: "Ops"},
        {id: "agent-4", display_name: "Dax", zone: "Build"},
      ],
      pages: [
        {page_id: "briefing_page_agent-1", agent_id: "agent-1",
          updated_at: "2026-12-19T10:00:00Z"},
        {page_id: "briefing_page_agent-3", agent_id: "agent-3", updated_at: null},
        {page_id: "briefing_page_agent-4", agent_id: "agent-4",
          updated_at: "2026-12-19T12:00:00.500Z"},
      ],
    });
    expect(orderedAgents(room).map(agent => agent.id))
      .toEqual(["agent-4", "agent-1", "agent-3", "agent-2"]);
    const invalid = asBriefingRoom({
      project_id: "proj-1",
      agents: [
        {id: "agent-1", display_name: "Ada", zone: null},
        {id: "agent-5", display_name: "Eli", zone: null},
      ],
      pages: [
        {page_id: "briefing_page_agent-1", agent_id: "agent-1",
          updated_at: "2026-12-19T10:00:00Z"},
        {page_id: "briefing_page_agent-5", agent_id: "agent-5", updated_at: "garbage"},
      ],
    });
    expect(orderedAgents(invalid).map(agent => agent.id)).toEqual(["agent-1", "agent-5"]);
  });

  test("validates URLs, attachment ids and progress values", () => {
    expect(httpUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(httpUrl("http://example.com")).toBe("http://example.com/");
    expect(httpUrl("javascript:alert(1)")).toBeNull();
    expect(httpUrl("ftp://example.com")).toBeNull();
    expect(httpUrl("https://example.com/a b")).toBeNull();
    expect(httpUrl("https://exa\nmple.com")).toBeNull();
    expect(httpUrl(42)).toBeNull();
    expect(imageUrl("chat_image_abcd1234")).toBe("/v1/chat-images/chat_image_abcd1234");
    expect(imageUrl("chat_image_demo")).toBeNull();
    expect(imageUrl("javascript:alert(1)")).toBeNull();
    expect(mediaId("chat_media_abcd1234")).toBe("chat_media_abcd1234");
    expect(mediaId("chat_image_abcd1234")).toBeNull();
    expect(fileUrl("chat_file_abcd1234")).toBe("/v1/chat-files/chat_file_abcd1234");
    expect(fileUrl("../etc/passwd")).toBeNull();
    expect(progressValue(0)).toBe(0);
    expect(progressValue(85.4)).toBe(85);
    expect(progressValue(100)).toBe(100);
    expect(progressValue(101)).toBeNull();
    expect(progressValue(-1)).toBeNull();
    expect(progressValue("50")).toBeNull();
    expect(progressValue(Number.NaN)).toBeNull();
  });

  test("formats epoch-second update labels and never fabricates a time", () => {
    const now = 1_797_700_600_000;
    expect(updatedLabel(1_797_700_580, now)).toBe("Updated just now");
    expect(updatedLabel(1_797_700_600 - 15 * 60, now)).toBe("Updated 15 min ago");
    expect(updatedLabel(1_797_700_600 - 5 * 3600, now)).toBe("Updated 5 h ago");
    expect(updatedLabel(1_797_700_600 - 3 * 86400, now)).toBe("Updated 3 d ago");
    expect(updatedLabel(null, now)).toBe("Update time unknown");
    expect(updatedLabel("2026-12-19T00:00:00Z", now)).toBe("Update time unknown");
  });
});

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5247;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/briefing-room.html`;
let harness: ChildProcess | null = null;

const NOW = Math.floor(Date.now() / 1000);
const IMAGE_ID = "chat_image_abcd1234";
const MEDIA_ID = "chat_media_abcd1234";
const FILE_ID = "chat_file_abcd1234";

const ADA = {id: "agent-1", display_name: "Ada", zone: "Build"};
const BRAM = {id: "agent-2", display_name: "Bram", zone: "Review"};
const CLEO = {id: "agent-3", display_name: "Cleo", zone: null};
const GUS = {id: "agent-gus", display_name: "Gus", zone: "Build"};

function pngBuffer(): Buffer {
  return Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64");
}

function wavBuffer(seconds = 0.5): Buffer {
  const sampleRate = 8000;
  const samples = Math.floor(sampleRate * seconds);
  const dataBytes = samples * 2;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write("WAVEfmt ", 8, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataBytes, 40);
  return buffer;
}

const ATTACHMENTS = {
  [IMAGE_ID]: {id: IMAGE_ID, kind: "image", media_type: "image/png",
    width: 24, height: 16, size_bytes: 123},
  [MEDIA_ID]: {id: MEDIA_ID, kind: "media", media_type: "audio/wav",
    filename: "clip.wav", size_bytes: 44},
  [FILE_ID]: {id: FILE_ID, kind: "file", media_type: "text/plain",
    filename: "report.txt", size_bytes: 7},
};

const ADA_BLOCKS = [
  {type: "markdown", content: `## Terrain
**Done** with [docs](https://example.com/spec)

<script>alert(1)</script>

[bad](javascript:alert(1))

[ftp](ftp://example.com/file)`},
  {type: "image", image_id: IMAGE_ID, alt: "Terrain render", caption: "Preview render"},
  {type: "media", media_id: MEDIA_ID, caption: "Walkthrough"},
  {type: "file", file_id: FILE_ID, label: "Test report"},
  {type: "progress", label: "World generation", value: 85, note: "Biomes pending"},
  {type: "checklist", title: "Milestones", items: [
    {text: "Terrain", done: true}, {text: "Lighting", done: false}]},
  {type: "links", title: "References", items: [
    {label: "Spec", url: "https://example.com/spec"},
    {label: "Bad link", url: "javascript:alert(1)"}]},
  {type: "code", language: "python", content: `print('ok')`},
  {type: "future_widget", payload: 1},
];

const ADA_PAGE = {
  id: "briefing_page_agent-1", project_id: "proj-1", agent_id: "agent-1", agent: ADA,
  title: "Environment build", summary: "Terrain ready for review.",
  blocks: ADA_BLOCKS, attachments: ATTACHMENTS,
  author: {kind: "agent", agent_id: "agent-1"},
  created_at: NOW - 7200, updated_at: NOW - 600, revision: 3,
};

const ADA_PAGE_REV2 = {
  ...ADA_PAGE,
  title: "Lighting pass", summary: "Lighting pass and erosion applied.",
  blocks: [
    {type: "markdown", content: "## Lighting\nExposure tuned."},
    {type: "progress", label: "Lighting pass", value: 70, note: "Ridgeline pending"},
    {type: "checklist", title: "Lighting milestones", items: [
      {text: "Exposure", done: true}, {text: "Fog", done: false}]},
    {type: "code", language: "json", content: `{"exposure": 1.2}`},
    {type: "future_widget", payload: 2},
  ],
  revision: 2, updated_at: NOW - 3660,
};

const ADA_PAGE_REV1 = {
  ...ADA_PAGE,
  title: "First terrain pass", summary: "Initial heightfield.",
  blocks: [
    {type: "markdown", content: "## First pass\nHeightfield generated."},
    {type: "progress", label: "World generation", value: 40, note: "Biomes pending"},
    {type: "future_widget", payload: 0},
  ],
  revision: 1, updated_at: NOW - 7200, created_at: NOW - 7200,
};

const ADA_REVISIONS = [
  {revision: 3, updated_at: NOW - 600, author: {kind: "agent", agent_id: "agent-1"},
    block_count: 9, title: "Environment build", summary: "Terrain ready for review.",
    current: true},
  {revision: 2, updated_at: NOW - 3660, author: {kind: "operator", role: "admin"},
    block_count: 5, title: "Lighting pass", summary: "Lighting pass and erosion applied.",
    current: false},
  {revision: 1, updated_at: NOW - 7200, author: {kind: "agent", agent_id: "agent-1"},
    block_count: 3, title: "First terrain pass", summary: "Initial heightfield.",
    current: false},
];

const ADA_RESPONSES_REV3 = [
  {id: "res-3", revision: 3,
    text: "Terrain looks good. Interiors decision is still open; keep procedural on the table.",
    author: {kind: "operator", role: "human"}, created_at: "2026-12-19T00:00:00Z"},
];
const ADA_RESPONSES_REV2 = [
  {id: "res-2", revision: 2, text: "Lighting exposure looks high on the ridgeline.",
    author: {kind: "operator", role: "human"}, created_at: "2026-12-19T00:00:00Z"},
];

const CLEO_PAGE = {
  id: "briefing_page_agent-3", project_id: "proj-1", agent_id: "agent-3", agent: CLEO,
  title: "Empty page", summary: null, blocks: [], attachments: {},
  author: {kind: "operator"}, created_at: NOW - 3600, updated_at: NOW - 3600, revision: 1,
};

const GUS_PAGE = {
  id: "briefing_page_agent-gus", project_id: "proj-1", agent_id: "agent-gus", agent: GUS,
  title: "Recovery checklist", summary: "The page read failed once and loaded on retry.",
  blocks: [{type: "markdown", content: "## Recovery\nLoaded after retry."}],
  attachments: {}, author: {kind: "agent", agent_id: "agent-gus"},
  created_at: NOW - 1200, updated_at: NOW - 300, revision: 1,
};

const ROOM = {
  project_id: "proj-1",
  agents: [CLEO, BRAM, ADA],
  pages: [
    {page_id: "briefing_page_agent-3", agent_id: "agent-3", agent: CLEO,
      title: "Empty page", summary: null, block_count: 0, revision: 1,
      updated_at: NOW - 3600, author: {kind: "operator"}},
    {page_id: "briefing_page_agent-1", agent_id: "agent-1", agent: ADA,
      title: "Environment build", summary: "Terrain ready for review.", block_count: 9,
      revision: 3, updated_at: NOW - 600, author: {kind: "agent", agent_id: "agent-1"}},
  ],
  limits: {agents: 200, pages: 200, blocks: 40},
  truncated: false,
  generated_at: NOW,
};

const GUS_ROOM = {
  project_id: "proj-1",
  agents: [GUS],
  pages: [{page_id: "briefing_page_agent-gus", agent_id: "agent-gus", agent: GUS,
    title: "Recovery checklist", summary: "The page read failed once and loaded on retry.",
    block_count: 1, revision: 1, updated_at: NOW - 300,
    author: {kind: "agent", agent_id: "agent-gus"}}],
  limits: {agents: 200, pages: 200, blocks: 40},
  truncated: false,
  generated_at: NOW,
};

function defaultDetail(agentId: string, revision: number | null): unknown {
  if (agentId === "agent-1") {
    const rev = revision ?? 3;
    const page = rev === 1 ? ADA_PAGE_REV1 : rev === 2 ? ADA_PAGE_REV2 : ADA_PAGE;
    const responses = rev === 2 ? ADA_RESPONSES_REV2 : rev === 3 ? ADA_RESPONSES_REV3 : [];
    return {agent: ADA, published: true, page, revisions: ADA_REVISIONS,
      responses, update_request: null};
  }
  if (agentId === "agent-2") {
    return {agent: BRAM, published: false, page: null, revisions: [],
      responses: [], update_request: null};
  }
  if (agentId === "agent-3") {
    return {agent: CLEO, published: true, page: CLEO_PAGE,
      revisions: [{revision: 1, updated_at: NOW - 3600, author: {kind: "operator"},
        block_count: 0, title: "Empty page", summary: null, current: true}],
      responses: [], update_request: null};
  }
  if (agentId === "agent-gus") {
    return {agent: GUS, published: true, page: GUS_PAGE,
      revisions: [{revision: 1, updated_at: NOW - 300,
        author: {kind: "agent", agent_id: "agent-gus"}, block_count: 1,
        title: "Recovery checklist", summary: "The page read failed once and loaded on retry.",
        current: true}],
      responses: [], update_request: null};
  }
  return null;
}

type RecordedCall = {agentId: string; payload: Record<string, unknown>;
  idempotencyKey: string | null};

type StubOptions = {
  room?: unknown;
  detail?: (agentId: string, revision: number | null) => unknown;
  failRoom?: number | null;
  failDetail?: Record<string, number>;
  failResponses?: boolean;
  failRequests?: boolean;
  initialRequests?: Record<string, unknown>;
};

type StubState = {
  roomCalls: number;
  detailCalls: Record<string, number>;
  detailUrls: string[];
  methods: string[];
  failRoom: number | null;
  failDetail: Record<string, number>;
  failResponses: boolean;
  failRequests: boolean;
  responses: RecordedCall[];
  requests: RecordedCall[];
  serverRequests: Record<string, unknown>;
};

function agentIdFrom(url: string): string {
  const parts = new URL(url).pathname.split("/");
  return decodeURIComponent(parts[3] ?? "");
}

function jsonBody(route: {request: () => {postDataJSON: () => unknown}}):
  Record<string, unknown> {
  try {
    const value = route.request().postDataJSON();
    return value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

async function stub(page: Page, options: StubOptions = {}): Promise<StubState> {
  const state: StubState = {
    roomCalls: 0,
    detailCalls: {},
    detailUrls: [],
    methods: [],
    failRoom: options.failRoom ?? null,
    failDetail: {...(options.failDetail ?? {})},
    failResponses: options.failResponses ?? false,
    failRequests: options.failRequests ?? false,
    responses: [],
    requests: [],
    serverRequests: {...(options.initialRequests ?? {})},
  };

  await page.route("**/v1/agents/*/briefing*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== "GET" || !url.pathname.endsWith("/briefing")) {
      return route.fallback();
    }
    const agentId = agentIdFrom(request.url());
    const revisionParam = url.searchParams.get("revision");
    const revision = revisionParam !== null && /^[0-9]+$/.test(revisionParam)
      ? Number(revisionParam) : null;
    state.detailCalls[agentId] = (state.detailCalls[agentId] ?? 0) + 1;
    state.detailUrls.push(`${url.pathname}${url.search}`);
    state.methods.push(request.method());
    const fail = state.failDetail[agentId];
    if (fail) {
      return route.fulfill({status: fail, json: {error: {code: "service_unavailable",
        message: "HTTP 503 upstream failed request_id=req-detail-9 endpoint /v1/agents/x/briefing"}}});
    }
    const base = options.detail ? options.detail(agentId, revision) : defaultDetail(agentId, revision);
    if (!base) {
      return route.fulfill({status: 404, json: {error: {code: "not_found", message: "not found"}}});
    }
    const serverRequest = state.serverRequests[agentId];
    const data = serverRequest
      ? {...(base as Record<string, unknown>), update_request: serverRequest}
      : base;
    return route.fulfill({json: {data}});
  });

  await page.route("**/v1/agents/*/briefing/responses", route => {
    const request = route.request();
    const payload = jsonBody(route);
    state.methods.push(request.method());
    state.responses.push({agentId: agentIdFrom(request.url()), payload,
      idempotencyKey: request.headers()["idempotency-key"] ?? null});
    if (state.failResponses) {
      return route.fulfill({status: 500, json: {error: {code: "internal_error", message: "boom"}}});
    }
    return route.fulfill({json: {data: {
      id: `res-new-${state.responses.length}`,
      revision: payload.revision,
      text: payload.text,
      author: {kind: "operator", role: "human"},
      created_at: new Date().toISOString(),
    }}});
  });

  await page.route("**/v1/agents/*/briefing/update-request", route => {
    const request = route.request();
    const payload = jsonBody(route);
    const agentId = agentIdFrom(request.url());
    state.methods.push(request.method());
    state.requests.push({agentId, payload,
      idempotencyKey: request.headers()["idempotency-key"] ?? null});
    if (state.failRequests) {
      return route.fulfill({status: 500, json: {error: {code: "internal_error", message: "boom"}}});
    }
    const saved = {
      id: `req-new-${state.requests.length}`,
      note: typeof payload.note === "string" ? payload.note : "",
      author: {kind: "operator", role: "human"},
      created_at: new Date().toISOString(),
    };
    state.serverRequests[agentId] = saved;
    return route.fulfill({json: {data: saved}});
  });

  await page.route("**/v1/projects/*/briefing-room", route => {
    state.roomCalls += 1;
    state.methods.push(route.request().method());
    if (state.failRoom) {
      return route.fulfill({status: state.failRoom, json: {error: {code: "internal_error",
        message: "HTTP 500 request_id=req-room-1 endpoint /v1/projects/proj-1/briefing-room"}}});
    }
    return route.fulfill({json: {data: options.room ?? ROOM}});
  });

  await page.route("**/v1/chat-images/*", route => route.fulfill({
    status: 200, headers: {"content-type": "image/png"}, body: pngBuffer()}));
  await page.route("**/v1/chat-files/*", route => route.fulfill({
    status: 200, headers: {"content-type": "text/plain"}, body: "report\n"}));
  await page.route("**/v1/chat-media/*", route => {
    const wav = wavBuffer();
    const headers = {"content-type": "audio/wav", "accept-ranges": "bytes",
      "content-length": String(wav.length)};
    if (route.request().method() === "HEAD") {
      return route.fulfill({status: 200, headers, body: ""});
    }
    return route.fulfill({status: 200, headers, body: wav});
  });

  return state;
}

type ConsoleGuard = {
  assertClean: (allowed?: RegExp[]) => void;
  errors: string[];
  pageErrors: string[];
};

function trackConsole(page: Page): ConsoleGuard {
  const errors: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(String(error)));
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text());
  });
  return {
    errors,
    pageErrors,
    assertClean(allowed: RegExp[] = []) {
      expect(pageErrors, `uncaught page errors: ${pageErrors.join(" | ")}`).toEqual([]);
      const unexpected = errors.filter(text => !allowed.some(pattern => pattern.test(text)));
      expect(unexpected, `console errors: ${unexpected.join(" | ")}`).toEqual([]);
    },
  };
}

const HTTP_FAILURE = /Failed to load resource: the server responded with a status of (500|503)/;

async function expectNoTechnicalDetail(locator: Locator) {
  const text = await locator.innerText();
  expect(text).not.toMatch(
    /HTTP|(?:400|401|403|404|500|503)|\bcode\b|\bstatus\b|request[ _-]?id|request id|error[ _-]?code|endpoint|traceback|internal_error|service_unavailable|forbidden/i);
}

async function waitForHarness() {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    try {
      const response = await fetch(HARNESS);
      if (response.ok) return;
    } catch {
      // Server still starting.
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error("briefing room harness did not start");
}

test.describe("Briefing Room view", () => {
  test.beforeAll(async () => {
    harness = spawn(process.execPath,
      ["node_modules/vite/bin/vite.js", "--port", String(HARNESS_PORT), "--strictPort",
        "--host", "127.0.0.1"], {cwd: DASHBOARD, stdio: "ignore"});
    await waitForHarness();
  });

  test.afterAll(() => {
    harness?.kill();
    harness = null;
  });

  test("renders the roster by recency and every block type on a full page", async ({page}) => {
    const guard = trackConsole(page);
    const state = await stub(page);
    await page.goto(HARNESS);
    await expect(page.getByTestId("briefing-room")).toBeVisible();
    await expect(page.getByTestId("br-agent")).toHaveCount(3);
    const order = await page.locator('[data-testid="br-agent"]')
      .evaluateAll(nodes => nodes.map(node => node.getAttribute("data-agent")));
    expect(order).toEqual(["agent-1", "agent-3", "agent-2"]);
    await expect(page.getByText("Most recently updated first", {exact: true})).toBeVisible();
    await expect(page.locator('[data-testid="br-agent"][data-agent="agent-2"]'))
      .toHaveAttribute("data-published", "false");
    await expect(page.locator('[data-testid="br-agent"][data-agent="agent-2"]'))
      .toContainText("No briefing yet");
    await expect(page.locator('[data-testid="br-agent"][data-agent="agent-2"]'))
      .toContainText("Not published");
    const adaButton = page.locator('[data-testid="br-agent"][data-agent="agent-1"]');
    await expect(adaButton).toHaveAttribute("aria-pressed", "true");
    await expect(adaButton).toContainText("Ada");
    await expect(adaButton).toContainText("Build");
    await expect(adaButton).toContainText("Environment build");
    await expect(adaButton).toContainText("9 blocks");
    await expect(adaButton).toContainText("rev 3");
    await expect(page.locator('[data-testid="br-agent"][data-agent="agent-3"]'))
      .toContainText("Empty page");
    await expect(page.locator('[data-testid="br-agent"][data-agent="agent-3"]'))
      .toContainText("0 blocks");

    const pane = page.getByTestId("br-page");
    await expect(pane).toContainText("Environment build");
    await expect(pane).toContainText("Terrain ready for review.");
    await expect(pane).toContainText("Revision 3 of 3");
    await expect(pane.locator(".br-markdown h4")).toHaveText("Terrain");
    await expect(pane.locator(".br-markdown strong")).toHaveText("Done");
    await expect(pane.locator(".br-markdown")).toContainText("<script>alert(1)</script>");
    await expect(pane.locator(".br-markdown script")).toHaveCount(0);
    await expect(pane.locator(".br-markdown a")).toHaveCount(1);
    await expect(pane.locator('.br-markdown a[href="https://example.com/spec"]')).toHaveCount(1);
    await expect(page.locator('a[href^="javascript:"]')).toHaveCount(0);
    await expect(page.locator('a[href^="ftp:"]')).toHaveCount(0);

    const image = pane.locator('.br-block[data-block="image"] img');
    await expect(image).toHaveAttribute("src", `/v1/chat-images/${IMAGE_ID}`);
    await expect(image).toHaveAttribute("alt", "Terrain render");
    await expect(page.getByRole("img", {name: "Terrain render"})).toBeVisible();
    await expect(pane.locator('.br-block[data-block="image"] figcaption'))
      .toContainText("Preview render");

    const media = pane.locator('.br-block[data-block="media"]');
    await expect(media.locator('[data-testid="chat-media"]')).toHaveAttribute("data-media-id", MEDIA_ID);
    const audio = media.locator("audio");
    await expect(audio).toBeVisible();
    await expect(audio).toHaveAttribute("controls", "");
    await expect(audio).toHaveAttribute("aria-label", "Walkthrough");
    await expect(audio).toHaveAttribute("src", `/v1/chat-media/${MEDIA_ID}`);
    await expect(media.locator("figcaption")).toContainText("Walkthrough");
    const playback = await audio.evaluate(async (element: HTMLAudioElement) => {
      element.muted = true;
      await element.play();
      const playing = !element.paused;
      element.pause();
      return {playing, paused: element.paused};
    });
    expect(playback.playing).toBe(true);
    expect(playback.paused).toBe(true);

    await expect(pane.locator(".br-file-link")).toHaveAttribute("href", `/v1/chat-files/${FILE_ID}`);
    await expect(pane.locator(".br-file-link")).toContainText("Test report");
    await expect(pane.locator(".br-file-link")).toContainText("7 B");

    const progressbar = pane.locator('.br-block[data-block="progress"] [role="progressbar"]');
    await expect(progressbar).toHaveAttribute("aria-valuenow", "85");
    await expect(progressbar).toHaveAttribute("aria-valuemin", "0");
    await expect(progressbar).toHaveAttribute("aria-valuemax", "100");
    await expect(progressbar).toHaveAttribute("aria-label", "World generation");
    await expect(pane.locator(".br-progress-value")).toHaveText("85% - agent-declared");
    await expect(pane.locator(".br-progress-value")).toBeVisible();
    await expect(pane.locator(".br-progress-note")).toContainText("Biomes pending");

    await expect(pane.locator(".br-checklist-item")).toHaveCount(2);
    const doneItem = pane.locator('.br-checklist-item[data-done="true"]');
    const openItem = pane.locator('.br-checklist-item[data-done="false"]');
    await expect(doneItem).toContainText("Terrain");
    await expect(doneItem).toContainText("(done)");
    await expect(openItem).toContainText("Lighting");
    await expect(openItem).toContainText("(open)");

    const links = pane.locator('.br-block[data-block="links"]');
    await expect(links.locator("h3")).toHaveText("References");
    await expect(links.locator("a")).toHaveCount(1);
    await expect(links.locator("a")).toHaveAttribute("href", "https://example.com/spec");
    await expect(links.locator("a")).toHaveAttribute("target", "_blank");
    await expect(links.locator(".br-invalid-link")).toHaveText("Bad link (link unavailable)");
    await expect(links.locator(".br-invalid-link").locator("xpath=self::a")).toHaveCount(0);

    await expect(pane.locator('.br-block[data-block="code"] pre')).toHaveAttribute("data-lang", "python");
    await expect(pane.locator('.br-block[data-block="code"] code')).toHaveText("print('ok')");
    await expect(pane.locator('.br-block[data-block="unsupported"]'))
      .toContainText('Unsupported block type "future_widget"');
    expect(state.methods.every(method => method === "GET")).toBe(true);
    guard.assertClean();
  });

  test("normalizes ISO timestamp room and detail payloads in the rendered view", async ({page}) => {
    const guard = trackConsole(page);
    const now = Math.floor(Date.now() / 1000);
    const isoAt = (seconds: number) => new Date(seconds * 1000).toISOString();
    const isoRoom = {
      ...ROOM,
      pages: [
        {...ROOM.pages[0], updated_at: isoAt(now - 3600)},
        {...ROOM.pages[1], updated_at: isoAt(now - 600).replace(".000Z", ".500Z")},
      ],
      generated_at: isoAt(now),
    };
    const isoDetail = (agentId: string, revision: number | null) => {
      const base = defaultDetail(agentId, revision) as Record<string, unknown> | null;
      if (!base || agentId !== "agent-1") return base;
      const basePage = base.page as Record<string, unknown>;
      const revisions = (base.revisions as Array<Record<string, unknown>>).map(item => ({
        ...item, updated_at: isoAt(item.updated_at as number),
      }));
      const responses = (base.responses as Array<Record<string, unknown>>).map(item => ({
        ...item, created_at: isoAt(now - 120).replace(".000Z", ".250Z"),
      }));
      return {
        ...base,
        page: {...basePage,
          created_at: isoAt(basePage.created_at as number),
          updated_at: isoAt(basePage.updated_at as number)},
        revisions,
        responses,
        update_request: {id: "req-iso-view", note: "Refresh via ISO payload.",
          author: {kind: "operator", role: "admin"}, created_at: isoAt(now - 60)},
      };
    };
    await stub(page, {room: isoRoom, detail: isoDetail});
    await page.goto(HARNESS);
    await expect(page.getByTestId("briefing-room")).toBeVisible();
    await expect(page.getByTestId("br-agent")).toHaveCount(3);
    const order = await page.locator('[data-testid="br-agent"]')
      .evaluateAll(nodes => nodes.map(node => node.getAttribute("data-agent")));
    expect(order).toEqual(["agent-1", "agent-3", "agent-2"]);
    const adaButton = page.locator('[data-testid="br-agent"][data-agent="agent-1"]');
    await expect(adaButton).toContainText("Updated 10 min ago");
    await expect(adaButton).not.toContainText("Update time unknown");
    const cleoButton = page.locator('[data-testid="br-agent"][data-agent="agent-3"]');
    await expect(cleoButton).toContainText("Updated 1 h ago");
    await expect(cleoButton).not.toContainText("Update time unknown");
    const pane = page.getByTestId("br-page");
    await expect(pane).toContainText("Environment build");
    await expect(pane).toContainText("Updated 10 min ago");
    await expect(pane).not.toContainText("Update time unknown");
    const historyTimes = page.locator(".hist-item .hi-time");
    await expect(historyTimes).toHaveCount(3);
    await expect(historyTimes.nth(0)).toHaveText("Updated 10 min ago");
    await expect(historyTimes.nth(1)).toHaveText("Updated 1 h ago");
    await expect(historyTimes.nth(2)).toHaveText("Updated 2 h ago");
    const generated = page.locator(".br-generated");
    await expect(generated).toContainText("Updated");
    await expect(generated).not.toContainText("Update time unknown");
    await expect(page.locator(".req-banner-text")).toHaveText("Update requested from Ada.");
    guard.assertClean();
  });

  test("renders untrusted markdown safely and never emits a javascript or non-http link", async ({page}) => {
    const guard = trackConsole(page);
    await stub(page);
    await page.goto(HARNESS);
    const pane = page.getByTestId("br-page");
    await expect(pane).toContainText("Environment build");
    await expect(pane.locator(".br-markdown")).toContainText("<script>alert(1)</script>");
    await expect(pane.locator(".br-markdown script")).toHaveCount(0);
    await expect(pane.locator(".br-markdown")).toContainText("[bad](javascript:alert(1))");
    await expect(pane.locator(".br-markdown")).toContainText("[ftp](ftp://example.com/file)");
    await expect(page.locator('a[href^="javascript:"]')).toHaveCount(0);
    await expect(page.locator('a[href^="ftp:"]')).toHaveCount(0);
    await expect(pane.locator('.br-markdown a[href="https://example.com/spec"]')).toHaveCount(1);
    await expect(page.locator("[contenteditable]")).toHaveCount(0);
    guard.assertClean();
  });

  test("unpublished and empty pages show their own states and request controls", async ({page}) => {
    const guard = trackConsole(page);
    await stub(page);
    await page.goto(HARNESS);
    await page.locator('[data-testid="br-agent"][data-agent="agent-2"]').click();
    const unpublished = page.getByTestId("briefing-unpublished");
    await expect(unpublished).toContainText("Bram has not published a briefing yet.");
    await expect(unpublished).toContainText("hivemind_update_agent_briefing");
    await expect(unpublished).toContainText("PUT /v1/agents/{agent_id}/briefing");
    await expect(page.locator("textarea")).toHaveCount(0);
    await expect(page.getByRole("button", {name: "Post response", exact: true})).toHaveCount(0);
    await expect(page.getByText("Add a response", {exact: true})).toHaveCount(0);
    await expect(page.getByRole("button", {name: "Request update", exact: true})).toBeVisible();
    await expect(page.locator(".responses")).toHaveCount(0);

    await page.locator('[data-testid="br-agent"][data-agent="agent-3"]').click();
    await expect(page.getByTestId("briefing-empty-page")).toContainText("No blocks on this page.");
    await expect(page.getByTestId("br-page")).toContainText("Edited by operator");
    await expect(page.getByRole("button", {name: "Request update", exact: true})).toBeVisible();
    await expect(page.locator("textarea")).toHaveCount(1);
    await expect(page.getByRole("heading", {name: "Responses (0)", exact: true})).toBeVisible();
    await expect(page.getByText("No responses yet.", {exact: true})).toBeVisible();
    await page.getByRole("button", {name: "Request update", exact: true}).click();
    const panel = page.locator('[data-panel="request-update"]');
    await expect(panel.getByRole("heading", {name: "Request an update from Cleo", exact: true})).toBeVisible();
    await expect(page.locator("textarea")).toHaveCount(2);
    await panel.getByRole("button", {name: "Cancel", exact: true}).click();
    await expect(panel).toHaveCount(0);
    await expect(page.locator("textarea")).toHaveCount(1);
    guard.assertClean();
  });

  test("a room failure shows a generic alert without technical detail and retry recovers", async ({page}) => {
    const guard = trackConsole(page);
    const state = await stub(page, {failRoom: 500});
    await page.goto(HARNESS);
    const alert = page.getByTestId("briefing-error");
    await expect(alert).toBeVisible();
    await expect(alert.getByRole("heading", {name: "Could not load the briefing room."})).toBeVisible();
    await expect(alert).toContainText("The room read failed before any agent page was listed. Nothing was changed. Retry the read.");
    await expect(alert.getByRole("button", {name: "Retry", exact: true})).toBeVisible();
    await expectNoTechnicalDetail(alert);
    await expect(page.getByTestId("briefing-empty-room")).toHaveCount(0);
    await expect(page.getByRole("button", {name: "Request update", exact: true})).toHaveCount(0);
    await expect(page.locator('[data-panel="request-update"]')).toHaveCount(0);
    await expect(page.locator("textarea")).toHaveCount(0);
    await expect(page.locator("input")).toHaveCount(0);
    await expect(page.getByText("Add a response", {exact: true})).toHaveCount(0);
    await expect(page.getByLabel("Response message")).toHaveCount(0);

    state.failRoom = null;
    await alert.getByRole("button", {name: "Retry", exact: true}).click();
    await expect(page.getByTestId("br-agent")).toHaveCount(3);
    await expect(page.getByTestId("briefing-error")).toHaveCount(0);
    await expect(page.getByTestId("br-page")).toContainText("Terrain ready for review.");
    await expect(page.getByRole("button", {name: "Request update", exact: true})).toBeVisible();
    await expect(page.locator("textarea")).toHaveCount(1);
    guard.assertClean([HTTP_FAILURE]);
  });

  test("an empty room has no request or response controls", async ({page}) => {
    const guard = trackConsole(page);
    await stub(page, {room: {...ROOM, agents: [], pages: []}});
    await page.goto(HARNESS);
    const empty = page.getByTestId("briefing-empty-room");
    await expect(empty).toBeVisible();
    await expect(empty.getByRole("heading", {name: "No agents yet.", exact: true})).toBeVisible();
    await expect(empty).toContainText("Agents appear here once the workspace has one, and each can publish its own page.");
    await expect(page.getByRole("button", {name: "Request update", exact: true})).toHaveCount(0);
    await expect(page.locator('[data-panel="request-update"]')).toHaveCount(0);
    await expect(page.locator("textarea")).toHaveCount(0);
    await expect(page.getByText("Add a response", {exact: true})).toHaveCount(0);
    await expect(page.getByTestId("briefing-error")).toHaveCount(0);
    guard.assertClean();
  });

  test("a detail failure hides request controls and textareas, and retry page recovers", async ({page}) => {
    const guard = trackConsole(page);
    const state = await stub(page, {room: GUS_ROOM, failDetail: {"agent-gus": 503}});
    await page.goto(HARNESS);
    const error = page.getByTestId("br-detail-error");
    await expect(error).toBeVisible();
    await expect(error.getByRole("heading", {name: "Could not load this page."})).toBeVisible();
    await expectNoTechnicalDetail(error);
    await expect(page.getByRole("button", {name: "Request update", exact: true})).toHaveCount(0);
    await expect(page.locator('[data-panel="request-update"]')).toHaveCount(0);
    await expect(page.locator("textarea")).toHaveCount(0);
    await expect(page.getByRole("button", {name: "Post response", exact: true})).toHaveCount(0);
    await expect(page.getByText("Add a response", {exact: true})).toHaveCount(0);
    await expect(page.getByLabel("Response message")).toHaveCount(0);

    delete state.failDetail["agent-gus"];
    await error.getByRole("button", {name: "Retry page", exact: true}).click();
    await expect(page.getByTestId("br-detail-error")).toHaveCount(0);
    const pane = page.getByTestId("br-page");
    await expect(pane).toContainText("Recovery checklist");
    await expect(pane).toContainText("The page read failed once and loaded on retry.");
    const requestButton = page.getByRole("button", {name: "Request update", exact: true});
    await expect(requestButton).toBeVisible();
    await requestButton.click();
    await expect(page.locator('[data-panel="request-update"]')
      .getByRole("heading", {name: "Request an update from Gus", exact: true})).toBeVisible();
    await expect(page.locator("textarea")).toHaveCount(2);
    expect(state.detailCalls["agent-gus"]).toBeGreaterThanOrEqual(2);
    guard.assertClean([HTTP_FAILURE]);
  });

  test("history timeline lists revisions newest first and selects old revisions", async ({page}) => {
    const guard = trackConsole(page);
    const state = await stub(page);
    await page.goto(HARNESS);
    const pane = page.getByTestId("br-page");
    await expect(pane).toContainText("Environment build");
    const historyButtons = page.locator("[data-revision]");
    await expect(historyButtons).toHaveCount(3);
    const revisions = await historyButtons.evaluateAll(
      nodes => nodes.map(node => node.getAttribute("data-revision")));
    expect(revisions).toEqual(["3", "2", "1"]);
    const rev3 = page.locator('[data-revision="3"]');
    const rev2 = page.locator('[data-revision="2"]');
    const rev1 = page.locator('[data-revision="1"]');
    await expect(rev3).toContainText("Rev 3");
    await expect(rev3).toContainText("Current");
    await expect(rev3).toHaveAttribute("aria-current", "true");
    await expect(rev2).not.toHaveAttribute("aria-current", "true");
    await expect(rev2).not.toContainText("Current");

    await rev2.click();
    await expect.poll(() => state.detailUrls)
      .toContain("/v1/agents/agent-1/briefing?revision=2");
    await expect(pane).toContainText("Lighting pass");
    await expect(pane).toContainText("Lighting pass and erosion applied.");
    await expect(rev2).toHaveAttribute("aria-current", "true");
    await expect(rev3).not.toHaveAttribute("aria-current", "true");
    await expect(rev3).toContainText("Current");
    const hbText = page.locator(".hb-text");
    await expect(hbText).toHaveText("Viewing history: revision 2 of 3. Current revision is 3.");
    await expect(hbText).toHaveAttribute("role", "status");
    const back = page.getByRole("button", {name: "Back to current", exact: true});
    await expect(back).toBeVisible();
    await back.click();
    await expect(page.locator(".hist-banner")).toHaveCount(0);
    await expect(pane).toContainText("Environment build");
    await expect(rev3).toHaveAttribute("aria-current", "true");
    await expect(rev2).not.toHaveAttribute("aria-current", "true");

    await rev1.click();
    await expect.poll(() => state.detailUrls)
      .toContain("/v1/agents/agent-1/briefing?revision=1");
    await expect(pane).toContainText("First terrain pass");
    await expect(page.locator(".hb-text"))
      .toHaveText("Viewing history: revision 1 of 3. Current revision is 3.");
    await expect(page.getByRole("heading", {name: "Responses (0)", exact: true})).toBeVisible();
    await expect(page.getByText("No responses yet.", {exact: true})).toBeVisible();
    guard.assertClean();
  });

  test("there is no block outline UI on desktop or mobile", async ({page}) => {
    const guard = trackConsole(page);
    await stub(page);
    await page.setViewportSize({width: 1280, height: 900});
    await page.goto(HARNESS);
    await expect(page.getByTestId("br-page")).toContainText("Environment build");
    for (const viewport of [{width: 1280, height: 900}, {width: 390, height: 844}]) {
      await page.setViewportSize(viewport);
      await expect(page.getByText("On this page", {exact: true})).toHaveCount(0);
      await expect(page.getByText("Page outline", {exact: true})).toHaveCount(0);
      await expect(page.getByText("OUTLINE", {exact: true})).toHaveCount(0);
      await expect(page.locator(".rail-item, [data-rail], #outline, nav[aria-label='Page outline']"))
        .toHaveCount(0);
    }
    guard.assertClean();
  });

  test("responses post per revision with validation, payload and separate threads", async ({page}) => {
    const guard = trackConsole(page);
    const state = await stub(page);
    await page.goto(HARNESS);
    const pane = page.getByTestId("br-page");
    await expect(pane).toContainText("Environment build");
    await expect(page.getByRole("heading", {name: "Responses (1)", exact: true})).toBeVisible();
    await expect(pane).toContainText("Terrain looks good. Interiors decision is still open; keep procedural on the table.");
    await expect(page.getByText("Add a response", {exact: true})).toBeVisible();
    const textarea = page.getByLabel("Response message");
    await expect(textarea).toHaveAttribute("placeholder", "Write a response or review...");
    await expect(textarea).toHaveAttribute("maxlength", "600");
    await expect(textarea).toHaveAttribute("rows", "3");
    const postButton = page.getByRole("button", {name: "Post response", exact: true});
    await expect(postButton).toBeVisible();

    await postButton.click();
    await expect(page.getByRole("alert").filter({hasText: "Write a response first."})).toBeVisible();
    await expect(textarea).toBeFocused();
    expect(state.responses).toHaveLength(0);

    await textarea.fill("Reviewed: lighting and terrain look good.");
    await postButton.click();
    await expect.poll(() => state.responses.length).toBe(1);
    expect(state.responses[0].payload).toEqual(
      {revision: 3, text: "Reviewed: lighting and terrain look good."});
    expect(state.responses[0].idempotencyKey).toBeTruthy();
    expect((state.responses[0].idempotencyKey ?? "").length).toBeGreaterThan(10);
    await expect(page.getByText("Response posted.", {exact: true})).toBeVisible();
    await expect(textarea).toHaveValue("");
    await expect(page.getByRole("heading", {name: "Responses (2)", exact: true})).toBeVisible();
    await expect(page.locator(".resp-list")).toContainText("Reviewed: lighting and terrain look good.");
    await expect(page.locator(".resp-list")).toContainText("just now");
    await expect(page.locator(".resp-list")).toContainText("Operator");

    await page.locator('[data-revision="2"]').click();
    await expect(pane).toContainText("Lighting pass");
    await expect(page.getByRole("heading", {name: "Responses (1)", exact: true})).toBeVisible();
    await expect(page.locator(".resp-list")).toContainText("Lighting exposure looks high on the ridgeline.");
    await expect(page.locator(".resp-list")).not.toContainText("Reviewed: lighting and terrain look good.");
    const rev2Textarea = page.getByLabel("Response message");
    await rev2Textarea.fill("Lighting note for rev 2.");
    await page.getByRole("button", {name: "Post response", exact: true}).click();
    await expect.poll(() => state.responses.length).toBe(2);
    expect(state.responses[1].payload).toEqual({revision: 2, text: "Lighting note for rev 2."});
    await expect(page.getByRole("heading", {name: "Responses (2)", exact: true})).toBeVisible();
    await expect(page.locator(".resp-list")).toContainText("Lighting note for rev 2.");
    await expect(page.locator(".resp-list")).not.toContainText("Reviewed: lighting and terrain look good.");

    await page.locator('[data-revision="3"]').click();
    await expect(pane).toContainText("Environment build");
    await expect(page.getByRole("heading", {name: "Responses (2)", exact: true})).toBeVisible();
    await expect(page.locator(".resp-list")).toContainText("Reviewed: lighting and terrain look good.");
    await expect(page.locator(".resp-list")).not.toContainText("Lighting note for rev 2.");
    guard.assertClean();
  });

  test("a failed response post shows an error and never fakes success", async ({page}) => {
    const guard = trackConsole(page);
    const state = await stub(page, {failResponses: true});
    await page.goto(HARNESS);
    await expect(page.getByTestId("br-page")).toContainText("Environment build");
    const textarea = page.getByLabel("Response message");
    await textarea.fill("Will not persist yet.");
    await page.getByRole("button", {name: "Post response", exact: true}).click();
    await expect.poll(() => state.responses.length).toBe(1);
    await expect(page.getByRole("alert").filter({hasText: "Could not post the response. Try again."}))
      .toBeVisible();
    await expect(page.getByRole("heading", {name: "Responses (1)", exact: true})).toBeVisible();
    await expect(page.locator(".resp-list")).not.toContainText("Will not persist yet.");
    await expect(page.getByText("Response posted.", {exact: true})).toHaveCount(0);
    await expect(textarea).toHaveValue("Will not persist yet.");

    state.failResponses = false;
    await page.getByRole("button", {name: "Post response", exact: true}).click();
    await expect.poll(() => state.responses.length).toBe(2);
    await expect(page.getByRole("heading", {name: "Responses (2)", exact: true})).toBeVisible();
    await expect(page.locator(".resp-list")).toContainText("Will not persist yet.");
    await expect(page.getByText("Response posted.", {exact: true})).toBeVisible();
    guard.assertClean([HTTP_FAILURE]);
  });

  test("request update panel opens with focus, aria-expanded and discardable draft", async ({page}) => {
    const guard = trackConsole(page);
    await stub(page);
    await page.goto(HARNESS);
    await expect(page.getByTestId("br-page")).toContainText("Environment build");
    const requestButton = page.getByRole("button", {name: "Request update", exact: true});
    await expect(requestButton).toBeVisible();
    await expect(requestButton).toHaveAttribute("aria-expanded", "false");
    const panel = page.locator('[data-panel="request-update"]');
    await expect(panel).toHaveCount(0);
    await expect(page.locator("textarea")).toHaveCount(1);

    await requestButton.click();
    await expect(requestButton).toHaveAttribute("aria-expanded", "true");
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("heading", {name: "Request an update from Ada", exact: true})).toBeVisible();
    await expect(panel.getByText("Update request note", {exact: true})).toBeVisible();
    const note = panel.getByLabel("Update request note");
    await expect(note).toHaveAttribute("aria-label", "Update request note");
    await expect(note).toHaveAttribute("placeholder", "What should Ada update? (optional)");
    await expect(note).toHaveAttribute("maxlength", "300");
    await expect(note).toHaveAttribute("rows", "2");
    await expect(note).toBeFocused();
    await expect(page.locator("textarea")).toHaveCount(2);
    await expect(panel.getByRole("button", {name: "Send request", exact: true})).toBeVisible();
    await expect(panel.getByRole("button", {name: "Cancel", exact: true})).toBeVisible();

    await note.fill("Draft to discard with Escape");
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(requestButton).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("textarea")).toHaveCount(1);
    await requestButton.click();
    await expect(panel.getByLabel("Update request note")).toHaveValue("");
    await expect(panel.getByLabel("Update request note")).toBeFocused();
    await panel.getByLabel("Update request note").fill("Draft to discard with Cancel");
    await panel.getByRole("button", {name: "Cancel", exact: true}).click();
    await expect(panel).toHaveCount(0);
    await expect(page.locator("textarea")).toHaveCount(1);
    await requestButton.click();
    await expect(panel.getByLabel("Update request note")).toHaveValue("");
    guard.assertClean();
  });

  test("request update sends a note, replaces it on a second request and persists via the server", async ({page}) => {
    const guard = trackConsole(page);
    const state = await stub(page);
    await page.goto(HARNESS);
    const pane = page.getByTestId("br-page");
    await expect(pane).toContainText("Environment build");
    const requestButton = page.getByRole("button", {name: "Request update", exact: true});
    const panel = page.locator('[data-panel="request-update"]');
    const banner = page.locator(".req-banner");

    await requestButton.click();
    await panel.getByLabel("Update request note")
      .fill("Please refresh the terrain render for the autumn review.");
    await panel.getByRole("button", {name: "Send request", exact: true}).click();
    await expect.poll(() => state.requests.length).toBe(1);
    expect(state.requests[0].payload).toEqual(
      {note: "Please refresh the terrain render for the autumn review."});
    expect(state.requests[0].idempotencyKey).toBeTruthy();
    expect((state.requests[0].idempotencyKey ?? "").length).toBeGreaterThan(10);
    await expect(panel).toHaveCount(0);
    await expect(requestButton).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("textarea")).toHaveCount(1);
    await expect(banner).toHaveAttribute("role", "status");
    await expect(banner.locator(".req-banner-text")).toHaveText("Update requested from Ada.");
    await expect(banner.locator(".req-note"))
      .toHaveText("Note: Please refresh the terrain render for the autumn review.");

    await requestButton.click();
    await panel.getByLabel("Update request note").fill("Focus on interiors next.");
    await panel.getByRole("button", {name: "Send request", exact: true}).click();
    await expect.poll(() => state.requests.length).toBe(2);
    expect(state.requests[1].payload).toEqual({note: "Focus on interiors next."});
    await expect(banner.locator(".req-banner-text")).toHaveText("Update requested from Ada.");
    await expect(banner.locator(".req-note")).toHaveCount(1);
    await expect(banner.locator(".req-note")).toHaveText("Note: Focus on interiors next.");

    await page.locator('[data-revision="2"]').click();
    await expect(pane).toContainText("Lighting pass");
    await expect(banner.locator(".req-banner-text")).toHaveText("Update requested from Ada.");
    await expect(banner.locator(".req-note")).toHaveText("Note: Focus on interiors next.");
    await page.getByRole("button", {name: "Back to current", exact: true}).click();
    await expect(pane).toContainText("Environment build");
    await expect(banner.locator(".req-banner-text")).toHaveText("Update requested from Ada.");

    await page.locator('[data-testid="br-agent"][data-agent="agent-3"]').click();
    await expect(pane).toContainText("Empty page");
    await expect(banner).toHaveCount(0);
    await page.locator('[data-testid="br-agent"][data-agent="agent-1"]').click();
    await expect(pane).toContainText("Environment build");
    await expect(banner.locator(".req-banner-text")).toHaveText("Update requested from Ada.");

    await page.reload();
    await expect(pane).toContainText("Environment build");
    await expect(banner.locator(".req-banner-text")).toHaveText("Update requested from Ada.");
    await expect(banner.locator(".req-note")).toHaveText("Note: Focus on interiors next.");
    expect(state.requests).toHaveLength(2);
    guard.assertClean();
  });

  test("request update allows an empty note and shows the banner without a note line", async ({page}) => {
    const guard = trackConsole(page);
    const state = await stub(page);
    await page.goto(HARNESS);
    await expect(page.getByTestId("br-page")).toContainText("Environment build");
    await page.getByRole("button", {name: "Request update", exact: true}).click();
    await page.locator('[data-panel="request-update"]')
      .getByRole("button", {name: "Send request", exact: true}).click();
    await expect.poll(() => state.requests.length).toBe(1);
    expect(state.requests[0].payload).toEqual({note: ""});
    const banner = page.locator(".req-banner");
    await expect(banner).toHaveAttribute("role", "status");
    await expect(banner.locator(".req-banner-text")).toHaveText("Update requested from Ada.");
    await expect(banner.locator(".req-note")).toHaveCount(0);
    await expect(page.locator('[data-panel="request-update"]')).toHaveCount(0);
    await expect(page.locator("textarea")).toHaveCount(1);
    guard.assertClean();
  });

  test("request update works for an unpublished agent with the v3 textarea counts", async ({page}) => {
    const guard = trackConsole(page);
    const state = await stub(page);
    await page.goto(HARNESS);
    await page.locator('[data-testid="br-agent"][data-agent="agent-2"]').click();
    await expect(page.getByTestId("briefing-unpublished"))
      .toContainText("Bram has not published a briefing yet.");
    await expect(page.locator("textarea")).toHaveCount(0);
    const requestButton = page.getByRole("button", {name: "Request update", exact: true});
    await expect(requestButton).toBeVisible();
    await requestButton.click();
    const panel = page.locator('[data-panel="request-update"]');
    await expect(panel.getByRole("heading", {name: "Request an update from Bram", exact: true})).toBeVisible();
    const note = panel.getByLabel("Update request note");
    await expect(note).toHaveAttribute("placeholder", "What should Bram update? (optional)");
    await expect(page.locator("textarea")).toHaveCount(1);
    await note.fill("Please publish the review notes.");
    await panel.getByRole("button", {name: "Send request", exact: true}).click();
    await expect.poll(() => state.requests.length).toBe(1);
    expect(state.requests[0]).toMatchObject({agentId: "agent-2",
      payload: {note: "Please publish the review notes."}});
    const banner = page.locator(".req-banner");
    await expect(banner.locator(".req-banner-text")).toHaveText("Update requested from Bram.");
    await expect(banner.locator(".req-note")).toHaveText("Note: Please publish the review notes.");
    await expect(panel).toHaveCount(0);
    await expect(page.locator("textarea")).toHaveCount(0);
    await expect(page.getByRole("button", {name: "Post response", exact: true})).toHaveCount(0);
    guard.assertClean();
  });

  test("a server-provided update request shows the banner without sending", async ({page}) => {
    const guard = trackConsole(page);
    await stub(page, {initialRequests: {"agent-3": {
      id: "req-server-1", note: "Add a diagram to the empty page.",
      author: {kind: "operator", role: "admin"}, created_at: "2026-12-19T00:10:00Z"}}});
    await page.goto(HARNESS);
    await page.locator('[data-testid="br-agent"][data-agent="agent-3"]').click();
    await expect(page.getByTestId("br-page")).toContainText("Empty page");
    const banner = page.locator(".req-banner");
    await expect(banner).toHaveAttribute("role", "status");
    await expect(banner.locator(".req-banner-text")).toHaveText("Update requested from Cleo.");
    await expect(banner.locator(".req-note")).toHaveText("Note: Add a diagram to the empty page.");
    await expect(page.getByRole("button", {name: "Request update", exact: true})).toBeVisible();
    guard.assertClean();
  });

  test("a failed update request reports an error without showing a banner", async ({page}) => {
    const guard = trackConsole(page);
    const state = await stub(page, {failRequests: true});
    await page.goto(HARNESS);
    await expect(page.getByTestId("br-page")).toContainText("Environment build");
    await page.getByRole("button", {name: "Request update", exact: true}).click();
    const panel = page.locator('[data-panel="request-update"]');
    await panel.getByLabel("Update request note").fill("This send will fail.");
    await panel.getByRole("button", {name: "Send request", exact: true}).click();
    await expect.poll(() => state.requests.length).toBe(1);
    await expect(page.getByRole("alert")
      .filter({hasText: "Could not send the update request. Try again."})).toBeVisible();
    await expect(page.locator(".req-banner")).toHaveCount(0);
    await expect(page.locator('[data-panel="request-update"]')).toHaveCount(0);
    await expect(page.getByRole("button", {name: "Request update", exact: true}))
      .toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("textarea")).toHaveCount(1);
    guard.assertClean([HTTP_FAILURE]);
  });

  test("briefing content is never editable while admin and human get write controls and observer gets none", async ({page}) => {
    const guard = trackConsole(page);
    await stub(page);
    await page.goto(HARNESS);
    const room = page.getByTestId("briefing-room");
    const forbiddenNames = /\b(edit|save|delete|publish|compose)\b|\bnew briefing\b/i;
    const expectNoEditSurface = async () => {
      await expect(page.locator("[contenteditable]")).toHaveCount(0);
      await expect(page.locator("input")).toHaveCount(0);
      await expect(page.locator("body")).not.toContainText("Read-only");
      await expect(page.getByRole("button", {name: forbiddenNames})).toHaveCount(0);
      await expect(page.getByRole("link", {name: forbiddenNames})).toHaveCount(0);
    };

    await expect(page.getByTestId("br-page")).toContainText("Environment build");
    await expect(room).toHaveAttribute("data-role", "human");
    await expect(page.locator("textarea")).toHaveCount(1);
    await expect(page.getByRole("button", {name: "Request update", exact: true})).toBeVisible();
    await expect(page.getByRole("button", {name: "Post response", exact: true})).toBeVisible();
    await expectNoEditSurface();

    await page.getByTestId("harness-observer-role").click();
    await expect(room).toHaveAttribute("data-role", "observer");
    await expect(page.getByRole("button", {name: "Request update", exact: true})).toHaveCount(0);
    await expect(page.getByRole("button", {name: "Post response", exact: true})).toHaveCount(0);
    await expect(page.getByText("Add a response", {exact: true})).toHaveCount(0);
    await expect(page.getByLabel("Response message")).toHaveCount(0);
    await expect(page.locator('[data-panel="request-update"]')).toHaveCount(0);
    await expect(page.locator("textarea")).toHaveCount(0);
    await expect(page.locator(".responses")).toContainText("Responses (1)");
    await expectNoEditSurface();

    await page.getByTestId("harness-admin-role").click();
    await expect(room).toHaveAttribute("data-role", "admin");
    await expect(page.getByRole("button", {name: "Request update", exact: true})).toBeVisible();
    await expect(page.getByRole("button", {name: "Post response", exact: true})).toBeVisible();
    await expect(page.locator("textarea")).toHaveCount(1);
    await page.getByRole("button", {name: "Request update", exact: true}).click();
    await expect(page.locator("textarea")).toHaveCount(2);
    await expectNoEditSurface();
    await page.locator('[data-panel="request-update"]')
      .getByRole("button", {name: "Cancel", exact: true}).click();
    await expect(page.locator("textarea")).toHaveCount(1);

    await page.getByTestId("harness-human-role").click();
    await expect(room).toHaveAttribute("data-role", "human");
    await expect(page.locator("textarea")).toHaveCount(1);
    await expect(page.getByRole("button", {name: "Request update", exact: true})).toBeVisible();

    await page.goto(`${HARNESS}?role=agent`);
    await expect(page.getByTestId("br-page")).toContainText("Environment build");
    await expect(room).toHaveAttribute("data-role", "agent");
    await expect(page.locator("textarea")).toHaveCount(0);
    await expect(page.getByRole("button", {name: "Request update", exact: true})).toHaveCount(0);
    await expectNoEditSurface();
    guard.assertClean();
  });

  test("layout is overflow-free at 1280 and 390 with a mobile history chip strip", async ({page}) => {
    const guard = trackConsole(page);
    await stub(page);
    await page.setViewportSize({width: 1280, height: 900});
    await page.goto(HARNESS);
    const pane = page.getByTestId("br-page");
    await expect(pane).toContainText("Environment build");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await page.evaluate(() => {
      const node = document.querySelector(".briefing-room");
      return node ? node.scrollWidth <= node.clientWidth : false;
    })).toBe(true);
    const list = await page.locator(".br-agents").boundingBox();
    const detail = await page.locator(".br-page").boundingBox();
    const rail = await page.locator(".br-rail").boundingBox();
    expect(list && detail && rail).toBeTruthy();
    expect(detail!.x).toBeGreaterThanOrEqual(list!.x + list!.width);
    expect(rail!.x).toBeGreaterThanOrEqual(detail!.x + detail!.width);
    const desktopHistory = await page.locator(".hist-list").evaluate(node => {
      const style = getComputedStyle(node);
      return {direction: style.flexDirection, overflowX: style.overflowX};
    });
    expect(desktopHistory.direction).toBe("column");

    await page.setViewportSize({width: 390, height: 844});
    await expect(pane).toContainText("Environment build");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await page.evaluate(() => {
      const node = document.querySelector(".briefing-room");
      return node ? node.scrollWidth <= node.clientWidth : false;
    })).toBe(true);
    const stackedList = await page.locator(".br-agents").boundingBox();
    const stackedDetail = await page.locator(".br-page").boundingBox();
    expect(stackedList && stackedDetail).toBeTruthy();
    expect(stackedDetail!.y).toBeGreaterThanOrEqual(stackedList!.y + stackedList!.height);
    const mobileHistory = await page.locator(".hist-list").evaluate(node => {
      const style = getComputedStyle(node);
      return {direction: style.flexDirection, overflowX: style.overflowX};
    });
    expect(mobileHistory.direction).toBe("row");
    expect(mobileHistory.overflowX).toBe("auto");
    const chips = page.locator(".hist-item");
    await expect(chips).toHaveCount(3);
    const firstChip = await chips.nth(0).boundingBox();
    const secondChip = await chips.nth(1).boundingBox();
    expect(firstChip && secondChip).toBeTruthy();
    expect(Math.abs(secondChip!.y - firstChip!.y)).toBeLessThanOrEqual(2);
    expect(secondChip!.x).toBeGreaterThan(firstChip!.x);
    guard.assertClean();
  });

  test("truncated rooms report the shown counts", async ({page}) => {
    const guard = trackConsole(page);
    await stub(page, {room: {...ROOM, truncated: true,
      pages: [{page_id: "briefing_page_agent-1", agent_id: "agent-1", agent: ADA,
        title: "Environment build", summary: "Terrain ready for review.", block_count: 9,
        revision: 3, updated_at: NOW - 600, author: {kind: "agent", agent_id: "agent-1"}}]}});
    await page.goto(HARNESS);
    await expect(page.locator(".br-truncated"))
      .toContainText("Showing the first 3 agents and 1 pages.");
    guard.assertClean();
  });

  test("refresh re-reads the room and the selected page", async ({page}) => {
    const guard = trackConsole(page);
    const state = await stub(page);
    await page.goto(HARNESS);
    await expect(page.getByTestId("br-page")).toContainText("Terrain ready for review.");
    expect(state.roomCalls).toBe(1);
    expect(state.detailCalls["agent-1"]).toBe(1);
    await page.getByTestId("harness-refresh").click();
    await expect.poll(() => state.roomCalls).toBe(2);
    await expect.poll(() => state.detailCalls["agent-1"]).toBe(2);
    expect(state.methods.every(method => method === "GET")).toBe(true);
    guard.assertClean();
  });
});
