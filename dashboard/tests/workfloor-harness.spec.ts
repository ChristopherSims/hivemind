import {expect, test, type Locator, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import type {StudioAgent, StudioSnapshot} from "../src/agent-studio";
import type {WorkfloorAttachment, WorkfloorChatItem} from "../src/workfloor-chat";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5217;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/workfloor.html`;
const STUDIO_ROUTE = "**/v1/projects/*/agent-studio*";
const HISTORY_ROUTE = "**/v1/projects/*/workfloor-state-history*";
const CHAT_ROUTE = "**/v1/projects/*/workfloor-messages*";
const MENTION_ROUTE = "**/v1/projects/*/mention-options*";
const AGENTS_ROUTE = "**/v1/agents?*";
const DECISION_STATUS_ROUTE = "**/v1/decision-engine/status";
const DECISION_SETTINGS_ROUTE = "**/v1/projects/*/decision-settings";
const DECISIONS_ROUTE = "**/v1/projects/*/decisions";
const DECISION_METRICS_ROUTE = "**/v1/projects/*/decisions:metrics";
const DECISION_EVENTS_ROUTE = "**/v1/projects/*/decisions:events*";
const STATE_ORDER = ["working", "attention", "idle", "offline", "unknown"];

let harness: ChildProcess | null = null;

function studioAgent(over: Partial<StudioAgent> & {id: string; display_name: string}): StudioAgent {
  return {
    base_color_token: "blue", effective_role: "worker", description: null,
    status: "idle", presence: "online", run_id: null, run_status: null,
    current_task: null, tasks: [], summary: null, summary_origin: null,
    tools: [], current_tool: null, recent_edits: [], recent_activity: null,
    screenshots: [], ...over,
  };
}

/** 12 agents in 4 zoned rooms: working 4, attention 2, idle 2, offline 2, unknown 2. */
function studioAgents(): StudioAgent[] {
  return [
    // Coordination: the nexus plus one idle worker (2).
    studioAgent({id: "agent-nexus", display_name: "Nexus", effective_role: "nexus",
      zone: "Coordination", base_color_token: "violet", status: "active", presence: "online",
      run_id: "run-x", run_status: "running",
      current_task: {id: "task-nexus", title: "Coordinate fleet", status: "running",
        progress: null, summary: null}}),
    // Build: 3 working.
    studioAgent({id: "agent-w1", display_name: "Ada", zone: "Build", base_color_token: "blue",
      status: "active", presence: "online", run_id: "run-x", run_status: "running",
      current_task: {id: "task-w1", title: "Token rotation", status: "running",
        progress: 40, summary: null},
      current_tool: {name: "pytest", state: "active"}}),
    studioAgent({id: "agent-w2", display_name: "Bram", zone: "Build", base_color_token: "teal",
      status: "active", presence: "online", run_id: "run-x", run_status: "running",
      current_task: {id: "task-w2", title: "Patch router", status: "running",
        progress: null, summary: null},
      current_tool: {name: "read_file", state: "active"}}),
    studioAgent({id: "agent-w3", display_name: "Cleo", zone: "Build", base_color_token: "green",
      status: "active", presence: "online", run_id: "run-x", run_status: "running",
      summary: "Watching CI"}),
    // Review: 2 attention -- a failed status and a live run with a stale heartbeat.
    studioAgent({id: "agent-a1", display_name: "Dax", zone: "Review", base_color_token: "coral",
      status: "failed", presence: "offline", run_id: "run-fail", run_status: "failed"}),
    studioAgent({id: "agent-a2", display_name: "Elin", zone: "Review", base_color_token: "magenta",
      status: "active", presence: "stale", run_id: "run-x", run_status: "running",
      current_task: {id: "task-a2", title: "Migrate schema", status: "running",
        progress: null, summary: null}}),
    // Coordination + Review: 2 idle (no run, online heartbeat).
    studioAgent({id: "agent-i1", display_name: "Fay", zone: "Coordination", base_color_token: "blue",
      status: "idle", presence: "online"}),
    studioAgent({id: "agent-i2", display_name: "Gus", zone: "Review", base_color_token: "teal",
      status: "idle", presence: "online"}),
    // Research: 2 offline.
    studioAgent({id: "agent-o1", display_name: "Hana", zone: "Research", base_color_token: "violet",
      status: "idle", presence: "offline"}),
    studioAgent({id: "agent-o2", display_name: "Ivo", zone: "Research", base_color_token: "green",
      status: "idle", presence: "offline"}),
    // Research: 2 with unmeasured presence.
    studioAgent({id: "agent-u1", display_name: "Jae", zone: "Research", base_color_token: "coral",
      status: "idle", presence: "unknown"}),
    studioAgent({id: "agent-u2", display_name: "Kai", zone: "Research", base_color_token: "magenta",
      status: "idle", presence: "unknown"}),
  ];
}

/** Stable FNV-1a mirror of workfloor-anims/index.ts so tests can choose ids per animation. */
function animIndex(kind: "added" | "deleted", id: string): number {
  const text = `${kind}:${id}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % 6;
}

/** Six ids whose added/deleted hash lands on each animation slot 0..5. */
function idsCovering(kind: "added" | "deleted", prefix: string): string[] {
  const found: string[] = Array<string>(6).fill("");
  for (let i = 0; i < 600 && found.some(value => !value); i += 1) {
    const id = `${prefix}-${i}`;
    const index = animIndex(kind, id);
    if (!found[index]) found[index] = id;
  }
  if (found.some(value => !value)) throw new Error(`could not find ids covering ${kind} animations`);
  return found;
}

function snapshotOf(agents: StudioAgent[]): StudioSnapshot {
  const base = snapshot();
  return {
    ...base,
    agents,
    counts: {
      ...base.counts,
      agents: agents.length,
      online_agents: agents.filter(agent => agent.presence === "online").length,
      active_runs: 0,
    },
  };
}

/** Same roster with every zone stripped, to exercise the Coordination/Studio fallback. */
function zonelessSnapshot(): StudioSnapshot {
  const base = snapshot();
  return {...base, agents: base.agents.map(agent => ({...agent, zone: null}))};
}

function snapshot(): StudioSnapshot {
  const agents = studioAgents();
  return {
    project_id: "proj-1",
    generated_at: Math.floor(Date.now() / 1000),
    scope: "project",
    authority: "server",
    presence_basis: "heartbeat_last_seen_at",
    presence_thresholds_seconds: {online_within: 60, stale_within: 300},
    limits: {agents: 200, assignments: 200, activity: 50, edits: 50},
    truncated: {agents: false, assignments: false, activity: false, edits: false},
    counts: {
      agents: agents.length,
      online_agents: agents.filter(agent => agent.presence === "online").length,
      active_runs: agents.filter(agent => agent.run_id !== null && agent.run_status === "running").length,
      assignments: 0,
      tasks_by_status: {},
    },
    agents,
    assignments: [],
    recent_activity: [],
    recent_edits: [],
    recent_screenshots: [],
    preview: {mode: "operator_configured", authority: "client",
      note: "Preview URLs are configured in this browser and never sent to the server."},
    honesty: {},
    snapshot_cursor: "cursor-1",
  };
}

function historyRows() {
  const now = Math.floor(Date.now() / 1000);
  return [
    {agent_id: "agent-w1", state: "working", reason: "run_running", run_id: "run-x",
      run_status: "running", presence: "online", task_id: "task-w1", progress: 40,
      observed_at: now - 120},
    {agent_id: "agent-i1", state: "idle", reason: "heartbeat_online", run_id: null,
      run_status: null, presence: "online", task_id: null, progress: null,
      observed_at: now - 3600},
  ];
}

async function stub(page: Page, body: unknown = snapshot()) {
  await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({data: body}),
  }));
  await page.route(HISTORY_ROUTE, (route: Route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({data: {
      project_id: "proj-1",
      generated_at: Math.floor(Date.now() / 1000),
      states: historyRows(),
    }}),
  }));
  // Roster activity route mirrors the optional safe runtime binding summary on each agent.
  await page.route(AGENTS_ROUTE, (route: Route) => {
    const agents = (body as {agents?: StudioAgent[]} | null)?.agents;
    const entries = Array.isArray(agents) ? agents.map(agent => {
      const binding = agent.runtime_binding ?? null;
      return {
        id: agent.id,
        demo: (agent as {demo?: boolean}).demo === true,
        context: {
          run_id: agent.run_id ?? null,
          runtime_binding: binding,
          runs: binding ? [{
            run_id: agent.run_id ?? `run-${agent.id}`,
            status: agent.run_status ?? "running",
            runtime_binding: binding,
          }] : [],
        },
      };
    }) : [];
    return route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({data: entries}),
    });
  });
  // Mention-options endpoint used by the dock composer's @ autocomplete.
  await page.route(MENTION_ROUTE, (route: Route) => {
    const url = new URL(route.request().url());
    const query = (url.searchParams.get("query") ?? "").trim().toLowerCase();
    const options = mentionOptionsFor(body);
    const filtered = query.length === 0
      ? options
      : options.filter(option => option.display_name.toLowerCase().includes(query)
          || option.id.toLowerCase().includes(query));
    return route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({data: filtered}),
    });
  });
  // Default message feed: empty history, POST echoes the created operator item. Messaging
  // tests register their own handler for CHAT_ROUTE after stub(), which wins.
  await page.route(CHAT_ROUTE, async (route: Route) => {
    if (route.request().method() === "POST") {
      const body = JSON.parse(route.request().postData() ?? "{}") as {
        to?: string | null; text?: string; mentions?: string[];
        attachments?: WorkfloorAttachment[];
      };
      const created: Record<string, unknown> = {
        id: "wfmsg-post", seq: 1, kind: "operator", from: "operator",
        to: body.to ?? null, text: body.text ?? "",
        created_at: new Date().toISOString(),
      };
      if (body.mentions && body.mentions.length > 0) created.mentions = body.mentions;
      if (body.attachments && body.attachments.length > 0) created.attachments = body.attachments;
      return route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({data: created}),
      });
    }
    return route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({data: {items: [], cursor: null}}),
    });
  });
  // Decision inspector and fairy defaults: quiet and offline so no admin test reaches the
  // unstubbed Vite server. Individual tests register their own overrides after stub().
  await page.route(DECISION_STATUS_ROUTE, (route: Route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({data: {enabled: false,
      profiles: {"laya-local": {model: "Laya", revision: "one", strategies: ["agent_routing"]}},
      strategies: {agent_routing: {sources: ["task"], max_mode: "advisory", min_confidence: 0.85, min_margin: 0.05}}}}),
  }));
  await page.route(DECISION_SETTINGS_ROUTE, (route: Route) => {
    if (route.request().method() === "PUT") {
      const body = JSON.parse(route.request().postData() ?? "{}") as Record<string, unknown>;
      return route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({data: {revision: Number(body.expected_revision ?? 0) + 1,
          mode: body.mode ?? "off", profile: body.profile ?? "laya-local",
          background: body.background ?? false, strategies: body.strategies ?? {},
          effective: {mode: body.mode ?? "off", strategies: {}}}}),
      });
    }
    return route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({data: {revision: 0, mode: "off", profile: "laya-local", strategies: {},
        effective: {mode: "off", strategies: {}}}}),
    });
  });
  await page.route(DECISIONS_ROUTE, (route: Route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({data: []}),
  }));
  await page.route(DECISION_METRICS_ROUTE, (route: Route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({data: {count: 0, p95_ms: null, observed_assignments: 0, matching_assignments: 0}}),
  }));
  await page.route(DECISION_EVENTS_ROUTE, (route: Route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({data: {cursor: 0, events: []}}),
  }));
}

type MentionOptionStub = {
  id: string;
  display_name: string;
  base_color_token?: string;
  description?: string;
  effective_role?: string;
};

/** Agent-shaped mention options derived from the same roster the studio stub serves. */
function mentionOptionsFor(body: unknown): MentionOptionStub[] {
  const agents = (body as {agents?: Array<{
    id?: unknown; display_name?: unknown; base_color_token?: string;
    effective_role?: string; description?: string | null;
  }>} | null)?.agents;
  if (!Array.isArray(agents)) return [];
  const options: MentionOptionStub[] = [];
  for (const agent of agents) {
    if (typeof agent?.id !== "string" || typeof agent?.display_name !== "string") continue;
    options.push({
      id: agent.id,
      display_name: agent.display_name,
      base_color_token: agent.base_color_token,
      description: agent.description ?? undefined,
      effective_role: agent.effective_role,
    });
  }
  return options;
}

type ChatPost = {
  to: string | null;
  text: string;
  mentions?: string[];
  attachments?: WorkfloorAttachment[];
};

type ChatStub = {
  initial: WorkfloorChatItem[];
  /** Queued poll batches: one batch is served per incremental (after=...) request. */
  polls: WorkfloorChatItem[][];
  posts: ChatPost[];
  postStatus: number;
};

function chatStub(initial: WorkfloorChatItem[] = []): ChatStub {
  return {initial, polls: [], posts: [], postStatus: 200};
}

/** A real 1x1 PNG so ChatImage loads instead of flipping to its failed placeholder. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64");

type UploadStubState = {
  failImage: boolean;
  failFile: boolean;
  failMedia: boolean;
  imageCount: number;
  fileCount: number;
  clipCount: number;
};

function uploadStub(): UploadStubState {
  return {failImage: false, failFile: false, failMedia: false, imageCount: 0, fileCount: 0, clipCount: 0};
}

/** Stub the three chat upload routes plus readable image/media bytes. */
async function stubUploads(page: Page, state: UploadStubState) {
  await page.route("**/v1/chat-images", async (route: Route) => {
    if (route.request().method() !== "POST") return route.fallback();
    if (state.failImage) {
      return route.fulfill({
        status: 500, contentType: "application/json",
        body: JSON.stringify({error: {message: "image upload failed"}}),
      });
    }
    state.imageCount += 1;
    const body = JSON.parse(route.request().postData() ?? "{}") as Record<string, unknown>;
    return route.fulfill({
      status: 201, contentType: "application/json",
      body: JSON.stringify({data: {
        id: `chat_image_test${String(state.imageCount).padStart(4, "0")}`,
        project_id: "proj-1", media_type: body.media_type ?? "image/png",
        width: 16, height: 16, size_bytes: PNG.length,
        alt_text: body.alt_text,
      }}),
    });
  });
  await page.route("**/v1/chat-images/chat_image_*", (route: Route) => route.fulfill({
    status: 200, contentType: "image/png", body: PNG,
  }));
  await page.route("**/v1/chat-files", async (route: Route) => {
    if (route.request().method() !== "POST") return route.fallback();
    if (state.failFile) {
      return route.fulfill({
        status: 500, contentType: "application/json",
        body: JSON.stringify({error: {message: "file upload failed"}}),
      });
    }
    state.fileCount += 1;
    const body = JSON.parse(route.request().postData() ?? "{}") as Record<string, unknown>;
    return route.fulfill({
      status: 201, contentType: "application/json",
      body: JSON.stringify({data: {
        id: `chat_file_test${String(state.fileCount).padStart(4, "0")}`,
        project_id: "proj-1", media_type: body.media_type ?? "text/plain",
        filename: body.filename ?? "file.txt", size_bytes: 16, alt_text: body.alt_text,
      }}),
    });
  });
  await page.route("**/v1/chat-media?*", async (route: Route) => {
    if (route.request().method() !== "POST") return route.fallback();
    if (state.failMedia) {
      return route.fulfill({
        status: 500, contentType: "application/json",
        body: JSON.stringify({error: {message: "media upload failed"}}),
      });
    }
    state.clipCount += 1;
    const query = new URL(route.request().url()).searchParams;
    return route.fulfill({
      status: 201, contentType: "application/json",
      body: JSON.stringify({data: {
        id: `chat_media_test${String(state.clipCount).padStart(4, "0")}`,
        project_id: "proj-1", media_type: query.get("media_type") ?? "audio/wav",
        filename: query.get("filename") ?? "clip.wav", size_bytes: 16,
        alt_text: query.get("alt_text"),
      }}),
    });
  });
  await page.route("**/v1/chat-media/chat_media_*", (route: Route) => {
    if (route.request().method() === "HEAD") {
      return route.fulfill({status: 200, headers: {"content-type": "audio/wav"}, body: ""});
    }
    return route.fulfill({status: 200, contentType: "audio/wav", body: Buffer.alloc(0)});
  });
}

function chatItem(seq: number, over: Partial<WorkfloorChatItem> = {}): WorkfloorChatItem {
  return {
    id: `wfmsg-${seq}`,
    seq,
    kind: "agent_message",
    from: "agent-w1",
    to: "agent-w2",
    text: `Message ${seq}`,
    created_at: new Date().toISOString(),
    ...over,
  };
}

/** Controllable workfloor-messages stub; register AFTER stub(page) so it takes precedence. */
async function stubChat(page: Page, state: ChatStub) {
  await page.route(CHAT_ROUTE, async (route: Route) => {
    const request = route.request();
    if (request.method() === "POST") {
      if (state.postStatus >= 400) {
        return route.fulfill({
          status: state.postStatus, contentType: "application/json",
          body: JSON.stringify({error: {message: "send failed"}}),
        });
      }
      const body = JSON.parse(request.postData() ?? "{}") as {
        to?: string | null; text?: string; mentions?: string[];
        attachments?: WorkfloorAttachment[];
      };
      const posted: ChatPost = {
        to: body.to ?? null, text: body.text ?? "",
      };
      if (body.mentions && body.mentions.length > 0) posted.mentions = body.mentions;
      if (body.attachments && body.attachments.length > 0) posted.attachments = body.attachments;
      state.posts.push(posted);
      const created: WorkfloorChatItem = {
        id: `wfmsg-post-${state.posts.length}`, seq: 900 + state.posts.length,
        kind: "operator", from: "operator", to: posted.to, text: posted.text,
        created_at: new Date().toISOString(),
        ...(posted.mentions ? {mentions: posted.mentions} : {}),
        ...(posted.attachments ? {attachments: posted.attachments} : {}),
      };
      return route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({data: created}),
      });
    }
    const after = new URL(request.url()).searchParams.get("after");
    let items: WorkfloorChatItem[] = [];
    let cursor: number | null = null;
    if (after === null) {
      items = state.initial;
      cursor = items.length > 0 ? Math.max(...items.map(item => item.seq)) : null;
    } else {
      items = state.polls.shift() ?? [];
      cursor = items.length > 0
        ? Math.max(...items.map(item => item.seq))
        : (Number(after) > 0 ? Number(after) : null);
    }
    return route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({data: {items, cursor}}),
    });
  });
}

async function openHarness(page: Page, {width = 1280, height = 900} = {}) {
  await page.setViewportSize({width, height});
  await stub(page);
  await page.goto(HARNESS);
  await expect(page.locator(".workfloor")).toBeVisible();
  await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");
  await expect(page.locator(".station")).toHaveCount(12);
}

async function routeStudio(page: Page, state: {current: StudioSnapshot}) {
  await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({data: state.current}),
  }));
}

test.describe("workfloor (isolated harness)", () => {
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

  for (const width of [1280, 390]) test("decision fairy and inspector " + width, async ({page}, info) => {
    const errors:string[]=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("console",m=>{if(m.type()==="error") errors.push(m.text());});
    await page.setViewportSize({width,height:width===390?844:900});
    await stub(page);
    const flight={decision_id:"flight",strategy:"agent_routing",mode:"advisory",status:"recommended",
      agent_id:studioAgents()[0].id};
    await page.route("**/v1/projects/*/decisions:events*",route=>{
      const after=new URL(route.request().url()).searchParams.get("after");
      return route.fulfill({json:{data:{cursor:after?1:0,events:after==="0"?[flight]:[]}}});
    });
    await page.route("**/v1/decision-engine/status",route=>route.fulfill({json:{data:{enabled:true,
      profiles:{"laya-local":{model:"Laya",revision:"one",strategies:["agent_routing"]},
        tamev:{model:"TAMEV",revision:"two",strategies:["agent_routing"]}},
      strategies:{agent_routing:{sources:["task"],max_mode:"automatic"}}}}}));
    await page.route("**/v1/projects/*/decision-settings",route=>route.fulfill({json:{data:{
      profile:"laya-local",mode:"shadow",revision:1,strategies:{agent_routing:""}}}}));
    await page.route("**/v1/projects/*/decisions",route=>route.fulfill({json:{data:[]}}));
    await page.route("**/v1/projects/*/decisions:metrics",route=>route.fulfill({json:{data:{count:0}}}));
    await page.goto(HARNESS+"?role=admin");
    await expect(page.locator(".dc-flight")).toBeVisible();
    await page.waitForTimeout(250);
    await page.screenshot({path:info.outputPath("fairy-"+width+".png")});
    await expect(page.locator(".dc-flight")).toHaveCount(0);
    await page.getByRole("button",{name:"Decisions",exact:true}).click();
    await page.getByLabel("Decision model").selectOption("tamev");
    await expect(page.getByLabel("Decision model")).toHaveValue("tamev");
    await page.screenshot({path:info.outputPath("panel-"+width+".png")});
    await page.getByRole("button",{name:"Close",exact:true}).click();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  });

  test("decision fairy respects reduced motion and private previews require explicit send", async ({page})=>{
    const state=chatStub();
    await page.setViewportSize({width:1280,height:900});
    await page.emulateMedia({reducedMotion:"reduce"});
    await stub(page);
    await stubChat(page,state);
    const target=studioAgents()[0];
    await page.route("**/v1/projects/*/decisions:events*",route=>route.fulfill({json:{data:{cursor:0,events:[]}}}));
    await page.route("**/v1/projects/*/decisions:recipient",route=>route.fulfill({
      json:{data:{agent_id:target.id,status:"recommended"}}}));
    await page.goto(HARNESS+"?role=admin");
    const input=page.getByTestId("wf-dock-composer").getByLabel("Workfloor message");
    await input.fill("Review this task");
    const expand=page.getByRole("button",{name:"Expand",exact:true});
    if(await expand.isVisible()) await expand.click();
    await page.getByRole("button",{name:"Suggest recipient"}).click();
    await expect(page.locator(".dc-reader")).toContainText("recommended");
    await expect(page.locator(".dc-flight")).toHaveCount(0);
    await expect(page.locator(".dc-static")).toBeVisible();
    expect(state.posts).toHaveLength(0);
    await page.getByRole("button",{name:"Use "+target.display_name}).click();
    await input.fill("Review this task today");
    await expect(page.getByLabel("Recipient",{exact:true})).toHaveValue(target.id);
    expect(state.posts).toHaveLength(0);
    await input.press("Enter");
    await expect.poll(()=>state.posts.length).toBe(1);
    expect(state.posts[0].to).toBe(target.id);
  });

  /* -------------------------------------------------------------------------------------
   * Decisions inspector and Workfloor fairy coverage. stub() provides quiet decision
   * defaults; these tests override per scenario and register handlers after stub().
   * ----------------------------------------------------------------------------------- */

  type DecisionEventStub = {decision_id: string; strategy: string; mode: string; status: string;
    agent_id?: string; origin_agent_id?: string; demo?: boolean};

  function decisionEvent(over: Partial<DecisionEventStub> & {decision_id: string}): DecisionEventStub {
    return {strategy: "agent_routing", mode: "advisory", status: "recommended", ...over};
  }

  /** Enabled decision status with two models and automatic-capable agent routing. */
  function enabledDecisionStatus(over: Record<string, unknown> = {}) {
    return {
      enabled: true,
      profiles: {
        "laya-local": {model: "Laya", revision: "one", strategies: ["agent_routing", "chat"]},
        tamev: {model: "TAMEV", revision: "two", strategies: ["agent_routing", "chat"]},
      },
      strategies: {
        agent_routing: {sources: ["task"], max_mode: "automatic", min_confidence: 0.85, min_margin: 0.05},
        chat: {sources: ["message", "workfloor_message"], max_mode: "advisory", min_confidence: 0.75,
          min_margin: 0.05},
      },
      ...over,
    };
  }

  function flightSamples(page: Page, ms: number) {
    return page.evaluate(async limit => {
      const samples: Array<{x: number; y: number; t: number}> = [];
      const start = performance.now();
      while (performance.now() - start < limit) {
        const el = document.querySelector(".dc-flight");
        if (el) {
          const rect = el.getBoundingClientRect();
          samples.push({x: rect.left + rect.width / 2, y: rect.top + rect.height / 2,
            t: performance.now() - start});
        }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      return samples;
    }, ms);
  }

  function beaconCenter(page: Page) {
    return page.evaluate(() => {
      const rect = document.querySelector(".dc-beacon")!.getBoundingClientRect();
      return {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
    });
  }

  test("decision settings 412 conflict refreshes revision and allows a retry", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page);
    let revision = 1;
    const puts: Array<Record<string, unknown>> = [];
    await page.route(DECISION_STATUS_ROUTE, route => route.fulfill({json: {data: enabledDecisionStatus()}}));
    await page.route(DECISION_SETTINGS_ROUTE, route => {
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        puts.push(body);
        if (puts.length === 1) {
          revision = 2;
          return route.fulfill({status: 412, json: {error: {message: "revision conflict", code: "revision_conflict"}}});
        }
        return route.fulfill({json: {data: {revision: 3, mode: body.mode, profile: body.profile,
          strategies: body.strategies, effective: {mode: "shadow", strategies: {}}}}});
      }
      return route.fulfill({json: {data: {revision, mode: revision === 1 ? "shadow" : "advisory",
        profile: "laya-local", strategies: {agent_routing: ""},
        effective: {mode: revision === 1 ? "shadow" : "advisory", strategies: {}}}}});
    });
    await page.goto(HARNESS + "?role=admin");
    await expect(page.locator(".station")).toHaveCount(12);
    await page.getByRole("button", {name: "Decisions", exact: true}).click();
    const dialog = page.locator("dialog.dc-panel");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Settings revision 1");
    await dialog.getByRole("button", {name: "Save settings"}).click();
    await expect(dialog.locator("[role=status]")).toContainText("Settings changed elsewhere; review and save again.");
    await expect(dialog).toContainText("Settings revision 2");
    await dialog.getByRole("button", {name: "Save settings"}).click();
    await expect.poll(() => puts.length).toBe(2);
    expect(puts[0].expected_revision).toBe(1);
    expect(puts[1].expected_revision).toBe(2);
  });

  test("unavailable saved strategy row can be unchecked and is excluded on save", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page);
    let saved: Record<string, unknown> | null = null;
    await page.route(DECISION_STATUS_ROUTE, route => route.fulfill({json: {data: enabledDecisionStatus({
      strategies: {
        agent_routing: {sources: ["task"], max_mode: "advisory", min_confidence: 0.85, min_margin: 0.05},
        chat: {sources: ["message", "workfloor_message"], max_mode: "advisory", min_confidence: 0.75,
          min_margin: 0.05},
      },
    })}}));
    await page.route(DECISION_SETTINGS_ROUTE, route => {
      if (route.request().method() === "PUT") {
        saved = route.request().postDataJSON() as Record<string, unknown>;
        const body = saved as unknown as {mode: string; profile: string; strategies: Record<string, string>};
        return route.fulfill({json: {data: {revision: 1, mode: body.mode, profile: body.profile,
          strategies: body.strategies, effective: {mode: "shadow", strategies: {}}}}});
      }
      return route.fulfill({json: {data: {revision: 0, mode: "shadow", profile: "laya-local",
        strategies: {agent_routing: "", complexity: ""}, effective: {mode: "shadow", strategies: {}}}}});
    });
    await page.goto(HARNESS + "?role=admin");
    await expect(page.locator(".station")).toHaveCount(12);
    await page.getByRole("button", {name: "Decisions", exact: true}).click();
    const dialog = page.locator("dialog.dc-panel");
    const row = dialog.locator(".dc-unavailable");
    await expect(row).toContainText("complexity · unavailable (policy disabled)");
    const checkbox = row.getByRole("checkbox", {name: /complexity/});
    await expect(checkbox).toBeChecked();
    // Unchecking removes the unavailable key, so the row unmounts; click rather than uncheck,
    // which would wait for the detached input to settle.
    await checkbox.click();
    await expect(row).toHaveCount(0);
    await dialog.getByRole("button", {name: "Save settings"}).click();
    await expect.poll(() => saved).not.toBeNull();
    expect((saved as unknown as {strategies: Record<string, string>}).strategies).toEqual({agent_routing: ""});
  });

  test("saved per-strategy override missing from policy shows an unavailable option", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page);
    await page.route(DECISION_STATUS_ROUTE, route => route.fulfill({json: {data: enabledDecisionStatus()}}));
    await page.route(DECISION_SETTINGS_ROUTE, route => route.fulfill({json: {data: {revision: 1, mode: "advisory",
      profile: "laya-local", strategies: {agent_routing: "gone-profile", chat: ""},
      effective: {mode: "advisory", strategies: {}}}}}));
    await page.goto(HARNESS + "?role=admin");
    await expect(page.locator(".station")).toHaveCount(12);
    await page.getByRole("button", {name: "Decisions", exact: true}).click();
    const dialog = page.locator("dialog.dc-panel");
    const select = dialog.getByLabel("agent routing model");
    await expect(select).toHaveValue("gone-profile");
    await expect(select.locator("option", {hasText: "gone-profile (unavailable)"})).toHaveCount(1);
  });

  test("seven simultaneous decision events cap flights at six and show overflow count", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page);
    const events = Array.from({length: 7}, (_, index) =>
      decisionEvent({decision_id: "evt-" + (index + 1), agent_id: "agent-w1"}));
    let sent = false;
    await page.route(DECISION_EVENTS_ROUTE, route => {
      if (sent) return route.fulfill({json: {data: {cursor: 7, events: []}}});
      sent = true;
      return route.fulfill({json: {data: {cursor: 7, events}}});
    });
    await page.goto(HARNESS + "?role=admin");
    await expect(page.locator(".station")).toHaveCount(12);
    const peak = await page.evaluate(async () => {
      const deadline = performance.now() + 2400;
      let most = 0;
      while (performance.now() < deadline) {
        most = Math.max(most, document.querySelectorAll(".dc-flight").length);
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      return most;
    });
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(6);
    await expect(page.locator(".dc-beacon small")).toBeVisible();
    await expect(page.locator(".dc-beacon small")).toContainText("+1");
    await expect(page.locator(".dc-flight")).toHaveCount(0);
  });

  test("decision replay animates locally without POST or PUT", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page);
    const writes: string[] = [];
    page.on("request", request => {
      if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method())) {
        writes.push(request.method() + " " + request.url());
      }
    });
    await page.route(DECISION_STATUS_ROUTE, route => route.fulfill({json: {data: enabledDecisionStatus()}}));
    await page.route(DECISION_SETTINGS_ROUTE, route => route.fulfill({json: {data: {
      revision: 1, mode: "advisory", profile: "laya-local", strategies: {agent_routing: ""},
      demo_agents: ["agent-w1", "agent-w2"],
      effective: {mode: "advisory", strategies: {agent_routing: {mode: "advisory", max_mode: "automatic",
        min_confidence: 0.85, min_margin: 0.05, available: true}}},
    }}}));
    await page.goto(HARNESS + "?role=admin");
    await expect(page.locator(".station")).toHaveCount(12);
    await page.getByRole("button", {name: "Decisions", exact: true}).click();
    const dialog = page.locator("dialog.dc-panel");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", {name: "Demo fairy flight"}).click();
    await expect(page.locator(".dc-flight")).toHaveCount(1);
    await expect(page.locator(".dc-reader")).toContainText("Demo /");
    expect(writes.filter(entry => entry.includes("decision"))).toEqual([]);
  });

  test("decision fairy uses beacon anchor for hidden, ghost and removed stations", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page);
    const base = snapshot();
    const state = {current: base};
    await page.route(STUDIO_ROUTE, route => route.fulfill({
      status: 200, contentType: "application/json", body: JSON.stringify({data: state.current}),
    }));
    await page.goto(HARNESS + "?role=admin");
    await expect(page.locator(".station")).toHaveCount(12);
    const beacon = await beaconCenter(page);
    const nearBeacon = (samples: Array<{x: number; y: number; t: number}>, minT = 0) => {
      const late = samples.filter(sample => sample.t >= minT);
      return late.length > 0 && late.every(sample =>
        Math.hypot(sample.x - beacon.x, sample.y - beacon.y) < 220);
    };
    const dispatch = (agentId: string) => page.locator(".workfloor").evaluate((el, id) => {
      el.dispatchEvent(new CustomEvent("private-decision", {detail: {agent_id: id, status: "recommended"}}));
    }, agentId);

    // Filtered-out station: the attention filter hides the working station of agent-w1.
    await page.locator('.fbtn[data-filter="attention"]').click();
    await expect(page.locator('.station[data-id="agent-w1"]')).toBeHidden();
    await dispatch("agent-w1");
    const hiddenSamples = await flightSamples(page, 1100);
    expect(nearBeacon(hiddenSamples)).toBe(true);

    // Despawn ghost station: remove agent-w3 from the roster, refresh and target its ghost.
    await page.locator('.fbtn[data-filter="all"]').click();
    state.current = snapshotOf(base.agents.filter(agent => agent.id !== "agent-w3"));
    await page.getByTestId("harness-refresh").click();
    const ghost = page.locator('.station.wf-ghost[data-id="agent-w3"]');
    await expect(ghost).toBeVisible();
    await dispatch("agent-w3");
    const ghostSamples = await flightSamples(page, 1100);
    expect(nearBeacon(ghostSamples)).toBe(true);

    // Station removed mid-flight: the flight redirects and lands at the beacon, not the corner.
    await dispatch("agent-w1");
    await page.waitForTimeout(260);
    await page.locator('.fbtn[data-filter="attention"]').click();
    const removedSamples = await flightSamples(page, 760);
    const tail = removedSamples.slice(-3);
    expect(tail.length).toBeGreaterThan(0);
    expect(tail.every(sample => Math.hypot(sample.x - beacon.x, sample.y - beacon.y) < 80)).toBe(true);
  });

  test("decision fairies stop polling and leave no flights after navigating away", async ({page}) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page);
    let polls = 0;
    await page.route(DECISION_EVENTS_ROUTE, route => {
      polls += 1;
      return route.fulfill({json: {data: {cursor: 1, events: [
        decisionEvent({decision_id: "evt-away", agent_id: "agent-w1"})]}}});
    });
    await page.goto(HARNESS + "?role=admin");
    await expect(page.locator(".station")).toHaveCount(12);
    await expect(page.locator(".dc-flight")).toHaveCount(1);
    await expect.poll(() => polls, {timeout: 5000}).toBeGreaterThanOrEqual(2);
    await page.goto("about:blank");
    const settled = polls;
    await page.waitForTimeout(2600);
    expect(polls).toBe(settled);
    expect(errors).toEqual([]);
  });

  test("suggestion acceptance keeps the operator packet until send", async ({page}) => {
    const feed = chatStub();
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page);
    await stubChat(page, feed);
    await page.route("**/v1/projects/*/decisions:recipient", route => route.fulfill({
      json: {data: {agent_id: "agent-nexus", status: "recommended"}}}));
    await page.goto(HARNESS + "?role=admin");
    await expect(page.locator(".station")).toHaveCount(12);
    const input = page.getByTestId("wf-dock-composer").getByLabel("Workfloor message");
    await input.fill("Review this task");
    const expand = page.getByRole("button", {name: "Expand", exact: true});
    if (await expand.isVisible()) await expand.click();
    await page.evaluate(() => {
      const floor = document.querySelector(".workfloor")!;
      const store = window as unknown as {__wfPrivateDetail?: unknown; __wfOpPacket?: boolean};
      store.__wfPrivateDetail = null;
      store.__wfOpPacket = false;
      floor.addEventListener("private-decision", event => {
        store.__wfPrivateDetail = (event as CustomEvent).detail;
      });
      const observer = new MutationObserver(() => {
        if (document.querySelector(".fx-packet.operator")) store.__wfOpPacket = true;
      });
      observer.observe(document.body, {childList: true, subtree: true});
    });
    await page.getByRole("button", {name: "Suggest recipient"}).click();
    const accept = page.getByRole("button", {name: "Use Nexus"});
    await expect(accept).toBeVisible();
    expect(await page.evaluate(() =>
      (window as unknown as {__wfPrivateDetail?: unknown}).__wfPrivateDetail))
      .toEqual({agent_id: "agent-nexus", status: "recommended"});
    await accept.click();
    await expect(page.getByLabel("Recipient", {exact: true})).toHaveValue("agent-nexus");
    expect(feed.posts).toHaveLength(0);
    expect(await page.evaluate(() => (window as unknown as {__wfOpPacket?: boolean}).__wfOpPacket)).toBe(false);
    await expect(page.locator(".fx-packet.operator")).toHaveCount(0);
    await input.press("Enter");
    await expect.poll(() => feed.posts.length).toBe(1);
    expect(feed.posts[0]).toEqual({to: "agent-nexus", text: "Review this task"});
    expect(await page.evaluate(() => (window as unknown as {__wfOpPacket?: boolean}).__wfOpPacket)).toBe(true);
  });

  test("mobile dock suggestion controls fit without horizontal overflow", async ({page}) => {
    await page.setViewportSize({width: 390, height: 844});
    await stub(page);
    await stubChat(page, chatStub());
    await page.route("**/v1/projects/*/decisions:recipient", route => route.fulfill({
      json: {data: {agent_id: "agent-nexus", status: "recommended"}}}));
    await page.goto(HARNESS + "?role=admin");
    await expect(page.locator(".station")).toHaveCount(12);
    const input = page.getByTestId("wf-dock-composer").getByLabel("Workfloor message");
    await input.fill("Review this task");
    const expand = page.getByRole("button", {name: "Expand", exact: true});
    if (await expand.isVisible()) await expand.click();
    const fits = (locator: Locator) => locator.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.left >= -1 && rect.right <= innerWidth + 1;
    });
    const noOverflow = () => page.evaluate(() =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const suggest = page.getByRole("button", {name: "Suggest recipient"});
    await expect(suggest).toBeVisible();
    expect(await fits(suggest)).toBe(true);
    expect(await noOverflow()).toBeLessThanOrEqual(0);
    await suggest.click();
    const accept = page.getByRole("button", {name: "Use Nexus"});
    await expect(accept).toBeVisible();
    expect(await fits(accept)).toBe(true);
    expect(await noOverflow()).toBeLessThanOrEqual(0);
    const filtersOverflow = await page.locator(".wf-console-dock .wf-filters")
      .evaluate(el => el.scrollWidth - el.clientWidth);
    expect(filtersOverflow).toBeLessThanOrEqual(1);
  });

  test("renders state counts and four zoned rooms in the Neon HUD, with no legacy state bars",
    async ({page}) => {
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await page.goto(HARNESS);
      await expect(page.locator(".workfloor")).toBeVisible();
      await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");
      await expect(page.locator(".station")).toHaveCount(12);
      await expect(page.locator(".wf-live")).toHaveAttribute("data-on", "true");

      for (const [state, count] of [["working", "4"], ["attention", "2"], ["idle", "2"],
        ["offline", "2"], ["unknown", "2"]]) {
        await expect(page.locator(`.fbtn[data-filter="${state}"] .n`)).toHaveText(count);
      }
      await expect(page.locator('.fbtn[data-filter="all"] .n')).toHaveText("12");
      await expect(page.locator(".wf-neon .subbar")).toContainText("4 ROOMS · 12 AGENTS");
      // Rooms render in the known zone order with their agent counts.
      const rooms = page.locator(".wf-neon .map > .room");
      await expect(rooms).toHaveCount(4);
      for (const [index, name, count] of [[0, "Build", "3"], [1, "Coordination", "2"],
        [2, "Review", "3"], [3, "Research", "4"]] as const) {
        await expect(rooms.nth(index)).toHaveAttribute("data-zone", name);
        await expect(rooms.nth(index).locator(".sign")).toContainText(name.toUpperCase());
        await expect(rooms.nth(index).locator(".sign .sn")).toHaveText(count);
        await expect(rooms.nth(index).locator(".station")).toHaveCount(Number(count));
      }
      await expect(page.locator('.wf-neon .room[data-zone="Studio"]')).toHaveCount(0);
      // A segmented state bar would duplicate the HUD filter chips.
      await expect(page.locator(".segbar")).toHaveCount(0);
      // No Studio theme markup or toggle is rendered.
      await expect(page.locator(".wf-theme, .wf-head, .wf-strip, .wf-card, .wf-rooms"))
        .toHaveCount(0);
    });

  test("demo stations are tagged and a demo-only floor shows one banner", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page);
    await page.unroute(AGENTS_ROUTE);
    await page.route(AGENTS_ROUTE, (route: Route) => route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({data: snapshot().agents.map(agent => ({
        id: agent.id, demo: true, context: {run_id: agent.run_id ?? null, runtime_binding: null, runs: []},
      }))}),
    }));
    await page.goto(HARNESS);
    await expect(page.locator(".station")).toHaveCount(12);
    await expect(page.locator('.station[data-id="agent-w1"] [data-testid="wf-demo"]')).toHaveText("DEMO");
    await expect(page.getByTestId("wf-demo-banner")).toContainText("seeded example data");
    await expect(page.locator(".station").first()).toHaveAttribute("aria-label", /Demo data/);
  });

  test("a mixed roster shows no demo banner and no tag on real stations", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page);
    await page.unroute(AGENTS_ROUTE);
    await page.route(AGENTS_ROUTE, (route: Route) => route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({data: [{id: "agent-w1", demo: true, context: null},
        {id: "agent-w2", context: null}]}),
    }));
    await page.goto(HARNESS);
    await expect(page.locator(".station")).toHaveCount(12);
    await expect(page.locator('.station[data-id="agent-w2"] [data-testid="wf-demo"]')).toHaveCount(0);
    await expect(page.getByTestId("wf-demo-banner")).toHaveCount(0);
  });

  test("the Workfloor is Neon only: no theme toggle, no Studio markup, stays neon on reload",
    async ({page}) => {
      await openHarness(page);

      const root = page.locator(".workfloor");
      await expect(root).toHaveAttribute("data-wf-theme", "neon");
      await expect(page.locator(".wf-theme")).toHaveCount(0);
      await expect(page.locator(".wf-neon .hud .wf-theme")).toHaveCount(0);
      for (const selector of [".wf-head", ".wf-strip", ".wf-card", ".wf-rooms", ".wf-room"]) {
        await expect(page.locator(selector), `${selector} is Studio-only`).toHaveCount(0);
      }
      expect(await page.evaluate(() => localStorage.getItem("hivemind.workfloor.theme"))).toBeNull();

      await page.reload();
      await expect(page.locator(".workfloor")).toBeVisible();
      await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");
      await expect(page.locator(".station")).toHaveCount(12);
      await expect(page.locator(".wf-theme")).toHaveCount(0);
      expect(await page.evaluate(() => localStorage.getItem("hivemind.workfloor.theme"))).toBeNull();
    });

  test("reduced motion turns the live indicator animation off", async ({page}) => {
    await page.emulateMedia({reducedMotion: "reduce"});
    await openHarness(page);

    const dot = page.locator(".workfloor .wf-live i").first();
    await expect(dot).toBeAttached();
    expect(await dot.evaluate(el => getComputedStyle(el).animationName)).toBe("none");
  });

  test("a failed read shows the error alert and a refresh recovers", async ({page}) => {
    await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
      status: 500, contentType: "application/json",
      body: JSON.stringify({error: {message: "boom"}}),
    }));
    await page.goto(HARNESS);

    const alert = page.locator(".workfloor .wf-error");
    await expect(alert).toBeVisible();
    await expect(alert).toHaveAttribute("role", "alert");
    await expect(alert).toContainText("boom");
    await expect(page.locator(".station")).toHaveCount(0);
    await expect(page.locator(".wf-live")).toHaveAttribute("data-on", "false");

    await page.unroute(STUDIO_ROUTE);
    await stub(page);
    await page.getByTestId("harness-refresh").click();
    await expect(page.locator(".station")).toHaveCount(12);
  });

  test("an empty roster shows the empty state without any theme control", async ({page}) => {
    const empty = {
      ...snapshot(), agents: [],
      counts: {agents: 0, online_agents: 0, active_runs: 0, assignments: 0, tasks_by_status: {}},
    };
    await stub(page, empty);
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");
    await expect(page.locator(".workfloor .wf-empty")).toBeVisible();
    await expect(page.locator(".station")).toHaveCount(0);
    await expect(page.locator(".wf-theme")).toHaveCount(0);
    await expect(page.locator(".wf-neon .filters")).toHaveCount(0);
  });

  test("a failed history read is silent: stations still render without 'ON TASK'", async ({page}) => {
    await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
      status: 200, contentType: "application/json", body: JSON.stringify({data: snapshot()}),
    }));
    await page.route(HISTORY_ROUTE, (route: Route) => route.fulfill({
      status: 500, contentType: "application/json",
      body: JSON.stringify({error: {message: "history boom"}}),
    }));
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor")).toBeVisible();
    await expect(page.locator(".station")).toHaveCount(12);
    await expect(page.locator(".ontask")).toHaveCount(0);
    await expect(page.locator(".workfloor .wf-error")).toHaveCount(0);
  });

  test("the Neon HUD styles its title, filters, and All clears the filter",
    async ({page}) => {
      await openHarness(page);
      await expect(page.locator(".wf-neon")).toBeVisible();

      const title = page.locator(".wf-neon .hud h1");
      await expect(title).toHaveText("HIVEMIND / WORKFLOOR");
      const titleFont = await title.evaluate(el => getComputedStyle(el).fontFamily);
      expect(titleFont).toContain("Press Start 2P");
      const hudPosition = await page.locator(".wf-neon .hud")
        .evaluate(el => getComputedStyle(el).position);
      expect(hudPosition).toBe("sticky");

      const all = page.locator('.fbtn[data-filter="all"]');
      await expect(all).toHaveAttribute("aria-pressed", "true");
      await page.locator('.fbtn[data-filter="attention"]').click();
      await expect(page.locator(".station.dim")).toHaveCount(10);
      // Both attention agents are in Review; the other three rooms have no match.
      await expect(page.locator(".room.no-match")).toHaveCount(3);
      await expect(all).toHaveAttribute("aria-pressed", "false");
      await expect(page.locator('.fbtn[data-filter="attention"]')).toHaveAttribute("aria-pressed", "true");
      // Clicking the active chip again toggles back to all.
      await page.locator('.fbtn[data-filter="attention"]').click();
      await expect(page.locator(".station.dim")).toHaveCount(0);
      await expect(page.locator(".room.no-match")).toHaveCount(0);
      await expect(all).toHaveAttribute("aria-pressed", "true");
    });

  /* -------------------------------------------------------------------------------------
   * Neon floor: DOM/CSS port of sketches/workfloor/19-p1-i2-neon.html wired to the same
   * real roster, filters, history and freshness (no mockup demo data). This is the only
   * Workfloor rendering; the Studio theme and its toggle are gone.
   * ----------------------------------------------------------------------------------- */

  async function openNeon(page: Page, {width = 1280, height = 900} = {}) {
    await page.setViewportSize({width, height});
    await stub(page);
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor")).toBeVisible();
    await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");
    await expect(page.locator(".wf-neon")).toBeVisible();
    await expect(page.locator(".station")).toHaveCount(12);
  }

  test("profile notes stay local and independent at phone width", async ({page}) => {
    await page.setViewportSize({width:390, height:844});
    await stub(page);
    let profile = "profile-a";
    await page.route("**/v1/session", route => route.fulfill({json:{data:{user_hash:profile, instance_hash:"page"}}}));
    const open = async () => {
      await page.goto(HARNESS + "?identity&role=admin");
      await page.locator('.station[data-id="agent-w1"]').click();
      await page.getByText("Settings & notes").click();
    };
    await open();
    const note = page.getByLabel("My note (this browser only)");
    await note.fill("Personal reminder");
    await page.getByText("Save note", {exact:true}).click();
    await expect(page.getByText("Note saved on this device.")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({path: test.info().outputPath("note.png")});
    profile = "profile-b";
    await open();
    await expect(note).toHaveValue("");
    profile = "profile-a";
    await open();
    await expect(note).toHaveValue("Personal reminder");
  });

  test("shared agent edits merge disjoint changes and require a choice on overlap", async ({page}) => {
    await stub(page);
    await stubChat(page, chatStub([chatItem(1, {from:"operator", kind:"operator", user_hash:"abcdef123456"})]));
    let agent = {display_name:"Ada", description:"Initial", zone:"Build", revision:1};
    let writes = 0;
    await page.route("**/v1/agents/agent-w1", route => {
      if (route.request().method() === "PATCH") {
        const body = route.request().postDataJSON();
        expect(body.expected_revision).toBe(agent.revision);
        writes++;
        agent = {...body, revision: agent.revision + 1};
      }
      return route.fulfill({json:{data:agent}});
    });
    await page.goto(HARNESS + "?role=admin");
    await expect(page.locator(".cd-line").first()).toContainText("#ABCDEF");
    await page.locator('.station[data-id="agent-w1"]').click();
    const panel = page.getByLabel("Agent inspector");
    await panel.getByText("Settings & notes").click();
    await panel.getByText("Edit shared settings").click();
    await panel.getByLabel("Description").fill("My edit");
    agent = {...agent, zone:"Review", revision:2};
    await panel.getByText("Save shared settings").click();
    await expect(panel.getByText("Shared settings saved.")).toBeVisible();
    expect(agent.zone).toBe("Review");
    await panel.getByText("Edit shared settings").click();
    await panel.getByLabel("Description").fill("My second edit");
    agent = {...agent, description:"Their edit", revision:4};
    await panel.getByText("Save shared settings").click();
    await expect(panel.getByText(/Shared description/)).toContainText("Their edit");
    expect(writes).toBe(1);
    await expect(panel.getByLabel("Description")).toHaveValue("My second edit");
    await expect(panel.getByText("Save shared settings")).toBeDisabled();
    await panel.getByText("Keep mine").click();
    await page.screenshot({path: test.info().outputPath("edit.png")});
    await panel.getByText("Save shared settings").click();
    await expect(panel.getByText("Shared settings saved.")).toBeVisible();
    expect(agent.description).toBe("My second edit");
  });

  test("shared agent edits report no changes and Use shared skips a matching write", async ({page}) => {
    await stub(page);
    let agent = {display_name:"Ada", description:"Initial", zone:"Build", revision:1};
    let writes = 0;
    await page.route("**/v1/agents/agent-w1", route => {
      if (route.request().method() === "PATCH") {
        const body = route.request().postDataJSON();
        writes++;
        agent = {...body, revision: agent.revision + 1};
      }
      return route.fulfill({json:{data:agent}});
    });
    await page.goto(HARNESS + "?role=admin");
    await expect(page.locator(".station")).toHaveCount(12);
    await page.locator('.station[data-id="agent-w1"]').click();
    const panel = page.getByLabel("Agent inspector");
    await panel.getByText("Settings & notes").click();
    await panel.getByText("Edit shared settings").click();
    await panel.getByText("Save shared settings").click();
    await expect(panel.getByText("No changes to save.")).toBeVisible();
    expect(writes).toBe(0);
    await expect(panel.getByText("Shared settings saved.")).toHaveCount(0);

    await panel.getByText("Edit shared settings").click();
    await panel.getByLabel("Description").fill("My edit");
    agent = {...agent, description:"Their edit", revision:2};
    await panel.getByText("Save shared settings").click();
    await expect(panel.getByText(/Shared description/)).toContainText("Their edit");
    await panel.getByText("Use shared").click();
    await expect(panel.getByLabel("Description")).toHaveValue("Their edit");
    await panel.getByText("Save shared settings").click();
    await expect(panel.getByText("No changes to save.")).toBeVisible();
    expect(writes).toBe(0);
    expect(agent.description).toBe("Their edit");
  });

  test("Use shared keeps an unrelated draft field and patches it", async ({page}) => {
    await stub(page);
    let agent = {display_name:"Ada", description:"Initial", zone:"Build", revision:1};
    let writes = 0;
    let lastBody: Record<string, unknown> = {};
    await page.route("**/v1/agents/agent-w1", route => {
      if (route.request().method() === "PATCH") {
        const body = route.request().postDataJSON();
        writes++;
        lastBody = body;
        agent = {...body, revision: agent.revision + 1};
      }
      return route.fulfill({json:{data:agent}});
    });
    await page.goto(HARNESS + "?role=admin");
    await expect(page.locator(".station")).toHaveCount(12);
    await page.locator('.station[data-id="agent-w1"]').click();
    const panel = page.getByLabel("Agent inspector");
    await panel.getByText("Settings & notes").click();
    await panel.getByText("Edit shared settings").click();
    await panel.getByLabel("Description").fill("My edit");
    await panel.getByLabel("Room").fill("Review");
    agent = {...agent, description:"Their edit", revision:2};
    await panel.getByText("Save shared settings").click();
    await panel.getByText("Use shared").click();
    await panel.getByText("Save shared settings").click();
    await expect(panel.getByText("Shared settings saved.")).toBeVisible();
    expect(writes).toBe(1);
    expect(lastBody).toMatchObject({description:"Their edit", zone:"Review", expected_revision:2});
    expect(agent).toMatchObject({description:"Their edit", zone:"Review"});
  });

  test("personal note conflict Keep mine writes the draft before a reload", async ({page}) => {
    await page.setViewportSize({width:390, height:844});
    await stub(page);
    await page.route("**/v1/session", route => route.fulfill({
      json:{data:{user_hash:"profile-a", instance_hash:"page"}}}));
    const open = async () => {
      await page.goto(HARNESS + "?identity&role=admin");
      await expect(page.locator(".station")).toHaveCount(12);
      await page.locator('.station[data-id="agent-w1"]').click();
      await page.getByText("Settings & notes").click();
    };
    await open();
    const key = "hivemind.note.profile-a.agent-w1";
    const note = page.getByLabel("My note (this browser only)");
    await note.fill("First note");
    await page.getByText("Save note", {exact:true}).click();
    await expect(page.getByText("Note saved on this device.")).toBeVisible();
    await page.evaluate(storageKey => localStorage.setItem(storageKey, "Other tab note"), key);
    await note.fill("Mine after conflict");
    await page.getByText("Save note", {exact:true}).click();
    await expect(page.locator(".wf-conflict")).toContainText("Other tab note");
    await page.locator(".wf-conflict").getByText("Keep mine").click();
    expect(await page.evaluate(storageKey => localStorage.getItem(storageKey), key))
      .toBe("Mine after conflict");
    await expect(page.locator(".wf-conflict")).toHaveCount(0);
    await open();
    await expect(note).toHaveValue("Mine after conflict");
  });

  test("legacy operator messages without instance hashes still count as unread", async ({page}) => {
    const feed = chatStub();
    await stub(page);
    await stubChat(page, feed);
    await page.route("**/v1/session", route => route.fulfill({
      json:{data:{user_hash:"user-a", instance_hash:"page-a"}}}));
    await page.goto(HARNESS + "?identity&role=admin");
    await expect(page.locator(".station")).toHaveCount(12);
    await expect(page.locator(".legend")).not.toContainText("new");
    feed.polls.push([
      chatItem(1, {kind:"operator", from:"operator", to:"agent-w1", text:"Legacy operator"}),
      chatItem(2, {kind:"operator", from:"operator", to:null, text:"Other tab",
        user_hash:"user-a", instance_hash:"other-page"}),
      chatItem(3, {kind:"operator", from:"operator", to:null, text:"This page",
        user_hash:"user-a", instance_hash:"page-a"}),
    ]);
    await expect(page.locator(".legend")).toContainText("2 new");
    await expect(page.locator(".cd-line")).toHaveCount(3);
  });

  test("floor layout migrates from the legacy shared key to the profile key", async ({page}) => {
    await stub(page);
    await page.route("**/v1/session", route => route.fulfill({
      json:{data:{user_hash:"abc123", instance_hash:"page-x"}}}));
    await page.addInitScript(() => {
      localStorage.setItem("hivemind.floor.layout", "compact");
    });
    await page.goto(HARNESS + "?identity&role=admin");
    await expect(page.locator(".station")).toHaveCount(12);
    await expect(page.locator(".wf-neon")).toHaveAttribute("data-layout", "compact");
    const stored = await page.evaluate(() => ({
      perUser: localStorage.getItem("hivemind.floor.layout.abc123"),
      legacy: localStorage.getItem("hivemind.floor.layout"),
    }));
    expect(stored).toEqual({perUser: "compact", legacy: null});
    await page.getByLabel("Layout settings").click();
    await page.getByText("immersive", {exact:true}).click();
    expect(await page.evaluate(() => ({
      perUser: localStorage.getItem("hivemind.floor.layout.abc123"),
      legacy: localStorage.getItem("hivemind.floor.layout"),
    }))).toEqual({perUser: "immersive", legacy: null});
  });

  test("header and comms share the Activity pixel controls without clipping", async ({page}) => {
    await stub(page);
    await stubChat(page, chatStub([chatItem(1)]));
    await page.goto(HARNESS + "?overview");
    const heading = page.locator(".wf-panel-head button").first();
    await expect(heading).toBeVisible();
    const font = await heading.evaluate(el => getComputedStyle(el).fontFamily);
    expect(font).toContain("Press Start");
    await page.evaluate(() => document.fonts.ready);
    for (const [width, height] of [[1280, 900], [390, 844], [320, 720]]) {
      await page.setViewportSize({width, height});
      const controls = page.locator(".hud .fbtn, .wf-actions button, .legend button, .legend select, .cd-clear, .wf-reply, .wfd-send");
      await expect(page.locator(".wf-reply")).toBeVisible();
      const issues = await controls.evaluateAll((nodes, expected) => nodes.filter(node => {
        const style = getComputedStyle(node);
        return style.fontFamily !== expected || style.borderRadius !== "0px"
          || node.scrollWidth > node.clientWidth + 1;
      }).map(node => node.outerHTML), font);
      expect(issues).toEqual([]);
      await page.getByText("Expand", {exact: true}).click();
      await page.getByLabel("Layout settings").click();
      for (const selector of [".hud", ".wf-settings", ".wf-console-dock", ".wf-filters"]) {
        expect(await page.locator(selector).evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      }
      await page.getByLabel("Close settings").click();
      await page.getByText("Collapse", {exact: true}).click();
    }
  });

  test("floor navigation, pixel activity, search and layout work without intercepting drafts", async ({page}) => {
    await openNeon(page);
    const panel = page.getByLabel("Floor activity");
    await expect(panel.locator(".wf-portrait").first()).toBeVisible();
    expect(await panel.locator("h3").first().evaluate(n => getComputedStyle(n).fontFamily)).toContain("Press Start");
    await panel.getByText("Run failed").click();
    await expect(page.locator('.station.selected')).toHaveAttribute("data-id", "agent-a1");
    await page.keyboard.press("Control+k");
    const search = page.getByLabel("Search agents, rooms and tasks");
    await search.fill("Token rotation");
    await search.press("Enter");
    await expect(page.getByLabel("Agent inspector")).toContainText("40% self-reported");
    await page.keyboard.press("Escape");
    await page.keyboard.press("m");
    const draft = page.getByLabel("Workfloor message", {exact: true});
    await expect(draft).toBeFocused();
    await draft.pressSequentially("a/fm");
    await expect(draft).toHaveValue("a/fm");
    await page.getByLabel("Focus Review room").click();
    await expect(page.locator(".room")).toHaveCount(1);
    await page.locator(".sign").click();
    await expect(page.locator(".station:visible")).toHaveCount(0);
    await page.getByText("All rooms").click();
    await page.getByLabel("Layout settings").click();
    await page.getByText("compact", {exact:true}).click();
    await page.reload();
    await expect(page.locator(".wf-neon")).toHaveAttribute("data-layout", "compact");
    await expect(draft).toHaveValue("");
  });

  test("message filters, reply, links and recipient drafts stay separate", async ({page}) => {
    const feed = chatStub([chatItem(1), chatItem(2, {from: "agent-i1", to: null, kind: "agent_chat",
      mentions: ["agent-w1"]})]);
    await stub(page);
    await stubChat(page, feed);
    await page.goto(HARNESS);
    await page.locator('[data-id="agent-w1"].station').click();
    await page.getByText("Show recent connections").click();
    await expect(page.locator(".wf-links path")).toHaveCount(1);
    await page.getByLabel("Close panel").click();
    await page.getByText("Expand", {exact:true}).click();
    await page.getByLabel("Message type").selectOption("mentions");
    await expect(page.locator(".cd-line")).toHaveCount(1);
    await page.getByLabel("Search messages").fill("not present");
    await expect(page.locator(".cd-empty")).toHaveText("No matching messages");
    await page.getByLabel("Search messages").fill("");
    await page.getByLabel("Message type").selectOption("direct");
    const draft = page.getByLabel("Workfloor message", {exact:true});
    await draft.fill("floor draft");
    await page.getByText("Reply", {exact:true}).click();
    const target = page.getByLabel("Recipient");
    await expect(target).toHaveValue("agent-w1");
    await expect(draft).toHaveValue("");
    await draft.fill("targeted draft");
    await target.selectOption("");
    await expect(draft).toHaveValue("floor draft");
    await target.selectOption("agent-w1");
    await expect(draft).toHaveValue("targeted draft");
    await draft.press("Enter");
    await expect.poll(() => feed.posts).toEqual([{to: "agent-w1", text: "targeted draft"}]);
  });

  test("a departed recipient never converts a targeted draft to a broadcast", async ({page}) => {
    const body = snapshot();
    const feed = chatStub();
    await stub(page, body);
    await stubChat(page, feed);
    await page.goto(HARNESS);
    await page.getByLabel("Recipient").selectOption("agent-w1");
    const input = page.getByLabel("Workfloor message", {exact: true});
    await input.fill("Hold this task");
    body.agents = body.agents.filter(a => a.id !== "agent-w1");
    await page.getByTestId("harness-refresh").click();
    await expect(page.getByLabel("Recipient")).toContainText("Unavailable");
    await input.press("Enter");
    await expect(page.getByRole("alert")).toContainText("no longer on the floor");
    await expect(input).toHaveValue("Hold this task");
    expect(feed.posts).toEqual([]);
  });

  test("overlapping couriers land independently and mark incoming messages", async ({page}) => {
    const feed = chatStub();
    await stub(page);
    await stubChat(page, feed);
    await page.goto(HARNESS);
    await expect(page.locator(".station")).toHaveCount(12);
    feed.polls.push([chatItem(1), chatItem(2, {from: "agent-w2", to: "agent-w3"})]);
    await expect(page.locator(".fx-packet")).toHaveCount(2);
    await expect(page.locator(".cd-line")).toHaveCount(2);
    await expect(page.locator(".legend")).toContainText("2 new");
    await page.getByText("Expand", {exact: true}).click();
    await expect(page.locator(".legend")).not.toContainText("2 new");
  });

  test("mobile attention removes unrelated desks and exposes a touch menu", async ({page}) => {
    await openNeon(page, {width:390, height:844});
    await page.locator('[data-filter="attention"]').click();
    await expect(page.locator(".station:visible")).toHaveCount(2);
    await expect(page.locator(".station:visible").last()).toBeInViewport({ratio:1});
    const actions = page.getByRole("button", {name:"Actions for Elin"});
    await actions.click();
    await expect(page.getByRole("menu")).toBeVisible();
    await expect(page.locator('[data-act="delete"]')).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.locator('[data-id="agent-a2"].station').click();
    await page.getByRole("button", {name:"Message", exact:true}).click();
    await expect(page.getByLabel("Recipient")).toHaveValue("agent-a2");
    await expect(page.getByLabel("Agent inspector")).toHaveCount(0);
  });

  for (const size of [1, 12, 30, 60, 200]) {
    test(`pinned composer and reachable desks with ${size} agents`, async ({page}) => {
      const errors: string[] = [];
      page.on("pageerror", e => errors.push(e.message));
      page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
      const seed = studioAgents();
      const roster = Array.from({length:size}, (_,i) => ({...seed[i % seed.length], id: "agent-" + i}));
      await stub(page, snapshotOf(roster));
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(size);
      for (const [width,height] of [[1280,900],[390,844]]) {
        await page.setViewportSize({width,height});
        const dock = page.getByTestId("wf-dock-composer");
        await expect(dock).toBeInViewport({ratio:1});
        if (width === 1280 && size === 12) {
          const bottom = await page.locator(".wf-console-dock").evaluate(el => el.getBoundingClientRect().top);
          expect(await page.locator(".room").evaluateAll(rs =>
            Math.max(...rs.map(r => r.getBoundingClientRect().bottom)))).toBeLessThanOrEqual(bottom);
        }
        const section = page.locator(".workfloor");
        await section.evaluate(n => n.scrollTop = n.scrollHeight);
        await expect(page.locator(".station").last()).toBeInViewport();
        await expect(dock).toBeInViewport({ratio:1});
        expect(await section.evaluate(n => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(1);
      }
      expect(errors).toEqual([]);
    });
  }

  test("neon HUD, subbar, room decor, legend and rooms come from the real roster",
    async ({page}) => {
      await openNeon(page);

      const live = page.locator(".wf-neon .live");
      await expect(live).toHaveAttribute("data-on", "true");
      await expect(live).toContainText("LIVE");
      await expect(page.locator(".wf-neon .logo svg")).toHaveCount(1);

      // Filter chips: All plus the five real states, each with its count.
      await expect(page.locator(".wf-neon .filters .fbtn")).toHaveCount(6);
      await expect(page.locator('.fbtn[data-filter="all"] .n')).toHaveText("12");
      for (const [state, count] of [["working", "4"], ["attention", "2"], ["idle", "2"],
        ["offline", "2"], ["unknown", "2"]]) {
        await expect(page.locator(`.fbtn[data-filter="${state}"] .n`)).toHaveText(count);
        await expect(page.locator(`.fbtn[data-filter="${state}"] .sw`)).toHaveCount(1);
      }

      await expect(page.locator(".wf-neon .subbar .tag")).toHaveText("NEON NIGHT");
      await expect(page.locator(".wf-neon .subbar")).toContainText("4 ROOMS · 12 AGENTS");
      await expect(page.getByRole("button", {name: "Find on floor"})).toBeVisible();

      const rooms = page.locator(".wf-neon .map > .room");
      await expect(rooms).toHaveCount(4);
      for (const [index, zone, label, count, colour] of [
        [0, "Build", "BUILD", "3", "#5be7ff"],
        [1, "Coordination", "COORDINATION", "2", "#f2cc8f"],
        [2, "Review", "REVIEW", "3", "#ff8ae0"],
        [3, "Research", "RESEARCH", "4", "#ba9bff"],
      ] as const) {
        await expect(rooms.nth(index)).toHaveAttribute("data-zone", zone);
        await expect(rooms.nth(index).locator(".sign")).toContainText(label);
        await expect(rooms.nth(index).locator(".sign .sn")).toHaveText(count);
        await expect(rooms.nth(index).locator(".station")).toHaveCount(Number(count));
        // Each zone keeps its own neon tube colour.
        const neon = await rooms.nth(index).evaluate(el =>
          getComputedStyle(el).getPropertyValue("--neon").trim());
        expect(neon).toBe(colour);
      }

      // Room decor: neon tube strip pseudo-element, four windows and two plants per room.
      const strip = await rooms.nth(0).evaluate(el => getComputedStyle(el, "::before").content);
      expect(strip).not.toBe("none");
      await expect(page.locator(".room .win")).toHaveCount(16);
      await expect(page.locator(".room .win.lit")).toHaveCount(12);
      await expect(page.locator(".room .plant")).toHaveCount(8);
      await expect(page.locator(".station .pxav")).toHaveCount(12);
      await expect(page.locator(".station .pxdesk")).toHaveCount(12);
      await expect(page.locator(".station .plate")).toHaveCount(12);
      await expect(page.locator(".station .plate .plate-status")).toHaveCount(12);
      await expect(page.locator(".station .plate .role")).toHaveCount(12);
      await expect(page.locator(".station .meta")).toHaveCount(0);

      // Legend: state key incl. the real fifth Unknown state, and the freshness stamp.
      const legend = page.locator(".wf-neon .legend");
      await expect(legend).toContainText("COMMS");
      await expect(legend.locator(".stamp")).toContainText("Updated");
    });

  test("neon stations are state-sorted inside each room, Build first", async ({page}) => {
    await openNeon(page);
    const rooms = page.locator(".wf-neon .room");
    await expect(rooms).toHaveCount(4);
    await expect(rooms.nth(0)).toHaveAttribute("data-zone", "Build");
    await expect(rooms.nth(0).locator(".station")).toHaveCount(3);
    await expect(rooms.nth(0).locator(".station").first()).toHaveAttribute("data-state", "working");

    const roomCount = await rooms.count();
    for (let room = 0; room < roomCount; room += 1) {
      const states = await rooms.nth(room).locator(".station")
        .evaluateAll(stations => stations.map(st => st.getAttribute("data-state") ?? ""));
      expect(states.length).toBeGreaterThan(0);
      for (let index = 1; index < states.length; index += 1) {
        expect(STATE_ORDER.indexOf(states[index]))
          .toBeGreaterThanOrEqual(STATE_ORDER.indexOf(states[index - 1]));
      }
    }
  });

  test("neon still renders a zoneless roster as Coordination and Studio", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page, zonelessSnapshot());
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor")).toBeVisible();
    await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");
    await expect(page.locator(".wf-neon")).toBeVisible();
    await expect(page.locator(".station")).toHaveCount(12);

    await expect(page.locator(".wf-neon .subbar")).toContainText("2 ROOMS · 12 AGENTS");
    const rooms = page.locator(".wf-neon .map > .room");
    await expect(rooms).toHaveCount(2);
    await expect(rooms.nth(0)).toHaveAttribute("data-zone", "Coordination");
    await expect(rooms.nth(0).locator(".sign")).toContainText("COORDINATION");
    await expect(rooms.nth(0).locator(".sign .sn")).toHaveText("1");
    await expect(rooms.nth(1)).toHaveAttribute("data-zone", "Studio");
    await expect(rooms.nth(1).locator(".sign")).toContainText("STUDIO");
    await expect(rooms.nth(1).locator(".sign .sn")).toHaveText("11");
    // The two-room floor plan keeps its side-by-side layout.
    const lefts = await rooms.evaluateAll(nodes =>
      nodes.map(node => node.getBoundingClientRect().left));
    expect(lefts[1]).toBeGreaterThan(lefts[0]);
    expect(await page.evaluate(() =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });

  test("neon progress is never invented: 40% shows a bar, unknown shows no bar and no 0%",
    async ({page}) => {
      await openNeon(page);

      const known = page.locator('.station[data-id="agent-w1"]');
      await expect(known.locator(".bubble.b-work")).toBeVisible();
      await expect(known.locator(".sbar i")).toHaveCount(1);
      await expect(known.locator(".bubble")).not.toContainText("40%");
      await expect(known.locator(".plate")).toContainText("40%");
      await expect(known.locator(".plate")).toContainText("self-reported");
      await expect(known).toContainText("Token rotation");

      const unknown = page.locator('.station[data-id="agent-nexus"]');
      await expect(unknown.locator(".bubble.b-work")).toBeVisible();
      await expect(unknown).toContainText("Coordinate fleet");
      await expect(unknown).toContainText("PROGRESS UNKNOWN");
      await expect(unknown.locator(".bprog")).toHaveCount(0);
      await expect(unknown.locator(".pbar")).toHaveCount(0);
      await expect(unknown.locator(".bubble")).not.toContainText("0%");

      // Attention carries the bang icon and the task/reason text in an amber bubble.
      const attention = page.locator('.station[data-id="agent-a2"]');
      await expect(attention.locator(".bubble.b-att")).toBeVisible();
      await expect(attention.locator(".bangpx")).toHaveCount(1);
      await expect(attention.locator(".bubble")).toContainText("Migrate schema");
      const failed = page.locator('.station[data-id="agent-a1"]');
      await expect(failed.locator(".bubble.b-att")).toBeVisible();
      await expect(failed.locator(".bubble")).toContainText("No reported activity");
    });

  test("runtime badge shows Hermes/Codex for active bindings and Unbound for legacy or released runs",
    async ({page}) => {
      const base = snapshot();
      const active = (runtime: string, extra: Record<string, unknown> = {}) => ({
        runtime, mode: "interactive", role: "writer", state: "active", model: null,
        adapter_version: null, ...extra,
      });
      const agents = base.agents.map(agent => {
        if (agent.id === "agent-w1") return {...agent, runtime_binding: active("hermes")};
        if (agent.id === "agent-w2") {
          return {...agent, runtime_binding: active("codex", {model: "gpt-5", adapter_version: "2.0.1"})};
        }
        if (agent.id === "agent-w3") {
          return {...agent, runtime_binding: {
            runtime: "hermes", mode: "interactive", role: "writer", state: "released"}};
        }
        return agent;
      });
      await stub(page, {...base, agents});
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      const badge = (id: string) => page.locator(`.station[data-id="${id}"] [data-testid="wf-runtime-badge"]`);
      await expect(badge("agent-w1")).toHaveText("Hermes");
      await expect(badge("agent-w1")).toHaveAttribute("data-runtime-state", "bound");
      await expect(badge("agent-w1")).toHaveAttribute("title", /Runtime binding active/);
      await expect(badge("agent-w2")).toHaveText("Codex");
      await expect(badge("agent-w2")).toHaveAttribute("data-runtime-state", "bound");
      // Released bindings are not active on the card: the station reads Unbound with history in the title.
      await expect(badge("agent-w3")).toHaveText("Unbound");
      await expect(badge("agent-w3")).toHaveAttribute("data-runtime-state", "unbound");
      await expect(badge("agent-w3")).toHaveAttribute("title", /released/);
      // A legacy run with no binding never fabricates a runtime.
      await expect(badge("agent-i1")).toHaveText("Unbound");
      await expect(badge("agent-i1")).toHaveAttribute("data-runtime-state", "unbound");

      for (const [width, height] of [[1280, 900], [390, 844]] as const) {
        await page.setViewportSize({width, height});
        expect(await page.evaluate(() =>
          document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
        for (const id of ["agent-w1", "agent-w2", "agent-w3"]) {
          const fits = await badge(id).evaluate(el => {
            const plate = el.closest(".plate");
            if (!plate) return false;
            const rect = el.getBoundingClientRect();
            const box = plate.getBoundingClientRect();
            return rect.left >= box.left - 1 && rect.right <= box.right + 1;
          });
          expect(fits, `badge ${id} fits inside its plate at ${width}`).toBe(true);
        }
      }
    });

  test("runtime badge stays Unknown when the roster cannot be read", async ({page}) => {
    await stub(page);
    await page.unroute(AGENTS_ROUTE);
    await page.route(AGENTS_ROUTE, (route: Route) => route.fulfill({
      status: 500, contentType: "application/json",
      body: JSON.stringify({error: {message: "roster down"}}),
    }));
    await page.goto(HARNESS);
    await expect(page.locator(".station")).toHaveCount(12);
    const badge = page.locator('.station[data-id="agent-w1"] [data-testid="wf-runtime-badge"]');
    await expect(badge).toHaveText("Unknown");
    await expect(badge).toHaveAttribute("data-runtime-state", "unknown");
    await expect(badge).toHaveAttribute("title", "Runtime binding unknown");
  });

  test("NOCA agents keep their name and show a computer icon instead of a runtime chip", async ({page}) => {
    const base = snapshot();
    const agents = base.agents.map(agent => agent.id === "agent-w1"
      ? {...agent, display_name: "Ada", runtime: "noca",
          description: "Backend Engineer · NOCA computer-use agent for the task queue"}
      : agent);
    await stub(page, {...base, agents});
    await page.goto(HARNESS);
    await expect(page.locator(".station")).toHaveCount(12);
    const station = page.locator('.station[data-id="agent-w1"]');
    const plate = station.locator(".plate-head");
    await expect(plate.locator("b")).toContainText("Ada");
    await expect(plate.getByTestId("computer-use-icon")).toHaveCount(1);
    await expect(plate.getByTestId("computer-use-icon")).toHaveAttribute("title", "NOCA computer-use runtime");
    await expect(station.locator(".role")).toHaveText("BACKEND ENGINEER");
    await expect(station.locator(".wf-runtime-badge")).toHaveCount(0);
    await expect(station).toHaveAttribute("title", /Runtime NOCA computer-use\./);
    // Non-NOCA stations keep their runtime text chip.
    await expect(page.locator('.station[data-id="agent-w2"] .computer-use-icon')).toHaveCount(0);
    await expect(page.locator('.station[data-id="agent-w2"] .wf-runtime-badge')).toHaveCount(1);
    // The station panel keeps the name and shows the same icon.
    await station.click();
    const panel = page.locator(".wf-panel");
    await expect(panel.locator("h2")).toContainText("Ada");
    await expect(panel.locator("h2").getByTestId("computer-use-icon")).toHaveCount(1);
    await expect(panel.getByTestId("wf-runtime-detail")).toHaveText("Runtime · NOCA computer-use");
  });

  test("agent inspector shows the active binding and released history entries", async ({page}) => {
    const base = snapshot();
    const hermes = {runtime: "hermes", mode: "interactive", role: "writer", state: "active",
      model: "model-a", adapter_version: "1.2.3"};
    const agents = base.agents.map(agent => agent.id === "agent-w1"
      ? {...agent, runtime_binding: hermes} : agent);
    await stub(page, {...base, agents});
    await page.unroute(AGENTS_ROUTE);
    await page.route(AGENTS_ROUTE, (route: Route) => route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({data: [{
        id: "agent-w1",
        context: {
          run_id: "run-x", runtime_binding: hermes,
          runs: [
            {run_id: "run-x", status: "running", runtime_binding: hermes},
            {run_id: "run-old", status: "completed", runtime_binding: {
              runtime: "codex", mode: "interactive", role: "writer", state: "released"}},
          ],
        },
      }]}),
    }));
    await page.goto(HARNESS);
    await expect(page.locator(".station")).toHaveCount(12);
    await page.locator('.station[data-id="agent-w1"]').click();
    const panel = page.getByLabel("Agent inspector");
    const detail = panel.getByTestId("wf-runtime-detail");
    await expect(detail).toContainText("Runtime · Hermes");
    await expect(detail).toContainText("interactive");
    await expect(detail).toContainText("writer");
    await expect(detail).toContainText("model-a");
    await expect(detail).toContainText("adapter 1.2.3");
    const history = panel.getByTestId("wf-runtime-history");
    await expect(history).toContainText("Hermes");
    await expect(history).toContainText("Codex");
    await expect(history).toContainText("released");
    await expect(history.locator('li[data-binding-state="released"]')).toHaveCount(1);
  });

  test("neon stations open the real agent and keep the informative aria-label", async ({page}) => {
    await openNeon(page);

    const station = page.locator('.station[data-id="agent-w1"]');
    const label = await station.getAttribute("aria-label");
    expect(label).toContain("Ada");
    expect(label).toContain("Working");
    expect(label).toContain("Token rotation");
    await station.click();
    const inspect = page.getByLabel("Agent inspector");
    await expect(inspect).toContainText("Token rotation");
    await inspect.getByText("Open agent").click();
    await expect(page.getByTestId("harness-opened-agent")).toHaveText("agent-w1");

    const attention = page.locator('.station[data-id="agent-a2"]');
    expect(await attention.getAttribute("aria-label")).toContain("Attention");
    await attention.click();
    await expect(inspect).toContainText("Heartbeat stale");
    await inspect.getByText("Open agent").click();
    await expect(page.getByTestId("harness-opened-agent")).toHaveText("agent-a2");

    // Keyboard: a station is a real button and opens with Enter.
    await station.focus();
    await page.keyboard.press("Enter");
    await inspect.getByText("Open agent").click();
    await expect(page.getByTestId("harness-opened-agent")).toHaveText("agent-w1");
    await page.keyboard.press("Space");
    await expect(page.getByTestId("harness-opened-agent")).toHaveText("agent-w1");
  });

  test("neon filters hide unrelated stations, mark non-matching rooms and toggle back to all",
    async ({page}) => {
      await openNeon(page);

      await page.locator('.fbtn[data-filter="attention"]').click();
      await expect(page.locator(".station.dim")).toHaveCount(10);
      await expect(page.locator('.room[data-zone="Coordination"]')).toHaveClass(/no-match/);
      await expect(page.locator('.room[data-zone="Review"]')).not.toHaveClass(/no-match/);
      await expect(page.locator('.fbtn[data-filter="attention"]')).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator(".station.dim").first()).toBeHidden();
      // Hidden stations are inert to the pointer and skipped by keyboard Tab.
      expect(await page.locator(".station.dim").first().evaluate(el =>
        getComputedStyle(el).pointerEvents)).toBe("none");
      await expect(page.locator(".station.dim").first()).toHaveAttribute("tabindex", "-1");

      // The unknown chip exists too and filters the real fifth state.
      await page.locator('.fbtn[data-filter="unknown"]').click();
      await expect(page.locator(".station.dim")).toHaveCount(10);
      await expect(page.locator('.station[data-id="agent-u1"]')).not.toHaveClass(/dim/);
      await expect(page.locator('.fbtn[data-filter="unknown"]')).toHaveAttribute("aria-pressed", "true");

      await page.locator('.fbtn[data-filter="all"]').click();
      await expect(page.locator(".station.dim")).toHaveCount(0);
      await expect(page.locator(".room.no-match")).toHaveCount(0);
      await expect(page.locator('.fbtn[data-filter="all"]')).toHaveAttribute("aria-pressed", "true");
    });

  test("neon idle/offline/unknown stations use the mockup treatments", async ({page}) => {
    await openNeon(page);

    const idle = page.locator('.station[data-id="agent-i1"]');
    await expect(idle.locator(".zzz span")).toHaveCount(3);
    await expect(idle.locator(".bubble")).toHaveCount(0);

    const offline = page.locator('.station[data-id="agent-o1"]');
    await expect(offline.locator(".bubble")).toHaveCount(0);
    await expect(offline.locator(".zzz")).toHaveCount(0);
    expect(await offline.locator(".pxav").evaluate(el => getComputedStyle(el).filter))
      .toContain("grayscale");
    expect(await offline.locator(".plate b").evaluate(el => getComputedStyle(el).color))
      .toBe("rgb(152, 161, 182)");

    const unknown = page.locator('.station[data-id="agent-u1"]');
    await expect(unknown).toHaveAttribute("data-state", "unknown");
    await expect(unknown.locator(".bubble")).toHaveCount(0);
    await expect(unknown.locator(".dot")).toHaveCount(1);
    await expect(unknown.locator(".wf-question")).toHaveText("?");
    expect(await unknown.locator(".pxav").evaluate(el => getComputedStyle(el).filter))
      .not.toContain("grayscale");
  });

  test("neon stations show 'ON TASK' only when history contains the current task", async ({page}) => {
    await openNeon(page);

    const working = page.locator('.station[data-id="agent-w1"] .ontask');
    await expect(working).toHaveCount(1);
    await expect(working).toHaveText(/ON TASK [12]m/);

    // No history row for task-w2: the elapsed time is omitted, not invented.
    await expect(page.locator('.station[data-id="agent-w2"] .ontask')).toHaveCount(0);
    // No current task: no task-time text either.
    await expect(page.locator('.station[data-id="agent-i1"] .ontask')).toHaveCount(0);
  });

  test("nameplate shows the two-word role from description and the honest fallback",
    async ({page}) => {
      const base = snapshot();
      const agents = base.agents.map(agent => {
        if (agent.id === "agent-w1") {
          return {...agent, description: "Ops Analyst -- example agent (seeded demo data)"};
        }
        if (agent.id === "agent-w2") {
          return {...agent, description: "Platform Engineer : builds pipelines"};
        }
        if (agent.id === "agent-w3") {
          return {...agent, description: "Lead Data Science Engineer - longer clause"};
        }
        return agent;
      });
      await stub(page, {...base, agents});
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      const roleOf = (id: string) => page.locator(`.station[data-id="${id}"] .plate .role`);
      await expect(roleOf("agent-w1")).toHaveText("OPS ANALYST");
      await expect(roleOf("agent-w2")).toHaveText("PLATFORM ENGINEER");
      // More than two words are capped at two; the rest of the clause is dropped.
      await expect(roleOf("agent-w3")).toHaveText("LEAD DATA");
      // Null descriptions fall back to the role rule (never invented).
      await expect(roleOf("agent-nexus")).toHaveText("COORDINATOR");
      await expect(roleOf("agent-i1")).toHaveText("AGENT");
      expect(await roleOf("agent-w1").evaluate(el => getComputedStyle(el).color))
        .toBe("rgb(162, 184, 214)");
      expect(await page.locator('.station[data-id="agent-w1"]').getAttribute("aria-label"))
        .toContain("Ops Analyst");
    });

  test("nameplate status row shows progress bars, PROGRESS UNKNOWN, COMPLETE and state labels",
    async ({page}) => {
      const base = snapshot();
      const agents = base.agents.map(agent => {
        if (agent.id === "agent-i2") {
          return {...agent, current_task: {id: "task-c", title: "Done task",
            status: "completed", progress: 100, summary: null}};
        }
        if (agent.id === "agent-w3") {
          return {...agent, current_task: {id: "task-d", title: "Done run task",
            status: "done", progress: null, summary: null}};
        }
        return agent;
      });
      await stub(page, {...base, agents});
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      const plateOf = (id: string) => page.locator(`.station[data-id="${id}"] .plate`);
      // Working with self-reported progress: bar filled to 40% plus percentage text.
      const working = plateOf("agent-w1");
      await expect(working.locator(".sbar i")).toHaveCount(1);
      expect(await working.locator(".sbar i").evaluate(el => (el as HTMLElement).style.width))
        .toBe("40%");
      await expect(working.locator(".stext")).toHaveText("40%");
      // Working without progress: striped indeterminate bar + PROGRESS UNKNOWN, no 0%.
      const unknownProgress = plateOf("agent-nexus");
      await expect(unknownProgress.locator(".sbar.indet")).toHaveCount(1);
      await expect(unknownProgress.locator(".stext")).toHaveText("PROGRESS UNKNOWN");
      await expect(unknownProgress).not.toContainText("0%");
      // Completed task wins over the working/idle label, whether reported completed or done.
      await expect(plateOf("agent-i2").locator(".stext")).toHaveText("COMPLETE");
      await expect(plateOf("agent-w3").locator(".stext")).toHaveText("COMPLETE");
      await expect(plateOf("agent-i1").locator(".stext")).toHaveText("IDLE");
      await expect(plateOf("agent-a1").locator(".stext")).toHaveText("Run failed");
      await expect(plateOf("agent-o1").locator(".stext")).toHaveText("OFFLINE");
      await expect(plateOf("agent-u1").locator(".stext")).toHaveText("UNKNOWN");
    });

  test("indeterminate bar is a full-width hatch with no partial fill, also under reduced motion",
    async ({page}) => {
      await page.setViewportSize({width: 1000, height: 900});
      await stub(page);
      await page.goto(HARNESS);
      const bar = page.locator(".sbar.indet").first();
      await expect(bar).toHaveCount(1);
      const normal = await bar.evaluate(el => {
        const cs = getComputedStyle(el);
        const fill = el.querySelector("i")!;
        const fcs = getComputedStyle(fill);
        return {display: cs.display, image: cs.backgroundImage, width: cs.width,
          fillWidth: fcs.width, fillOpacity: fcs.opacity, fillDisplay: fcs.display};
      });
      expect(normal.display).not.toBe("none");
      expect(normal.image).toContain("repeating-linear-gradient");
      expect(parseFloat(normal.fillWidth)).toBeCloseTo(parseFloat(normal.width), 0);
      expect(parseFloat(normal.fillOpacity)).toBeLessThan(0.5);
      await page.emulateMedia({reducedMotion: "reduce"});
      const reduced = await bar.evaluate(el => {
        const cs = getComputedStyle(el);
        const fill = el.querySelector("i")!;
        return {image: cs.backgroundImage, opacity: cs.opacity,
          fillDisplay: getComputedStyle(fill).display};
      });
      expect(reduced.image).toContain("repeating-linear-gradient");
      expect(reduced.fillDisplay).toBe("none");
      expect(parseFloat(reduced.opacity)).toBeCloseTo(0.45, 2);
    });

  test("dock and comms action labels clear the pixel type floor", async ({page}) => {
    await stub(page);
    await stubChat(page, chatStub([chatItem(1)]));
    await page.goto(HARNESS + "?overview");
    await page.evaluate(() => document.fonts.ready);
    await page.setViewportSize({width: 1280, height: 900});
    await expect(page.locator(".wf-reply")).toBeVisible();
    const labels = page.locator(".comms-dock .cd-line .fromto, .comms-dock .cd-line .stamp, " +
      ".cd-clear, .wf-reply, .wfd-send, .wfd-chip, .wfd-label");
    const sizes = await labels.evaluateAll(nodes => nodes.map(node => ({
      cls: node.className, size: parseFloat(getComputedStyle(node).fontSize)})));
    expect(sizes.length).toBeGreaterThanOrEqual(5);
    for (const item of sizes) expect(item.size, item.cls).toBeGreaterThanOrEqual(9);
  });

  test("workfloor action keys and filter counts clear 9px at mobile and 10px on desktop",
    async ({page}) => {
      await stub(page);
      await stubChat(page, chatStub([chatItem(1)]));
      await page.goto(HARNESS + "?overview");
      await page.evaluate(() => document.fonts.ready);
      for (const [width, floor] of [[1280, 10], [390, 9]] as const) {
        await page.setViewportSize({width, height: 900});
        await expect(page.locator(".wf-reply")).toBeVisible();
        const sizes = await page.locator(".hud .fbtn, .hud .fbtn .n, .wf-console-dock .wf-reply, " +
          ".wf-console-dock .wfd-send, .wf-console-dock .cd-clear")
          .evaluateAll(nodes => nodes.map(node => ({cls: node.className,
            size: parseFloat(getComputedStyle(node).fontSize)})));
        expect(sizes.length).toBeGreaterThanOrEqual(5);
        for (const item of sizes) expect(item.size, `${item.cls} at ${width}`).toBeGreaterThanOrEqual(floor);
      }
    });

  test("workfloor.css does not restyle dock and comms components owned by workfloor-chat.css",
    async ({page}) => {
      const css = readFileSync(resolve("src/workfloor.css"), "utf8");
      for (const pattern of [/\.cd-line\s*\{[^}]*font:/, /\.fromto\s*\{[^}]*font:/,
        /\.wf-dock-composer\s*\{[^}]*padding:/, /\.wf-reply\s*\{[^}]*min-height:/]) {
        expect(css, String(pattern)).not.toMatch(pattern);
      }
      await stub(page);
      await stubChat(page, chatStub([chatItem(1)]));
      await page.goto(HARNESS + "?overview");
      await expect(page.locator(".wf-reply")).toBeVisible();
      for (const [width, height] of [[1280, 900], [390, 844]] as const) {
        await page.setViewportSize({width, height});
        const metrics = await page.evaluate(() => {
          const reply = document.querySelector(".wf-reply")!;
          const line = document.querySelector(".comms-dock .cd-line")!;
          const composer = document.querySelector(".wf-dock-composer")!;
          return {reply: getComputedStyle(reply).minHeight,
            lineFont: getComputedStyle(line).fontSize,
            composerPadding: getComputedStyle(composer).padding};
        });
        expect(metrics.reply).toBe(width < 530 ? "44px" : "29px");
        expect(metrics.lineFont).toBe("14px");
        expect(metrics.composerPadding).toBe("0px");
      }
    });

  test("thirteen-agent floor keeps every role label and runtime badge readable", async ({page}) => {
    const agents = studioAgents().map(agent => agent.id === "agent-a2"
      ? {...agent, description: "Release Manager for the platform"} : agent);
    agents.push(studioAgent({id: "agent-x1", display_name: "Milo", zone: "Build",
      base_color_token: "blue", status: "active", presence: "online", run_id: "run-x",
      run_status: "running", current_task: {id: "task-x", title: "Ship the release",
        status: "running", progress: null, summary: null}}));
    await page.setViewportSize({width: 1440, height: 900});
    await stub(page, {...snapshot(), agents});
    await page.goto(HARNESS);
    await expect(page.locator(".station")).toHaveCount(13);
    const clipped = await page.evaluate(() => {
      const rows = [...document.querySelectorAll(".station .plate")].map(plate => {
        const role = plate.querySelector(".role")!;
        const badge = plate.querySelector(".wf-runtime-badge")!;
        return {
          id: plate.closest(".station")!.getAttribute("data-id"),
          roleText: role.textContent, roleOverflow: role.scrollWidth - role.clientWidth,
          badgeText: badge.textContent, badgeOverflow: badge.scrollWidth - badge.clientWidth,
          whiteSpace: getComputedStyle(role).whiteSpace,
        };
      });
      return rows;
    });
    expect(clipped).toHaveLength(13);
    for (const row of clipped) {
      expect(row.roleOverflow, `${row.id} role ${row.roleText}`).toBeLessThanOrEqual(1);
      expect(row.badgeOverflow, `${row.id} badge ${row.badgeText}`).toBeLessThanOrEqual(1);
    }
    expect(clipped.find(row => row.id === "agent-a2")!.roleText).toBe("RELEASE MANAGER");
  });

  test("floor bottom padding lets the last station row scroll clear of the dock", async ({page}) => {
    await page.setViewportSize({width: 1440, height: 900});
    await stub(page);
    await page.goto(HARNESS);
    const padding = await page.locator(".wf-center").evaluate(el => getComputedStyle(el).paddingBottom);
    expect(parseFloat(padding)).toBeGreaterThanOrEqual(140);
    await page.evaluate(() => {
      const scroller = document.querySelector(".workfloor")!;
      scroller.scrollTop = scroller.scrollHeight;
    });
    const overlap = await page.evaluate(() => {
      const dock = document.querySelector(".wf-console-dock")!.getBoundingClientRect();
      return [...document.querySelectorAll(".station .stage")].map(stage => {
        const box = stage.getBoundingClientRect();
        return {bottom: box.bottom, dockTop: dock.top};
      }).filter(row => row.bottom > row.dockTop + 1).length;
    });
    expect(overlap).toBe(0);
  });

  test("ON TASK uses the earliest history row for the current task_id and omits unknown starts",
    async ({page}) => {
      const now = Math.floor(Date.now() / 1000);
      const rows = [
        {agent_id: "agent-w1", state: "working", reason: "run_running", run_id: "run-x",
          run_status: "running", presence: "online", task_id: "task-w1", progress: 40,
          observed_at: now - 120},
        {agent_id: "agent-w1", state: "working", reason: "run_running", run_id: "run-x",
          run_status: "running", presence: "online", task_id: "task-w1", progress: 30,
          observed_at: now - 4322},
        {agent_id: "agent-w2", state: "working", reason: "run_running", run_id: "run-x",
          run_status: "running", presence: "online", task_id: "task-old", progress: 10,
          observed_at: now - 600},
      ];
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await page.route(HISTORY_ROUTE, (route: Route) => route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({data: {
          project_id: "proj-1", generated_at: now, states: rows,
        }}),
      }));
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      await expect(page.locator('.station[data-id="agent-w1"] .ontask'))
        .toContainText("ON TASK 1h 12m");
      // A history row for another task_id does not start the current task.
      await expect(page.locator('.station[data-id="agent-w2"] .ontask')).toHaveCount(0);
    });

  test("neon never overflows the document or its rooms at desktop or phone width",
    async ({page}) => {
      await openNeon(page);
      await page.evaluate(async () => { await document.fonts?.ready; });

      for (const width of [1280, 900, 390]) {
        await page.setViewportSize({width, height: 900});
        await expect(page.locator(".wf-neon")).toBeVisible();
        const overflow = await page.evaluate(() =>
          document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `document overflow at ${width}`).toBeLessThanOrEqual(0);
        const roomRight = await page.locator(".room").evaluateAll(rooms =>
          Math.max(...rooms.map(room => room.getBoundingClientRect().right)));
        expect(roomRight, `room right edge at ${width}`).toBeLessThanOrEqual(width + 1);
        await expect(page.locator(".station .pxav")).toHaveCount(12);
      }
    });

  test("neon reduced motion turns every new animation off, including pseudo-elements",
    async ({page}) => {
      await page.emulateMedia({reducedMotion: "reduce"});
      await openNeon(page);

      for (const selector of [".wf-neon .live i", '.station[data-id="agent-i1"] .zzz span',
        '.station[data-id="agent-a2"] .bangpx', ".station .stage"]) {
        const el = page.locator(selector).first();
        await expect(el).toBeAttached();
        expect(await el.evaluate(node => getComputedStyle(node).animationName),
          `${selector} animation`).toBe("none");
      }
      const stageGlow = await page.locator(".station .stage").first()
        .evaluate(el => getComputedStyle(el, "::after").animationName);
      expect(stageGlow).toBe("none");
    });

  test("neon error keeps the HUD without a theme toggle, and refresh recovers", async ({page}) => {
    await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
      status: 500, contentType: "application/json",
      body: JSON.stringify({error: {message: "boom"}}),
    }));
    await page.goto(HARNESS);

    const alert = page.locator(".workfloor .wf-error");
    await expect(alert).toBeVisible();
    await expect(alert).toHaveAttribute("role", "alert");
    await expect(alert).toContainText("boom");
    await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");
    await expect(page.locator(".station")).toHaveCount(0);
    await expect(page.locator(".wf-neon .live")).toHaveAttribute("data-on", "false");
    await expect(page.locator(".wf-theme")).toHaveCount(0);

    await page.unroute(STUDIO_ROUTE);
    await stub(page);
    await alert.getByRole("button", {name: "Retry"}).click();
    await expect(page.locator(".station")).toHaveCount(12);
  });

  test("neon empty roster shows the empty state without a theme toggle", async ({page}) => {
    const empty = {
      ...snapshot(), agents: [],
      counts: {agents: 0, online_agents: 0, active_runs: 0, assignments: 0, tasks_by_status: {}},
    };
    await stub(page, empty);
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor .wf-empty")).toBeVisible();
    await expect(page.locator(".station")).toHaveCount(0);
    await expect(page.locator(".wf-theme")).toHaveCount(0);
    await expect(page.locator(".wf-neon .filters")).toHaveCount(0);
  });

  /* -------------------------------------------------------------------------------------
   * Messaging integration (wave 2): right-click menu, composer, quick bubbles, courier
   * packet and the comms history bar wired into Workfloor.tsx.
   * ----------------------------------------------------------------------------------- */

  type FxWindow = {__wfFxSeen?: string[]};

  async function watchStationFx(page: Page) {
    await page.evaluate(() => {
      const w = window as unknown as FxWindow;
      const seen: string[] = [];
      w.__wfFxSeen = seen;
      const observer = new MutationObserver(() => {
        document.querySelectorAll(".station").forEach(station => {
          const id = station.getAttribute("data-id") ?? "";
          for (const cls of ["fx-send", "fx-flash", "fx-incoming"]) {
            if (station.classList.contains(cls)) seen.push(`${id}:${cls}`);
          }
        });
      });
      const map = document.querySelector(".map");
      if (map) observer.observe(map, {subtree: true, attributes: true, attributeFilter: ["class"]});
    });
  }

  async function seenStationFx(page: Page): Promise<string[]> {
    return page.evaluate(() => Array.from(new Set(
      (window as unknown as FxWindow).__wfFxSeen ?? [])));
  }

  test("right-click opens the station menu and SEND MESSAGE posts {to, text} with a YOU bubble and dock line",
    async ({page}) => {
      const state = chatStub();
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);
      await expect(page.getByTestId("wf-comms-bar")).toBeVisible();

      const station = page.locator('.station[data-id="agent-w1"]');
      await station.click({button: "right"});
      const menu = page.getByRole("menu", {name: "Actions for Ada"});
      await expect(menu).toBeVisible();
      await expect(menu.locator('[data-act="message"]')).toContainText("SEND MESSAGE");
      await expect(page.getByTestId("wf-station-menu")).toBeVisible();
      await menu.locator('[data-act="message"]').click();
      await expect(page.getByTestId("wf-station-menu")).toHaveCount(0);

      const composer = page.getByTestId("wf-chat-composer");
      await expect(composer).toBeVisible();
      await expect(composer).toHaveAttribute("aria-label", "Message Ada");
      expect(await composer.evaluate(el => !!el.closest(".map"))).toBe(true);
      // Anchored near the station inside the map (above its station).
      const composerBox = await composer.boundingBox();
      const stationBox = await station.boundingBox();
      expect(composerBox).not.toBeNull();
      expect(stationBox).not.toBeNull();
      expect(composerBox!.y).toBeLessThan(stationBox!.y);
      expect(composerBox!.x).toBeGreaterThanOrEqual(stationBox!.x - 120);

      const input = composer.getByLabel("Message text");
      await expect(input).toBeFocused();
      await input.fill("  Check the token rotation  ");
      await input.press("Enter");

      await expect(composer).toHaveCount(0);
      await expect.poll(() => state.posts.length, {timeout: 5000}).toBe(1);
      // Text is normalised to one trimmed line before it is posted.
      expect(state.posts[0]).toEqual({to: "agent-w1", text: "Check the token rotation"});

      const bubble = page.locator(".fx-inc.you");
      await expect(bubble).toHaveCount(1);
      await expect(bubble).toContainText("YOU -> ADA");
      await expect(bubble).toContainText("Check the token rotation");
      expect(await bubble.evaluate(el => !!el.closest(".wf-fx-layer"))).toBe(true);
      expect(await bubble.evaluate(el => getComputedStyle(el).borderTopColor))
        .toBe("rgb(242, 204, 143)");

      const line = page.locator(".comms-dock .cd-line");
      await expect(line).toHaveCount(1);
      await expect(line.locator(".fromto")).toContainText("YOU");
      await expect(line.locator(".fromto")).toContainText("ADA");
      await expect(line.locator(".msg")).toContainText("Check the token rotation");
      await expect(page.locator(".comms-dock")).toHaveClass(/flash/);
      await expect(page.locator(".station.fx-incoming")).toHaveCount(1);

      // The next poll replays the sent item id: it must not duplicate the line or the bubble.
      state.polls.push([chatItem(901, {id: "wfmsg-post-1", kind: "operator", from: "operator",
        to: "agent-w1", text: "Check the token rotation"})]);
      await page.waitForTimeout(900);
      await expect(line).toHaveCount(1);
      await expect(bubble).toHaveCount(1);
    });

  test("a failed send keeps the composer open with the text and shows the inline error",
    async ({page}) => {
      const state = chatStub();
      state.postStatus = 500;
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      await page.locator('.station[data-id="agent-w1"]').click({button: "right"});
      await page.getByRole("menu", {name: "Actions for Ada"}).locator('[data-act="message"]').click();
      const composer = page.getByTestId("wf-chat-composer");
      const input = composer.getByLabel("Message text");
      await input.fill("Will fail");
      await input.press("Enter");

      const alert = composer.getByRole("alert");
      await expect(alert).toBeVisible();
      await expect(alert).toContainText("500");
      await expect(input).toHaveValue("Will fail");
      await expect(composer.locator(".csend")).toBeEnabled();
      await expect(page.locator(".comms-dock .cd-line")).toHaveCount(0);
      await expect(page.locator(".fx-inc")).toHaveCount(0);
    });

  /* -------------------------------------------------------------------------------------
   * Persistent dock composer: always-visible floor composer with @ mentions.
   * ----------------------------------------------------------------------------------- */

  test("the dock composer is visible with the ready floor, gates empty drafts and sends floor messages to to:null",
    async ({page}) => {
      const state = chatStub();
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      const composer = page.getByTestId("wf-dock-composer");
      await expect(composer).toBeVisible();
      await expect(composer).toHaveAttribute("role", "group");
      await expect(composer).toHaveAttribute("aria-label", "Workfloor message composer");
      // It sits in the Workfloor wrap right after the comms bar, no right-click needed.
      const order = await page.evaluate(() => {
        const bar = document.querySelector('[data-testid="wf-comms-bar"]')!;
        const dock = document.querySelector('[data-testid="wf-dock-composer"]')!;
        return {
          afterBar: !!(bar.compareDocumentPosition(dock) & Node.DOCUMENT_POSITION_FOLLOWING),
          sameWrap: bar.parentElement === dock.parentElement,
          inNeon: !!dock.closest(".wf-neon"),
        };
      });
      expect(order).toEqual({afterBar: true, sameWrap: true, inNeon: true});

      const input = composer.getByLabel("Workfloor message");
      const send = composer.locator(".wfd-send");
      await expect(input).toHaveAttribute("maxlength", "280");
      await expect(input).toHaveAttribute("placeholder", /@/);
      await expect(send).toHaveText("SEND");
      await expect(send).toBeDisabled();

      // Empty and whitespace-only drafts keep SEND disabled; Enter does nothing.
      await input.fill("   ");
      await expect(send).toBeDisabled();
      await input.press("Enter");
      await expect.poll(() => state.posts.length).toBe(0);

      await input.fill("  All hands stand-up  ");
      await expect(send).toBeEnabled();
      await input.press("Enter");

      await expect.poll(() => state.posts.length, {timeout: 5000}).toBe(1);
      // No mentions: to is null (floor message) and the empty mentions array is omitted.
      expect(state.posts[0]).toEqual({to: null, text: "All hands stand-up"});
      await expect(input).toHaveValue("");
      await expect(send).toBeDisabled();

      const line = page.locator(".comms-dock .cd-line");
      await expect(line).toHaveCount(1);
      await expect(line.locator(".fromto")).toContainText("YOU");
      await expect(line.locator(".fromto")).toContainText("FLOOR");
      await expect(line.locator(".fromto .arr")).toHaveCount(1);
      await expect(line.locator(".msg")).toContainText("All hands stand-up");
      await expect(line.locator(".mentions")).toHaveCount(0);
      // A floor message never pops a station bubble.
      await expect(page.locator(".fx-inc")).toHaveCount(0);
      await expect(page.locator(".station.fx-incoming")).toHaveCount(0);
    });

  test("@ opens mention options; selecting agents adds removable chips and sends to the first mention",
    async ({page}) => {
      const state = chatStub();
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      const composer = page.getByTestId("wf-dock-composer");
      const input = composer.getByLabel("Workfloor message");
      const send = composer.locator(".wfd-send");
      const chips = composer.getByTestId("wf-dock-mention-chip");
      const listbox = page.getByRole("listbox", {name: "Agent mentions"});

      // Typing @ opens the option list from the mention-options route; Enter selects
      // instead of sending while the list is open.
      await input.fill("@ad");
      await expect(listbox).toBeVisible();
      await expect(listbox.getByRole("option")).toHaveCount(1);
      await expect(listbox.getByRole("option")).toContainText("Ada");
      await input.press("Enter");
      await expect(listbox).toHaveCount(0);
      expect(state.posts.length).toBe(0);
      await expect(input).toHaveValue("");
      await expect(chips).toHaveCount(1);
      await expect(chips.first()).toContainText("@Ada");
      await expect(chips.first()).toContainText("×");
      expect(await chips.first().evaluate(el =>
        (el as HTMLElement).style.getPropertyValue("--wfd-chip").trim()))
        .toBe("var(--agent-blue)");

      // A second mention is appended in selection order (click path).
      await input.fill("@br");
      await expect(listbox.getByRole("option")).toContainText("Bram");
      await listbox.getByRole("option").first().click();
      await expect(chips).toHaveCount(2);
      await expect(chips.nth(0)).toContainText("@Ada");
      await expect(chips.nth(1)).toContainText("@Bram");

      await input.fill("  Token rotation review  ");
      await expect(send).toBeEnabled();
      await input.press("Enter");

      await expect.poll(() => state.posts.length, {timeout: 5000}).toBe(1);
      expect(state.posts[0]).toEqual({
        to: "agent-w1", text: "Token rotation review", mentions: ["agent-w1", "agent-w2"],
      });
      await expect(input).toHaveValue("");
      await expect(chips).toHaveCount(0);
      await expect(send).toBeDisabled();

      const line = page.locator(".comms-dock .cd-line");
      await expect(line).toHaveCount(1);
      await expect(line.locator(".fromto")).toContainText("YOU");
      await expect(line.locator(".fromto")).toContainText("ADA");
      await expect(line.locator(".mentions .mn")).toHaveCount(2);
      await expect(line.locator(".mentions")).toContainText("@ADA");
      await expect(line.locator(".mentions")).toContainText("@BRAM");
      await expect(line.locator(".msg")).toContainText("Token rotation review");

      const bubble = page.locator(".fx-inc.you");
      await expect(bubble).toHaveCount(1);
      await expect(bubble).toContainText("YOU -> ADA");
      await expect(bubble).toContainText("@Ada @Bram Token rotation review");

      // Removing the first chip promotes the next mention to the message target.
      await input.fill("@ad");
      await expect(listbox.getByRole("option")).toContainText("Ada");
      await input.press("Enter");
      await input.fill("@br");
      await expect(listbox.getByRole("option")).toContainText("Bram");
      await input.press("Enter");
      await expect(chips).toHaveCount(2);
      await composer.getByRole("button", {name: "Remove mention Ada"}).click();
      await expect(chips).toHaveCount(1);
      await expect(chips.first()).toContainText("@Bram");
      await input.fill("Only Bram now");
      await input.press("Enter");

      await expect.poll(() => state.posts.length, {timeout: 5000}).toBe(2);
      expect(state.posts[1]).toEqual({
        to: "agent-w2", text: "Only Bram now", mentions: ["agent-w2"],
      });
      const lastLine = page.locator(".comms-dock .cd-line").last();
      await expect(lastLine.locator(".fromto")).toContainText("YOU");
      await expect(lastLine.locator(".fromto")).toContainText("BRAM");
      await expect(lastLine.locator(".mentions")).toContainText("@BRAM");
      await expect(lastLine.locator(".mentions .mn")).toHaveCount(1);
    });

  test("a failed dock send keeps the draft and chips with an inline error and can retry",
    async ({page}) => {
      const state = chatStub();
      state.postStatus = 500;
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      const composer = page.getByTestId("wf-dock-composer");
      const input = composer.getByLabel("Workfloor message");
      const chips = composer.getByTestId("wf-dock-mention-chip");
      const listbox = page.getByRole("listbox", {name: "Agent mentions"});

      await input.fill("@ad");
      await expect(listbox.getByRole("option")).toContainText("Ada");
      await listbox.getByRole("option").first().click();
      await expect(chips).toHaveCount(1);
      await input.fill("Will fail");
      await input.press("Enter");

      const alert = composer.getByRole("alert");
      await expect(alert).toBeVisible();
      await expect(alert).toContainText("500");
      await expect(input).toHaveValue("Will fail");
      await expect(chips).toHaveCount(1);
      await expect(chips.first()).toContainText("@Ada");
      await expect(composer.locator(".wfd-send")).toBeEnabled();
      await expect(page.locator(".comms-dock .cd-line")).toHaveCount(0);
      await expect(page.locator(".fx-inc")).toHaveCount(0);
      expect(state.posts.length).toBe(0);

      // Retrying with the kept draft and chip succeeds and clears both.
      state.postStatus = 200;
      await input.press("Enter");
      await expect.poll(() => state.posts.length, {timeout: 5000}).toBe(1);
      expect(state.posts[0]).toEqual({
        to: "agent-w1", text: "Will fail", mentions: ["agent-w1"],
      });
      await expect(input).toHaveValue("");
      await expect(chips).toHaveCount(0);
      await expect(composer.getByRole("alert")).toHaveCount(0);
      await expect(page.locator(".comms-dock .cd-line")).toHaveCount(1);
      await expect(page.locator(".fx-inc.you")).toHaveCount(1);
    });

  test("dock send with a mention flies an operator packet from the composer then lands the bubble and dock line",
    async ({page}) => {
      const state = chatStub();
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      const composer = page.getByTestId("wf-dock-composer");
      const input = composer.getByLabel("Workfloor message");
      const send = composer.locator(".wfd-send");
      await input.fill("@ad");
      const listbox = page.getByRole("listbox", {name: "Agent mentions"});
      await expect(listbox.getByRole("option")).toContainText("Ada");
      await input.press("Enter");
      await expect(composer.getByTestId("wf-dock-mention-chip")).toHaveCount(1);
      await input.fill("Flight test");
      await send.click();

      const packet = page.locator('.wf-fx-layer .fx-packet[data-packet-kind="operator"]');
      await expect(packet).toBeVisible({timeout: 5000});
      await expect(packet).toHaveAttribute("aria-hidden", "true");
      await expect(packet.locator(".pkv")).toHaveText("YOU → ADA");
      // While the operator packet is still in flight the dock line and bubble wait for landing.
      const early = await page.evaluate(() => ({
        packet: !!document.querySelector('.wf-fx-layer .fx-packet[data-packet-kind="operator"]'),
        lines: document.querySelectorAll(".comms-dock .cd-line").length,
        bubbles: document.querySelectorAll(".fx-inc").length,
      }));
      // While the operator packet is still in flight the dock line and bubble wait for landing.
      expect(early.packet, "operator packet should be in flight after SEND").toBe(true);
      expect(early.lines, "dock line lands with the operator packet").toBe(0);
      expect(early.bubbles, "YOU bubble lands with the operator packet").toBe(0);

      await expect(page.locator(".comms-dock .cd-line")).toHaveCount(1, {timeout: 5000});
      await expect(page.locator(".fx-packet")).toHaveCount(0);
      const bubble = page.locator(".fx-inc.you");
      await expect(bubble).toHaveCount(1);
      await expect(bubble).toContainText("YOU -> ADA");
      await expect(bubble).toContainText("Flight test");
      const line = page.locator(".comms-dock .cd-line").first();
      await expect(line).toHaveClass(/latest/);
      await expect(line.locator(".fromto")).toContainText("YOU");
      await expect(line.locator(".fromto")).toContainText("ADA");
      await expect(line.locator(".msg")).toContainText("Flight test");
      await expect(input).toHaveValue("");
      await expect(composer.getByTestId("wf-dock-mention-chip")).toHaveCount(0);
    });

  test("reduced motion skips the operator packet and lands the bubble and dock line immediately",
    async ({page}) => {
      const state = chatStub();
      await page.emulateMedia({reducedMotion: "reduce"});
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      const composer = page.getByTestId("wf-dock-composer");
      const input = composer.getByLabel("Workfloor message");
      await input.fill("@ad");
      const listbox = page.getByRole("listbox", {name: "Agent mentions"});
      await expect(listbox.getByRole("option")).toContainText("Ada");
      await input.press("Enter");
      await expect(composer.getByTestId("wf-dock-mention-chip")).toHaveCount(1);
      await input.fill("No motion");
      await page.evaluate(() => {
        (window as unknown as {__opPacketSeen?: boolean}).__opPacketSeen = false;
        const observer = new MutationObserver(() => {
          if (document.querySelector('.fx-packet[data-packet-kind="operator"]')) {
            (window as unknown as {__opPacketSeen?: boolean}).__opPacketSeen = true;
          }
        });
        observer.observe(document.body, {childList: true, subtree: true, attributes: true});
      });
      const started = Date.now();
      await composer.locator(".wfd-send").click();

      // The flight is 600ms: a reduced-motion landing must arrive well before that and never
      // create an operator packet at any point.
      await expect(page.locator(".comms-dock .cd-line")).toHaveCount(1, {timeout: 480});
      const elapsed = Date.now() - started;
      expect(elapsed, "reduced motion lands immediately").toBeLessThan(520);
      expect(await page.evaluate(
        () => (window as unknown as {__opPacketSeen?: boolean}).__opPacketSeen)).toBe(false);
      await expect(page.locator(".fx-inc.you")).toHaveCount(1);
      await expect(page.locator(".fx-packet")).toHaveCount(0);
    });

  test("rapid back-to-back operator sends flush the first pending landing instead of losing it",
    async ({page}) => {
      const state = chatStub();
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      // Prepare a dock send to Ada (queued, not sent yet).
      const dock = page.getByTestId("wf-dock-composer");
      const dockInput = dock.getByLabel("Workfloor message");
      const listbox = page.getByRole("listbox", {name: "Agent mentions"});
      await dockInput.fill("@ad");
      await expect(listbox.getByRole("option")).toContainText("Ada");
      await dockInput.press("Enter");
      await expect(dock.getByTestId("wf-dock-mention-chip")).toHaveCount(1);
      await dockInput.fill("Second dock message");

      // Prepare a right-click station send to Ada.
      await page.locator('.station[data-id="agent-w1"]').click({button: "right"});
      await page.getByRole("menu", {name: "Actions for Ada"}).locator('[data-act="message"]').click();
      const composer = page.getByTestId("wf-chat-composer");
      await expect(composer).toBeVisible();
      await composer.getByLabel("Message text").fill("First station message");

      // Fire both sends in the same tick: both packets try to fly within 600ms of each other.
      await page.evaluate(() => {
        (document.querySelector('[data-testid="wf-chat-composer"] .csend') as HTMLElement | null)?.click();
        (document.querySelector('[data-testid="wf-dock-composer"] .wfd-send') as HTMLElement | null)?.click();
      });
      await expect.poll(() => state.posts.length, {timeout: 5000}).toBe(2);
      await expect(page.locator(".comms-dock .cd-line")).toHaveCount(2, {timeout: 5000});
      await expect(page.locator(".comms-dock")).toContainText("First station message");
      await expect(page.locator(".comms-dock")).toContainText("Second dock message");
      await expect(page.locator(".fx-inc.you")).toHaveCount(2, {timeout: 5000});
      await expect(page.locator(".fx-inc.you").filter({hasText: "First station message"})).toHaveCount(1);
      await expect(page.locator(".fx-inc.you").filter({hasText: "Second dock message"})).toHaveCount(1);
      await expect(page.locator(".fx-packet")).toHaveCount(0, {timeout: 5000});
    });

  test("dock composer stays compact and overflow-free with chips at desktop and phone widths",
    async ({page}) => {
      const state = chatStub();
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      const composer = page.getByTestId("wf-dock-composer");
      const input = composer.getByLabel("Workfloor message");
      await input.fill("@ad");
      const listbox = page.getByRole("listbox", {name: "Agent mentions"});
      await expect(listbox.getByRole("option")).toContainText("Ada");
      await input.press("Enter");
      await expect(composer.getByTestId("wf-dock-mention-chip")).toHaveCount(1);

      for (const [width, height] of [[1280, 900], [390, 844]] as const) {
        await page.setViewportSize({width, height});
        await expect(composer).toBeVisible();
        const overflow = await page.evaluate(() =>
          document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `document overflow at ${width}`).toBeLessThanOrEqual(0);
        const box = await composer.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x, `composer left at ${width}`).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width, `composer right at ${width}`).toBeLessThanOrEqual(width + 1);
        const inputBox = await input.boundingBox();
        const sendBox = await composer.locator(".wfd-send").boundingBox();
        expect(inputBox).not.toBeNull();
        expect(sendBox).not.toBeNull();
        // SEND stays beside the text field in one compact row.
        expect(sendBox!.x).toBeGreaterThanOrEqual(inputBox!.x + inputBox!.width - 1);
        expect(Math.abs(sendBox!.y - inputBox!.y)).toBeLessThanOrEqual(2);
      }
    });

  test("the dock composer + menu uploads image/file/clip chips and sends an attachment-only payload",
    async ({page}) => {
      const state = chatStub();
      const uploads = uploadStub();
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await stubUploads(page, uploads);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      const composer = page.getByTestId("wf-dock-composer");
      const send = composer.locator(".wfd-send");
      const add = composer.locator(".composer-add");
      await expect(add).toBeVisible();
      await add.click();
      const items = composer.locator(".composer-attach-menu [role=menuitem]");
      await expect(items).toHaveCount(3);
      await expect(items.nth(0)).toContainText("Image");
      await expect(items.nth(1)).toContainText("Clip");
      await expect(items.nth(2)).toContainText("File");
      await page.keyboard.press("Escape");
      await expect(composer.locator(".composer-attach-menu")).toHaveCount(0);

      await composer.locator('input[aria-label="Attach image"]').setInputFiles({
        name: "shot.png", mimeType: "image/png", buffer: PNG});
      await expect(composer.getByTestId("chat-image-pending")).toHaveCount(1);
      await composer.locator('input[aria-label="Attach file"]').setInputFiles({
        name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello\n")});
      await expect(composer.getByTestId("chat-file-pending")).toHaveCount(1);
      await composer.locator('input[aria-label="Attach clip"]').setInputFiles({
        name: "clip.wav", mimeType: "audio/wav", buffer: Buffer.from("RIFF0000WAVEfmt ")});
      await expect(composer.getByTestId("chat-media-pending")).toHaveCount(1);

      // Attachment-only drafts are sendable; empty text is allowed with attachments.
      await expect(send).toBeEnabled();
      await expect(composer.getByLabel("Workfloor message")).toHaveValue("");
      await send.click();

      await expect.poll(() => state.posts.length, {timeout: 5000}).toBe(1);
      expect(state.posts[0]).toEqual({
        to: null, text: "",
        attachments: [
          {kind: "image", image_id: "chat_image_test0001", alt: "shot.png"},
          {kind: "file", file_id: "chat_file_test0001", alt: "notes.txt"},
          {kind: "media", media_id: "chat_media_test0001", alt: "clip.wav"},
        ],
      });
      await expect(composer.getByTestId("chat-image-pending")).toHaveCount(0);
      await expect(composer.getByTestId("chat-file-pending")).toHaveCount(0);
      await expect(composer.getByTestId("chat-media-pending")).toHaveCount(0);
      await expect(send).toBeDisabled();

      const line = page.locator(".comms-dock .cd-line");
      await expect(line).toHaveCount(1);
      await expect(line.locator(".msg")).toContainText("(attachment)");
      await expect(line.getByTestId("chat-image")).toHaveCount(1);
      await expect(line.getByTestId("chat-file")).toHaveCount(1);
      await expect(line.getByTestId("chat-media")).toHaveCount(1);
      await expect(line.getByTestId("chat-file")).toContainText("notes.txt");
      await expect(line.getByTestId("chat-file").getByRole("link"))
        .toHaveAttribute("href", "/v1/chat-files/chat_file_test0001");
    });

  test("right-click composer uploads attachments, removes a chip, sends attachment-only and renders in bubble and dock",
    async ({page}) => {
      const state = chatStub();
      const uploads = uploadStub();
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await stubUploads(page, uploads);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      await page.locator('.station[data-id="agent-w1"]').click({button: "right"});
      await page.getByRole("menu", {name: "Actions for Ada"}).locator('[data-act="message"]').click();
      const composer = page.getByTestId("wf-chat-composer");
      await expect(composer).toBeVisible();
      const add = composer.locator(".composer-add");
      await expect(add).toBeVisible();
      await add.click();
      const items = composer.locator(".composer-attach-menu [role=menuitem]");
      await expect(items).toHaveCount(3);
      await expect(items.nth(0)).toContainText("Image");
      await expect(items.nth(1)).toContainText("Clip");
      await expect(items.nth(2)).toContainText("File");
      // Escape closes the menu first, not the honey bubble.
      await page.keyboard.press("Escape");
      await expect(composer.locator(".composer-attach-menu")).toHaveCount(0);
      await expect(composer).toBeVisible();

      await composer.locator('input[aria-label="Attach image"]').setInputFiles({
        name: "shot.png", mimeType: "image/png", buffer: PNG});
      await expect(composer.getByTestId("chat-image-pending")).toHaveCount(1);
      await composer.locator('input[aria-label="Attach file"]').setInputFiles({
        name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello\n")});
      await expect(composer.getByTestId("chat-file-pending")).toHaveCount(1);
      await composer.getByRole("button", {name: "Remove attached file notes.txt"}).click();
      await expect(composer.getByTestId("chat-file-pending")).toHaveCount(0);
      await expect(composer.getByTestId("chat-image-pending")).toHaveCount(1);

      const input = composer.getByLabel("Message text");
      await expect(composer.locator(".csend")).toBeEnabled();
      await input.press("Enter");

      await expect.poll(() => state.posts.length, {timeout: 5000}).toBe(1);
      expect(state.posts[0]).toEqual({
        to: "agent-w1", text: "",
        attachments: [{kind: "image", image_id: "chat_image_test0001", alt: "shot.png"}],
      });
      await expect(composer).toHaveCount(0);
      const bubble = page.locator(".fx-inc.you");
      await expect(bubble).toHaveCount(1);
      await expect(bubble).toContainText("YOU -> ADA");
      await expect(bubble.getByTestId("chat-image")).toHaveCount(1);
      const line = page.locator(".comms-dock .cd-line");
      await expect(line).toHaveCount(1);
      await expect(line.getByTestId("chat-image")).toHaveCount(1);
      await expect(line.getByTestId("chat-image")).toBeVisible();
    });

  test("mixed text + mention + attachment posts mentions and attachments and shows both in the dock",
    async ({page}) => {
      const state = chatStub();
      const uploads = uploadStub();
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await stubUploads(page, uploads);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      const composer = page.getByTestId("wf-dock-composer");
      const input = composer.getByLabel("Workfloor message");
      const send = composer.locator(".wfd-send");
      const listbox = page.getByRole("listbox", {name: "Agent mentions"});

      await composer.locator('input[aria-label="Attach image"]').setInputFiles({
        name: "shot.png", mimeType: "image/png", buffer: PNG});
      await expect(composer.getByTestId("chat-image-pending")).toHaveCount(1);
      await input.fill("@ad");
      await expect(listbox.getByRole("option")).toContainText("Ada");
      await listbox.getByRole("option").first().click();
      await expect(composer.getByTestId("wf-dock-mention-chip")).toHaveCount(1);
      await input.fill("See attached");
      await expect(send).toBeEnabled();
      await input.press("Enter");

      await expect.poll(() => state.posts.length, {timeout: 5000}).toBe(1);
      expect(state.posts[0]).toEqual({
        to: "agent-w1", text: "See attached", mentions: ["agent-w1"],
        attachments: [{kind: "image", image_id: "chat_image_test0001", alt: "shot.png"}],
      });
      const firstLine = page.locator(".comms-dock .cd-line").first();
      await expect(firstLine.locator(".mentions .mn")).toHaveCount(1);
      await expect(firstLine.locator(".mentions")).toContainText("@ADA");
      await expect(firstLine.getByTestId("chat-image")).toHaveCount(1);
      await expect(composer.getByTestId("chat-image-pending")).toHaveCount(0);
      await expect(composer.getByTestId("wf-dock-mention-chip")).toHaveCount(0);

      // Removing a pending chip keeps it out of the next payload.
      await composer.locator('input[aria-label="Attach file"]').setInputFiles({
        name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello\n")});
      await composer.locator('input[aria-label="Attach image"]').setInputFiles({
        name: "second.png", mimeType: "image/png", buffer: PNG});
      await expect(composer.getByTestId("chat-file-pending")).toHaveCount(1);
      await expect(composer.getByTestId("chat-image-pending")).toHaveCount(1);
      await composer.getByRole("button", {name: "Remove attached image second.png"}).click();
      await expect(composer.getByTestId("chat-image-pending")).toHaveCount(0);
      await expect(send).toBeEnabled();
      await send.click();

      await expect.poll(() => state.posts.length, {timeout: 5000}).toBe(2);
      expect(state.posts[1]).toEqual({
        to: null, text: "",
        attachments: [{kind: "file", file_id: "chat_file_test0001", alt: "notes.txt"}],
      });
    });

  test("failed upload and failed send keep the draft and pending attachments for retry in both composers",
    async ({page}) => {
      const state = chatStub();
      const uploads = uploadStub();
      uploads.failImage = true;
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await stubUploads(page, uploads);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      const composer = page.getByTestId("wf-dock-composer");
      const input = composer.getByLabel("Workfloor message");
      const send = composer.locator(".wfd-send");

      await composer.locator('input[aria-label="Attach image"]').setInputFiles({
        name: "shot.png", mimeType: "image/png", buffer: PNG});
      await expect(composer.getByRole("alert")).toContainText("Upload failed");
      await expect(composer.getByTestId("chat-image-pending")).toHaveCount(0);
      await expect(send).toBeDisabled();

      uploads.failImage = false;
      await composer.locator('input[aria-label="Attach image"]').setInputFiles({
        name: "shot.png", mimeType: "image/png", buffer: PNG});
      await expect(composer.getByTestId("chat-image-pending")).toHaveCount(1);
      await expect(composer.getByRole("alert")).toHaveCount(0);
      await input.fill("Retry me");
      state.postStatus = 500;
      await input.press("Enter");
      await expect(composer.getByRole("alert")).toContainText("500");
      await expect(input).toHaveValue("Retry me");
      await expect(composer.getByTestId("chat-image-pending")).toHaveCount(1);
      await expect(send).toBeEnabled();
      expect(state.posts.length).toBe(0);

      state.postStatus = 200;
      await input.press("Enter");
      await expect.poll(() => state.posts.length, {timeout: 5000}).toBe(1);
      expect(state.posts[0]).toEqual({
        to: null, text: "Retry me",
        attachments: [{kind: "image", image_id: "chat_image_test0001", alt: "shot.png"}],
      });
      await expect(input).toHaveValue("");
      await expect(composer.getByTestId("chat-image-pending")).toHaveCount(0);
      await expect(composer.getByRole("alert")).toHaveCount(0);

      // The right-click bubble also keeps its text and pending file when sending fails.
      await page.locator('.station[data-id="agent-w2"]').click({button: "right"});
      await page.getByRole("menu", {name: "Actions for Bram"}).locator('[data-act="message"]').click();
      const dialog = page.getByTestId("wf-chat-composer");
      await dialog.locator('input[aria-label="Attach file"]').setInputFiles({
        name: "plan.txt", mimeType: "text/plain", buffer: Buffer.from("plan\n")});
      await expect(dialog.getByTestId("chat-file-pending")).toHaveCount(1);
      const dialogInput = dialog.getByLabel("Message text");
      await dialogInput.fill("Will fail with file");
      state.postStatus = 500;
      await dialogInput.press("Enter");
      await expect(dialog.getByRole("alert")).toContainText("500");
      await expect(dialogInput).toHaveValue("Will fail with file");
      await expect(dialog.getByTestId("chat-file-pending")).toHaveCount(1);
      await expect(dialog.locator(".csend")).toBeEnabled();
      state.postStatus = 200;
      await dialogInput.press("Enter");
      await expect.poll(() => state.posts.length, {timeout: 5000}).toBe(2);
      expect(state.posts[1]).toEqual({
        to: "agent-w2", text: "Will fail with file",
        attachments: [{kind: "file", file_id: "chat_file_test0001", alt: "plan.txt"}],
      });
      await expect(dialog).toHaveCount(0);
    });

  test("attachment chips, dock lines and bubbles stay overflow-free at desktop and phone widths",
    async ({page}) => {
      const state = chatStub();
      const uploads = uploadStub();
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await stubUploads(page, uploads);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      // A sent attachment appears in both the dock line and the live bubble.
      await page.locator('.station[data-id="agent-w1"]').click({button: "right"});
      await page.getByRole("menu", {name: "Actions for Ada"}).locator('[data-act="message"]').click();
      const dialog = page.getByTestId("wf-chat-composer");
      await dialog.locator('input[aria-label="Attach image"]').setInputFiles({
        name: "shot.png", mimeType: "image/png", buffer: PNG});
      const dialogInput = dialog.getByLabel("Message text");
      await dialogInput.fill("See shot");
      await dialogInput.press("Enter");
      await expect.poll(() => state.posts.length, {timeout: 5000}).toBe(1);
      await expect(page.locator(".fx-inc.you").getByTestId("chat-image")).toHaveCount(1);
      const line = page.locator(".comms-dock .cd-line");
      await expect(line.getByTestId("chat-image")).toHaveCount(1);

      // Pending dock attachments stay inside the composer.
      const dock = page.getByTestId("wf-dock-composer");
      await dock.locator('input[aria-label="Attach file"]').setInputFiles({
        name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello\n")});
      await expect(dock.getByTestId("chat-file-pending")).toHaveCount(1);

      for (const [width, height] of [[1280, 900], [390, 844]] as const) {
        await page.setViewportSize({width, height});
        await expect(dock).toBeVisible();
        const overflow = await page.evaluate(() =>
          document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `document overflow at ${width}`).toBeLessThanOrEqual(0);
        const dockBox = await dock.boundingBox();
        expect(dockBox).not.toBeNull();
        expect(dockBox!.x, `dock composer left at ${width}`).toBeGreaterThanOrEqual(0);
        expect(dockBox!.x + dockBox!.width, `dock composer right at ${width}`)
          .toBeLessThanOrEqual(width + 1);
        const barBox = await page.getByTestId("wf-comms-bar").boundingBox();
        expect(barBox).not.toBeNull();
        expect(barBox!.x + barBox!.width, `comms bar right at ${width}`)
          .toBeLessThanOrEqual(width + 1);
        const lineBox = await line.boundingBox();
        expect(lineBox).not.toBeNull();
        expect(lineBox!.x + lineBox!.width, `dock line right at ${width}`)
          .toBeLessThanOrEqual(width + 1);
        const chipsBox = await dock.getByTestId("wf-attach-chips").boundingBox();
        expect(chipsBox).not.toBeNull();
        expect(chipsBox!.x + chipsBox!.width, `dock chips right at ${width}`)
          .toBeLessThanOrEqual(width + 1);
        const scroller = await page.locator(".comms-dock .cd-lines").evaluate(el => ({
          overflowY: getComputedStyle(el).overflowY,
          overflowX: getComputedStyle(el).overflowX,
        }));
        expect(scroller.overflowY).toBe("auto");
        expect(scroller.overflowX).toBe("hidden");
      }

      // The honey bubble with a pending chip and its menu fits the phone viewport.
      await page.setViewportSize({width: 390, height: 844});
      await page.locator('.station[data-id="agent-w2"]').click({button: "right"});
      await page.getByRole("menu", {name: "Actions for Bram"}).locator('[data-act="message"]').click();
      const bubble = page.getByTestId("wf-chat-composer");
      await expect(bubble).toBeVisible();
      await bubble.locator('input[aria-label="Attach file"]').setInputFiles({
        name: "plan.txt", mimeType: "text/plain", buffer: Buffer.from("plan\n")});
      await expect(bubble.getByTestId("chat-file-pending")).toHaveCount(1);
      const phoneOverflow = await page.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(phoneOverflow).toBeLessThanOrEqual(0);
      const bubbleBox = await bubble.boundingBox();
      expect(bubbleBox).not.toBeNull();
      expect(bubbleBox!.x).toBeGreaterThanOrEqual(0);
      expect(bubbleBox!.x + bubbleBox!.width).toBeLessThanOrEqual(391);
      await bubble.locator(".composer-add").click();
      const menuBox = await bubble.locator(".composer-attach-menu").boundingBox();
      expect(menuBox).not.toBeNull();
      expect(menuBox!.x).toBeGreaterThanOrEqual(0);
      expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(391);
    });

  test("Shift+F10 opens the station menu, Escape dismisses menu and composer without sending",
    async ({page}) => {
      const state = chatStub();
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      const station = page.locator('.station[data-id="agent-w2"]');
      await station.focus();
      await page.keyboard.press("Shift+F10");
      const menu = page.getByRole("menu", {name: "Actions for Bram"});
      await expect(menu).toBeVisible();
      const menuBox = await menu.boundingBox();
      const stationBox = await station.boundingBox();
      expect(menuBox).not.toBeNull();
      expect(stationBox).not.toBeNull();
      expect(menuBox!.x).toBeGreaterThanOrEqual(stationBox!.x - 1);
      expect(menuBox!.x).toBeLessThan(stationBox!.x + 80);
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(page.getByTestId("harness-opened-agent")).toHaveText("");

      // Escape unmounted the menu, so focus the station again before reopening from the keyboard.
      await station.focus();
      await page.keyboard.press("Shift+F10");
      await expect(menu).toBeVisible();
      await menu.locator('[data-act="message"]').click();
      const composer = page.getByTestId("wf-chat-composer");
      await expect(composer).toBeVisible();
      await composer.getByLabel("Message text").fill("Never mind");
      await page.keyboard.press("Escape");
      await expect(composer).toHaveCount(0);
      await expect.poll(() => state.posts.length).toBe(0);
    });

  test("an agent_message poll flies the courier and lands a FROM bubble plus dock line",
    async ({page}) => {
      const state = chatStub();
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);
      await expect(page.locator(".cd-empty"))
        .toHaveText("No messages yet");
      await watchStationFx(page);

      state.polls.push([chatItem(1, {kind: "agent_message", from: "agent-w1", to: "agent-w2",
        text: "Token endpoint is green"})]);

      const packet = page.locator(".wf-fx-layer .fx-packet");
      await expect(packet).toBeVisible({timeout: 5000});
      await expect(packet.locator(".pkv")).toContainText("ADA → BRAM");
      // While the packet is still in flight the dock line and bubble wait for landing.
      const early = await page.evaluate(() => ({
        packet: !!document.querySelector(".wf-fx-layer .fx-packet"),
        lines: document.querySelectorAll(".comms-dock .cd-line").length,
        bubbles: document.querySelectorAll(".fx-inc").length,
      }));
      if (early.packet) {
        expect(early.lines, "dock line lands with the packet").toBe(0);
        expect(early.bubbles, "incoming bubble lands with the packet").toBe(0);
      }

      await expect(page.locator(".comms-dock .cd-line")).toHaveCount(1, {timeout: 5000});
      await expect(page.locator(".fx-packet")).toHaveCount(0);
      const line = page.locator(".comms-dock .cd-line").first();
      await expect(line).toHaveClass(/latest/);
      await expect(line.locator(".fromto")).toContainText("ADA");
      await expect(line.locator(".fromto")).toContainText("BRAM");
      await expect(line.locator(".msg")).toContainText("Token endpoint is green");

      const bubble = page.locator(".wf-fx-layer .fx-inc");
      await expect(bubble).toHaveCount(1);
      await expect(bubble).toHaveClass(/^fx-inc$/);
      await expect(bubble.locator(".ifrom")).toContainText("FROM ADA");
      await expect(bubble.locator(".itext")).toHaveText("Token endpoint is green");
      expect(await bubble.evaluate(el => getComputedStyle(el).borderTopColor))
        .toBe("rgb(122, 162, 255)");
      // The receiver's own bubble is hidden while the incoming bubble is up.
      expect(await page.locator('.station[data-id="agent-w2"] .bub-slot > .bubble')
        .evaluate(el => getComputedStyle(el).visibility)).toBe("hidden");
      const seen = await seenStationFx(page);
      expect(seen).toContain("agent-w1:fx-send");
      expect(seen).toContain("agent-w2:fx-flash");
      expect(seen).toContain("agent-w2:fx-incoming");

      // The bubble is transient: it leaves after ~4.2s and the station bubble returns.
      await expect(bubble).toHaveCount(0, {timeout: 8000});
      await expect(page.locator(".station.fx-incoming")).toHaveCount(0);
      expect(await page.locator('.station[data-id="agent-w2"] .bub-slot > .bubble')
        .evaluate(el => getComputedStyle(el).visibility)).toBe("visible");
    });

  test("an agent_chat poll shows a CHAT bubble and a dock line without a courier",
    async ({page}) => {
      const state = chatStub();
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);
      await expect(page.locator(".cd-empty")).toBeVisible();

      state.polls.push([chatItem(1, {kind: "agent_chat", from: "agent-w1", to: null,
        text: "Quick note from Ada"})]);

      const bubble = page.locator(".fx-inc.chat");
      await expect(bubble).toContainText("CHAT", {timeout: 5000});
      await expect(bubble).toContainText("Quick note from Ada");
      expect(await bubble.evaluate(el => getComputedStyle(el).borderTopColor))
        .toBe("rgb(127, 240, 168)");
      await expect(page.locator(".fx-packet")).toHaveCount(0);
      const line = page.locator(".comms-dock .cd-line");
      await expect(line).toHaveCount(1);
      await expect(line.locator(".fromto")).toContainText("ADA");
      await expect(line.locator(".fromto")).toContainText("CHAT");
      await expect(line.locator(".fromto .arr")).toHaveCount(0);
      await expect(line.locator(".msg")).toContainText("Quick note from Ada");
    });

  test("comms dock sits after the legend, visible CLEAR, history scrollable, no overflow",
    async ({page}) => {
      const initial = Array.from({length: 15}, (_, index) => chatItem(index + 1, {
        kind: "agent_message", from: "agent-w1", to: "agent-w2",
        text: `History line ${index + 1}`,
      }));
      const state = chatStub(initial);
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await page.goto(HARNESS);
      await expect(page.locator(".comms-dock .cd-line")).toHaveCount(15);
      await expect(page.locator(".cd-empty")).toHaveCount(0);
      // Historic rows load without any courier or bubble animation.
      await expect(page.locator(".fx-packet")).toHaveCount(0);
      await expect(page.locator(".fx-inc")).toHaveCount(0);

      const order = await page.evaluate(() => {
        const legend = document.querySelector(".wf-neon .legend")!;
        const dock = document.querySelector(".comms-dock")!;
        const tip = document.querySelector(".comms-tip")!;
        const before = (a: Node, b: Node) =>
          !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
        return {
          legendBeforeDock: before(legend, dock),
          dockBeforeTip: before(dock, tip),
          sameWrap: dock.parentElement === legend.parentElement,
          linkHref: document.querySelector(".wf-standalone-link")?.getAttribute("href") ?? "",
          linkTarget: document.querySelector(".wf-standalone-link")?.getAttribute("target") ?? "",
        };
      });
      expect(order.legendBeforeDock).toBe(true);
      expect(order.dockBeforeTip).toBe(true);
      expect(order.sameWrap).toBe(true);
      expect(order.linkHref).toBe("/workfloor/proj-1");
      expect(order.linkTarget).toBe("_blank");
      await expect(page.locator(".wf-standalone-link")).toContainText("OPEN STANDALONE");

      const legendBox = await page.locator(".wf-neon .legend").boundingBox();
      const dockBox = await page.getByTestId("wf-comms-bar").boundingBox();
      expect(legendBox).not.toBeNull();
      expect(dockBox).not.toBeNull();
      expect(dockBox!.y).toBeGreaterThanOrEqual(legendBox!.y + legendBox!.height - 1);

      await page.getByText("Expand", {exact: true}).click();
      // History is scrollable, has a honey scrollbar and auto-followed to the newest line.
      const metrics = await page.locator(".comms-dock .cd-lines").evaluate(el => ({
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        gap: el.scrollHeight - el.scrollTop - el.clientHeight,
        overflowY: getComputedStyle(el).overflowY,
        maxHeight: getComputedStyle(el).maxHeight,
      }));
      expect(metrics.overflowY).toBe("auto");
      expect(metrics.maxHeight).toBe("148px");
      expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
      expect(metrics.gap).toBeLessThanOrEqual(2);
      await expect(page.locator(".cd-line.latest")).toHaveCount(1);
      await expect(page.locator(".comms-dock .cd-line").last()).toContainText("History line 15");
      await expect(page.locator(".cd-jump")).toBeHidden();

      await expect(page.locator(".cd-clear")).toBeInViewport();
      // CLEAR clears the local dock only: the feed history is not re-fetched.
      await page.locator(".cd-clear").click();
      await page.getByRole("dialog", {name: "Clear history on this device?"})
        .getByRole("button", {name: "Clear history"}).click();
      await expect(page.locator(".comms-dock .cd-line")).toHaveCount(0);
      await expect(page.locator(".cd-empty"))
        .toHaveText("No messages yet");
      await page.waitForTimeout(700);
      await expect(page.locator(".comms-dock .cd-line")).toHaveCount(0);

      for (const [width, height] of [[1280, 900], [390, 844]] as const) {
        await page.setViewportSize({width, height});
        await expect(page.locator(".comms-dock")).toBeVisible();
        await expect(page.locator(".wf-standalone-link")).toBeVisible();
        const overflow = await page.evaluate(() =>
          document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `document overflow at ${width}`).toBeLessThanOrEqual(0);
        const dockRight = await page.locator(".comms-dock")
          .evaluate(el => el.getBoundingClientRect().right);
        expect(dockRight, `dock right edge at ${width}`).toBeLessThanOrEqual(width + 1);
        const tipRight = await page.locator(".cd-clear")
          .evaluate(el => el.getBoundingClientRect().right);
        expect(tipRight, `tooltip right edge at ${width}`).toBeLessThanOrEqual(width + 1);
        const linkRight = await page.locator(".wf-standalone-link")
          .evaluate(el => el.getBoundingClientRect().right);
        expect(linkRight, `standalone link right edge at ${width}`).toBeLessThanOrEqual(width + 1);
      }
    });

  test("the HUD Overview toggle appears only when overviewHref is provided", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page);
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor")).toBeVisible();
    await expect(page.getByRole("link", {name: "Overview"})).toHaveCount(0);
    await expect(page.locator(".workfloor .hud .wf-overview-link")).toHaveCount(0);

    await page.goto(`${HARNESS}?overview=1`);
    await expect(page.locator(".workfloor")).toBeVisible();
    await expect(page.locator(".wf-standalone-link")).toHaveCount(0);
    const link = page.getByRole("link", {name: "Overview"});
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", "/projects/proj-1/board");
    const hud = await page.locator(".workfloor .hud").boundingBox();
    const box = await link.boundingBox();
    expect(hud && box && box.x >= hud.x && box.x + box.width <= hud.x + hud.width + 1).toBe(true);
    for (const [width, height] of [[1280, 900], [390, 844]] as const) {
      await page.setViewportSize({width, height});
      await expect(link).toBeVisible();
      const overflow = await page.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `document overflow with Overview toggle at ${width}`).toBeLessThanOrEqual(0);
    }
  });

  /* -------------------------------------------------------------------------------------
   * Admin DELETE AGENT: confirmation, backend delete/pending, toast, refresh + despawn FX.
   * ----------------------------------------------------------------------------------- */

  type DeleteStubState = {
    requests: Array<{method: string; body: {expected_revision?: number} | null}>;
    mode: "deleted" | "pending" | "error";
  };

  function deleteAgentStub(page: Page, state: DeleteStubState & {current: StudioSnapshot}) {
    return page.route("**/v1/agents/agent-w1", async (route: Route) => {
      const request = route.request();
      if (request.method() === "GET") {
        state.requests.push({method: "GET", body: null});
        return route.fulfill({
          status: 200, contentType: "application/json",
          body: JSON.stringify({data: {id: "agent-w1", display_name: "Ada", revision: 3}}),
        });
      }
      if (request.method() === "DELETE") {
        const body = JSON.parse(request.postData() ?? "{}") as {expected_revision?: number};
        state.requests.push({method: "DELETE", body});
        if (state.mode === "error") {
          return route.fulfill({
            status: 409, contentType: "application/json",
            body: JSON.stringify({error: {
              code: "agent_has_active_runs", message: "agent has active runs", retryable: false,
            }}),
          });
        }
        if (state.mode === "pending") {
          return route.fulfill({
            status: 202, contentType: "application/json",
            body: JSON.stringify({data: {
              deleted: false, pending: true, status: "delete_pending",
              agent_id: "agent-w1", control_ids: ["ctl-delete-1"], run_ids: ["run-w1"],
            }}),
          });
        }
        state.current = snapshotOf(baseAgents().filter(agent => agent.id !== "agent-w1"));
        return route.fulfill({
          status: 200, contentType: "application/json",
          body: JSON.stringify({data: {
            deleted: true, pending: false, status: "deleted",
            agent_id: "agent-w1", principals_removed: 1,
          }}),
        });
      }
      return route.fallback();
    });
  }

  function baseAgents(): StudioAgent[] {
    return studioAgents();
  }

  test("non-admin Workfloor menu never offers DELETE AGENT", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page);
    await page.goto(HARNESS);
    await expect(page.locator(".station")).toHaveCount(12);
    await page.locator('.station[data-id="agent-w1"]').click({button: "right"});
    const menu = page.getByRole("menu", {name: "Actions for Ada"});
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem")).toHaveCount(4);
    await expect(menu.locator('[data-act="screen"]')).toBeVisible();
    await expect(menu.locator('[data-act="delete"]')).toHaveCount(0);
  });

  test("admin DELETE AGENT confirms, deletes immediately, shows AGENT DELETED and plays despawn",
    async ({page}) => {
      const state: DeleteStubState & {current: StudioSnapshot} = {
        requests: [], mode: "deleted", current: snapshot(),
      };
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({data: state.current}),
      }));
      await deleteAgentStub(page, state);
      await page.goto(`${HARNESS}?role=admin`);
      await expect(page.locator(".station")).toHaveCount(12);

      const station = page.locator('.station[data-id="agent-w1"]');
      await station.click({button: "right"});
      const menu = page.getByRole("menu", {name: "Actions for Ada"});
      const del = menu.locator('[data-act="delete"]');
      await expect(del).toBeVisible();
      await del.click();
      // Confirmation is a separate click; nothing is sent yet.
      await expect(menu.locator('[data-act="delete-confirm"]')).toContainText("CONFIRM DELETE ADA");
      expect(state.requests).toEqual([]);
      await menu.locator('[data-act="delete-confirm"]').click();

      await expect.poll(() => state.requests.filter(item => item.method === "DELETE").length)
        .toBe(1);
      const deleteRequest = state.requests.find(item => item.method === "DELETE");
      expect(deleteRequest?.body).toEqual({expected_revision: 3});
      await expect(page.getByTestId("wf-workfloor-notice")).toHaveText("AGENT DELETED");
      await expect(page.getByTestId("wf-workfloor-notice")).toHaveAttribute("role", "status");
      await expect(page.getByTestId("wf-station-menu")).toHaveCount(0);

      // studio.refresh() pulls the post-delete roster and the existing despawn ghost plays.
      await expect(page.locator('.station.wf-ghost[data-id="agent-w1"]')).toHaveCount(1);
      await expect(page.locator('.station.wf-ghost[data-id="agent-w1"]'))
        .toHaveAttribute("data-anim", /^deleted-/);
      await expect(page.locator('.station[data-id="agent-w1"]:not(.wf-ghost)')).toHaveCount(0);
      await expect(page.locator(".station.wf-ghost")).toHaveCount(0, {timeout: 5000});
      await expect(page.locator(".station")).toHaveCount(11);
    });

  test("admin DELETE AGENT with an active run shows DELETE SENT TO HARNESS and keeps the station",
    async ({page}) => {
      const state: DeleteStubState & {current: StudioSnapshot} = {
        requests: [], mode: "pending", current: snapshot(),
      };
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await routeStudio(page, state);
      await deleteAgentStub(page, state);
      await page.goto(`${HARNESS}?role=admin`);
      await expect(page.locator(".station")).toHaveCount(12);

      await page.locator('.station[data-id="agent-w1"]').click({button: "right"});
      const menu = page.getByRole("menu", {name: "Actions for Ada"});
      await menu.locator('[data-act="delete"]').click();
      await menu.locator('[data-act="delete-confirm"]').click();

      await expect.poll(() => state.requests.filter(item => item.method === "DELETE").length)
        .toBe(1);
      await expect(page.getByTestId("wf-workfloor-notice")).toHaveText("DELETE SENT TO HARNESS");
      await expect(page.getByTestId("wf-station-menu")).toHaveCount(0);
      // Pending means the harness still owns the run: the station stays, no ghost.
      await expect(page.locator(".station")).toHaveCount(12);
      await expect(page.locator(".station.wf-ghost")).toHaveCount(0);
    });

  test("admin DELETE AGENT error keeps the station and menu open for retry or cancel",
    async ({page}) => {
      const state: DeleteStubState & {current: StudioSnapshot} = {
        requests: [], mode: "error", current: snapshot(),
      };
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await routeStudio(page, state);
      await deleteAgentStub(page, state);
      await page.goto(`${HARNESS}?role=admin`);
      await expect(page.locator(".station")).toHaveCount(12);

      await page.locator('.station[data-id="agent-w1"]').click({button: "right"});
      const menu = page.getByRole("menu", {name: "Actions for Ada"});
      await menu.locator('[data-act="delete"]').click();
      const confirm = menu.locator('[data-act="delete-confirm"]');
      await confirm.click();

      const alert = menu.getByRole("alert");
      await expect(alert).toContainText("409: agent has active runs");
      await expect(menu).toBeVisible();
      await expect(confirm).toBeEnabled();
      await expect(page.locator(".station")).toHaveCount(12);
      await expect(page.locator(".station.wf-ghost")).toHaveCount(0);
      await expect(page.getByTestId("wf-workfloor-notice")).toHaveCount(0);

      // Retrying after the conflict settles deletes through the same confirmation step.
      state.mode = "deleted";
      await confirm.click();
      await expect.poll(() => state.requests.filter(item => item.method === "DELETE").length)
        .toBe(2);
      await expect(page.getByTestId("wf-workfloor-notice")).toHaveText("AGENT DELETED");
      await expect(page.locator('.station.wf-ghost[data-id="agent-w1"]')).toHaveCount(1);
    });

  test("spawn and despawn animations cover all six added and six deleted agents, then clean up",
    async ({page}) => {
      await page.setViewportSize({width: 1280, height: 900});
      const deletedIds = idsCovering("deleted", "gone");
      const addedIds = idsCovering("added", "fresh");
      const baseAgents = deletedIds.map((id, i) => studioAgent({
        id, display_name: `Leaver ${i}`, zone: "Build",
        description: "Test Engineer -- example agent", status: "idle", presence: "online",
      }));
      const nextAgents = addedIds.map((id, i) => studioAgent({
        id, display_name: `Joiner ${i}`, zone: "Review",
        description: "Ops Analyst -- example agent", status: "idle", presence: "online",
      }));
      const state = {current: snapshotOf(baseAgents)};
      await stub(page);
      await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({data: state.current}),
      }));
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(6);
      await expect(page.locator(".station[data-anim]")).toHaveCount(0);
      expect(await page.evaluate(() =>
        Array.from(document.querySelectorAll(".station"))
          .every(el => !/wf-anim-/.test(el.className)))).toBe(true);

      state.current = snapshotOf(nextAgents);
      await page.getByTestId("harness-refresh").click();
      await expect(page.locator(".station[data-anim^='added-']")).toHaveCount(6, {timeout: 5000});
      await expect(page.locator(".station.wf-ghost[data-anim^='deleted-']")).toHaveCount(6);
      const running = await page.evaluate(() =>
        Array.from(document.querySelectorAll(".station[data-anim]")).map(el => ({
          key: el.getAttribute("data-anim"),
          anims: el.getAnimations({subtree: true}).length,
          children: el.querySelectorAll(".stage > .wf-anim-root, .stage > span").length,
        })));
      expect(running).toHaveLength(12);
      for (const entry of running) {
        expect(entry.anims, `animations for ${entry.key}`).toBeGreaterThan(0);
      }
      const addedKeys = await page.locator(".station[data-anim^='added-']").evaluateAll(
        els => els.map(el => el.getAttribute("data-anim")));
      const deletedKeys = await page.locator(".station.wf-ghost[data-anim^='deleted-']").evaluateAll(
        els => els.map(el => el.getAttribute("data-anim")));
      expect(new Set(addedKeys)).toEqual(new Set([
        "added-beam", "added-crt", "added-print", "added-hex", "added-rain", "added-swarm"]));
      expect(new Set(deletedKeys)).toEqual(new Set([
        "deleted-crt", "deleted-dissolve", "deleted-beam", "deleted-vhs",
        "deleted-packet", "deleted-portal"]));
      // The emptied Build room stays on the floor while the despawn ghosts play.
      await expect(page.locator('.room[data-zone="Build"] .station.wf-ghost')).toHaveCount(6);
      await expect(page.locator('.room[data-zone="Build"]')).toHaveCount(1);
      // Ghosts disappear and added stations settle once each animation's duration passes.
      await expect(page.locator(".station.wf-ghost")).toHaveCount(0, {timeout: 4000});
      await expect(page.locator(".station[data-anim]")).toHaveCount(0, {timeout: 4000});
      await expect(page.locator(".station")).toHaveCount(6);
      await expect(page.locator('.room[data-zone="Build"]')).toHaveCount(0);
      await expect(page.locator('.room[data-zone="Review"] .station')).toHaveCount(6);
    });

  test("workfloor dock controls meet the 44px touch target at 390", async ({page}) => {
    // Exemptions: the dense .filters .fbtn state chips, the HUD icon row, and station buttons
    // (sprite-sized, tested for keyboard access elsewhere).
    await page.setViewportSize({width: 390, height: 844});
    await stub(page);
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor")).toBeVisible();
    for (const selector of [".wf-console-dock .legend button", ".wf-dock-composer button"]) {
      for (const handle of await page.locator(selector).all()) {
        if (!(await handle.isVisible())) continue;
        const box = await handle.boundingBox();
        expect(box!.height, `${selector} touch target`).toBeGreaterThanOrEqual(44);
      }
    }
  });
});

async function waitForHarness() {
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      const response = await fetch(HARNESS);
      if (response.ok) return;
    } catch {
      // Server still starting.
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`Harness server did not start at ${HARNESS}`);
}
