import {test, expect, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  asStandupPayload, intervalLabel, periodsToDisplay, updateInitials,
  type StandupPayload, type StandupPeriod, type StandupUpdate,
} from "../src/standup-model";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5233;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/standup.html`;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
let harness: ChildProcess | null = null;

const CURRENT_START = "2026-12-17T10:15:00Z";
const CURRENT_END = "2026-12-17T10:30:00Z";
const PREVIOUS_START = "2026-12-17T10:00:00Z";
const PREVIOUS_END = "2026-12-17T10:15:00Z";

function update(over: Partial<StandupUpdate> = {}): StandupUpdate {
  return {
    id: "u1", project_id: "proj-1", agent_id: "agent-1", agent_name: "Ada", agent_zone: "Build",
    author: {kind: "agent", agent_id: "agent-1"}, period_start: CURRENT_START, period_end: CURRENT_END,
    markdown: "## Done\n- **Shipped** standup view\n- Next: `tests`", attachments: [],
    word_count: 8, created_at: "2026-12-17T10:20:00Z", revision: 1,
    markdown_url: "/v1/standup-updates/u1/markdown", ...over,
  };
}

function fixture(over: Partial<StandupPayload> = {}): StandupPayload {
  const periods: StandupPeriod[] = over.periods ?? [
    {period_start: CURRENT_START, period_end: CURRENT_END, updates: [
      update({id: "u2", agent_id: "agent-1", agent_name: "Ada", agent_zone: "Build",
        markdown: "## Done\n- **Shipped** standup view\n- Next: `tests`",
        attachments: [{kind: "image", image_id: "chat_image_demo1234", alt: "Screenshot"}],
        markdown_url: "/v1/standup-updates/u2/markdown"}),
      update({id: "u1", agent_id: "agent-2", agent_name: "Bram", agent_zone: "Review",
        author: {kind: "agent", agent_id: "agent-2"},
        markdown: "### Blocked\n> waiting on API\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1)) and [docs](https://example.com)", word_count: 4,
        created_at: "2026-12-17T10:18:00Z"}),
    ]},
    {period_start: PREVIOUS_START, period_end: PREVIOUS_END, updates: [
      update({id: "u0", period_start: PREVIOUS_START, period_end: PREVIOUS_END,
        agent_id: null, agent_name: "Operator", agent_zone: null,
        author: {kind: "operator"}, markdown: "Short operator brief",
        created_at: "2026-12-17T10:05:00Z"}),
    ]},
  ];
  return {
    project_id: "proj-1",
    settings: {id: "standup_settings_proj-1", project_id: "proj-1", enabled: true,
      interval_minutes: 15, anchor_at: "2026-12-17T10:00:00Z", revision: 1,
      updated_at: "2026-12-17T09:00:00Z", stored: true},
    current_period: {start: CURRENT_START, end: CURRENT_END, next_period_at: CURRENT_END},
    periods,
    agents: [{id: "agent-1", display_name: "Ada", zone: "Build"},
      {id: "agent-2", display_name: "Bram", zone: "Review"}],
    limits: {updates: 50, scan: 1000, attachments: 4},
    truncated: false, generated_at: 1_700_000_000, snapshot_cursor: "c".repeat(64), ...over,
  };
}

test.describe("standup contracts", () => {
  test("interval labels, period display and initials are derived honestly", () => {
    expect(intervalLabel(5)).toBe("Every 5 min");
    expect(intervalLabel(60)).toBe("Hourly");
    expect(intervalLabel(120)).toBe("Every 2 hours");
    expect(intervalLabel(1440)).toBe("Daily");
    expect(intervalLabel(2880)).toBe("Every 2 days");
    expect(updateInitials({agent_name: "Ada"})).toBe("AD");
    expect(updateInitials({agent_name: "Ada Lovelace"})).toBe("AL");
    expect(updateInitials({agent_name: "Nexus Coordinator"})).toBe("NC");
    expect(updateInitials({agent_name: "  "})).toBe("?");
  });

  test("current period is shown first even when it has no briefs", () => {
    const payload = fixture({periods: [{
      period_start: PREVIOUS_START, period_end: PREVIOUS_END, updates: [update({id: "old"})],
    }]});
    const displayed = periodsToDisplay(payload);
    expect(displayed.map(period => period.period_start)).toEqual([CURRENT_START, PREVIOUS_START]);
    expect(displayed[0].updates).toEqual([]);
    expect(periodsToDisplay(fixture())).toHaveLength(2);
    expect(periodsToDisplay(fixture({periods: []}))).toEqual([]);
    expect(asStandupPayload(fixture())).not.toBeNull();
    expect(asStandupPayload({settings: {}, periods: []})).toBeNull();
  });
});

test.describe("standup (isolated harness)", () => {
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

  test("renders schedule, current period, briefs, markdown and images", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("standup-settings")).toBeVisible();
    await expect(page.getByTestId("standup-current")).toContainText("Every 15 min");
    await expect(page.getByTestId("standup-current")).toContainText(/current/i);
    await expect(page.getByTestId("standup-period")).toHaveCount(2);
    await expect(page.locator('[data-testid="standup-period"][data-current="true"]'))
      .toHaveAttribute("data-period", CURRENT_START);
    await expect(page.getByTestId("standup-update")).toHaveCount(3);
    const card = page.locator('[data-testid="standup-update"][data-update="u2"]');
    await expect(card).toContainText("Ada");
    await expect(card.locator(".standup-brief h4")).toHaveText("Done");
    await expect(card.locator(".standup-brief strong")).toHaveText("Shipped");
    await expect(card.locator(".standup-brief code")).toHaveText("tests");
    await expect(card.locator(".chat-image")).toBeVisible();
    await expect(card.locator(".chat-image figcaption")).toContainText("Screenshot");
    await expect(card.locator("a.standup-download")).toHaveAttribute("href", "/v1/standup-updates/u2/markdown");
    await expect(page.locator('[data-testid="standup-update"][data-update="u0"]')).toContainText("Operator");
    const blocked = page.locator('[data-testid="standup-update"][data-update="u1"]');
    await expect(blocked.locator("script")).toHaveCount(0);
    await expect(blocked.locator('a[href^="javascript"]')).toHaveCount(0);
    await expect(blocked).toContainText("<script>alert(1)</script>");
    await expect(blocked.locator('a[href="https://example.com"]')).toHaveText("docs");
    await expect(page.getByTestId("standup-error")).toHaveCount(0);
  });

  test("preset and custom interval save through the settings route", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByRole("button", {name: "Every 30 min"}).click();
    await page.getByRole("button", {name: "Save schedule"}).click();
    await expect(page.getByTestId("standup-notice")).toContainText("Standup schedule saved");
    const put = api.requests.find(request => request.method === "PUT");
    expect(put?.path).toBe("projects/proj-1/standup-settings");
    expect(put?.body).toEqual({enabled: true, interval_minutes: 30, expected_revision: 1});
    await expect(page.getByTestId("standup-current")).toContainText("Every 30 min");

    await page.getByLabel("Interval minutes").fill("75");
    await page.getByRole("button", {name: "Save schedule"}).click();
    await expect.poll(() => api.requests.filter(request => request.method === "PUT").length).toBe(2);
    expect(api.requests.filter(request => request.method === "PUT")[1].body)
      .toEqual({enabled: true, interval_minutes: 75, expected_revision: 2});
    await expect(page.getByTestId("standup-current")).toContainText("Every 75 min");
  });

  test("a stale schedule revision reports a conflict after reloading", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("standup-current")).toContainText("Every 15 min");
    api.payload.settings.revision = 9;
    await page.getByRole("button", {name: "Save schedule"}).click();
    await expect(page.getByTestId("standup-error")).toContainText("schedule changed in another tab");
    const put = api.requests.find(request => request.method === "PUT");
    expect((put?.body as {expected_revision: number}).expected_revision).toBe(1);
  });

  test("start cycle now writes an explicit UTC anchor", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByRole("button", {name: "Start cycle now"}).click();
    await expect.poll(() => api.requests.filter(request => request.method === "PUT").length).toBe(1);
    const put = api.requests.find(request => request.method === "PUT");
    const body = put?.body as {anchor_at?: string; interval_minutes?: number; expected_revision?: number};
    expect(body.anchor_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(body.interval_minutes).toBe(15);
    expect(body.expected_revision).toBe(1);
  });

  test("operator posts a markdown brief and the current period updates", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByLabel("Standup brief").fill("## Update\n\nShipped **taskboard**");
    await page.getByRole("button", {name: "Post standup"}).click();
    await expect(page.getByTestId("standup-notice")).toContainText("Standup posted");
    const post = api.requests.find(request => request.method === "POST"
      && request.path.endsWith("/standups"));
    expect(post?.body).toEqual({
      markdown: "## Update\n\nShipped **taskboard**", attachments: [],
    });
    await expect(page.getByLabel("Standup brief")).toHaveValue("");
    const created = api.payload.periods.find(period => period.period_start === CURRENT_START)!
      .updates.find(item => item.agent_name === "Operator")!;
    await expect(page.locator(`[data-testid="standup-update"][data-update="${created.id}"]`))
      .toContainText("Operator");
  });

  test("operator can attach an uploaded image to a brief", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.locator('input[type="file"]').setInputFiles({
      name: "shot.png", mimeType: "image/png", buffer: PNG,
    });
    await expect(page.getByTestId("chat-image-pending")).toContainText("shot.png");
    await page.getByLabel("Standup brief").fill("See attached");
    await page.getByRole("button", {name: "Post standup"}).click();
    await expect.poll(() => api.requests.filter(request => request.method === "POST"
      && request.path.endsWith("/standups")).length).toBe(1);
    const post = api.requests.find(request => request.method === "POST"
      && request.path.endsWith("/standups"));
    expect(post?.body).toEqual({
      markdown: "See attached",
      attachments: [{kind: "image", image_id: "chat_image_test", alt: "shot.png"}],
    });
  });

  test("agent role hides the composer and disables schedule controls", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("standup-compose")).toBeVisible();
    await page.getByTestId("harness-agent-role").click();
    await expect(page.getByTestId("standup-compose")).toHaveCount(0);
    await expect(page.getByRole("button", {name: "Save schedule"})).toBeDisabled();
    await expect(page.getByLabel("Interval minutes")).toBeDisabled();
    await expect(page.getByTestId("standup-readonly")).toContainText("only admin and human operator roles");
  });

  test("observer role is read-only and keeps the brief feed visible", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByTestId("harness-observer-role").click();
    await expect(page.getByTestId("standup-compose")).toHaveCount(0);
    await expect(page.getByTestId("standup-readonly")).toContainText("Read-only view");
    await expect(page.getByRole("button", {name: "Save schedule"})).toBeDisabled();
    await expect(page.getByRole("button", {name: "Start cycle now"})).toBeDisabled();
    await expect(page.getByTestId("standup-update")).toHaveCount(3);
  });

  test("paused cadence hides the composer and explains that existing briefs stay visible", async ({page}) => {
    const payload = fixture();
    payload.settings.enabled = false;
    const api = await stub(page, {payload});
    await page.goto(HARNESS);
    await expect(page.getByTestId("standup-paused")).toContainText("Standup cadence is paused");
    await expect(page.getByTestId("standup-compose")).toHaveCount(0);
    await expect(page.getByTestId("standup-update")).toHaveCount(3);
    expect(api.requests.some(request => request.method === "POST")).toBe(false);
  });

  test("empty standup state is explicit and failed reads clear stale briefs", async ({page}) => {
    await stub(page, {payload: fixture({periods: []})});
    await page.goto(HARNESS);
    await expect(page.getByTestId("standup-empty")).toContainText("No standup briefs have been posted yet");
    await expect(page.getByTestId("standup-error")).toHaveCount(0);

    const state: StubState = {payload: fixture()};
    await page.unroute("**/v1/**");
    await page.goto(HARNESS);
    await stub(page, state);
    await expect(page.getByTestId("standup-update")).toHaveCount(3);
    state.fail = true;
    await page.getByTestId("harness-refresh").click();
    await expect(page.getByTestId("standup-error")).toContainText("boom");
    await expect(page.getByTestId("standup-update")).toHaveCount(0);
  });

  test("fits phone and desktop widths without horizontal page overflow", async ({page}) => {
    for (const width of [390, 1280]) {
      await page.setViewportSize({width, height: 900});
      await page.unroute("**/v1/**");
      await stub(page, {payload: fixture()});
      await page.goto(HARNESS);
      await expect(page.getByTestId("standup-update")).toHaveCount(3);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
        .toBeLessThanOrEqual(0);
    }
  });
});

type RequestRecord = {method: string; path: string; body: unknown};
type StubState = {payload: StandupPayload; fail?: boolean; requests?: RequestRecord[]};
type Stubbed = Omit<StubState, "requests"> & {requests: RequestRecord[]};

async function stub(page: Page, state: StubState): Promise<Stubbed> {
  state.requests = state.requests ?? [];
  const requests = state.requests;
  const self = {...state, requests};
  await page.route("**/v1/**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/v1\//, "");
    let body: unknown = null;
    try { body = request.postDataJSON(); } catch { body = null; }
    requests.push({method: request.method(), path, body});
    if (state.fail) return fail(route, 500, "boom");
    if (request.method() === "GET" && /^projects\/[^/]+\/standups$/.test(path)) {
      return ok(route, state.payload);
    }
    if (request.method() === "PUT" && /^projects\/[^/]+\/standup-settings$/.test(path)) {
      const payload = body as Record<string, unknown>;
      const settings = state.payload.settings;
      if (payload.expected_revision !== undefined
        && Number(payload.expected_revision) !== settings.revision) {
        return fail(route, 412, "revision conflict");
      }
      if (payload.enabled !== undefined) settings.enabled = Boolean(payload.enabled);
      if (payload.interval_minutes !== undefined) settings.interval_minutes = Number(payload.interval_minutes);
      if (payload.anchor_at !== undefined) settings.anchor_at = String(payload.anchor_at);
      settings.revision = (settings.revision ?? 0) + 1;
      settings.stored = true;
      settings.id = settings.id ?? "standup_settings_proj-1";
      return ok(route, {
        project_id: "proj-1", settings, current_period: state.payload.current_period,
        next_period_at: state.payload.current_period.next_period_at,
      });
    }
    if (request.method() === "POST" && /^projects\/[^/]+\/standups$/.test(path)) {
      if (!state.payload.settings.enabled) return fail(route, 409, "standup disabled");
      const payload = body as Record<string, unknown>;
      const markdown = String(payload.markdown ?? "");
      const created = update({
        id: `new-${state.payload.periods.reduce((total, period) => total + period.updates.length, 0) + 1}`,
        agent_id: null, agent_name: "Operator", agent_zone: null, author: {kind: "operator"},
        period_start: state.payload.current_period.start,
        period_end: state.payload.current_period.end,
        markdown, attachments: (payload.attachments as StandupUpdate["attachments"]) ?? [],
        word_count: markdown.split(/\s+/).filter(Boolean).length,
        created_at: "2026-12-17T10:25:00Z", revision: 1,
      });
      let period = state.payload.periods.find(item => item.period_start === CURRENT_START);
      if (!period) {
        period = {period_start: CURRENT_START, period_end: CURRENT_END, updates: []};
        state.payload.periods.unshift(period);
      }
      period.updates.unshift(created);
      return ok(route, created);
    }
    if (request.method() === "POST" && path === "chat-images") {
      return ok(route, {id: "chat_image_test", project_id: "proj-1", media_type: "image/png",
        width: 1, height: 1, size_bytes: PNG.length, sha256: "0".repeat(64),
        alt_text: "shot.png", attached_to: null, revision: 1});
    }
    if (request.method() === "GET" && /^chat-images\//.test(path)) {
      return route.fulfill({status: 200, contentType: "image/png", body: PNG});
    }
    return fail(route, 404, "not found");
  });
  return self;
}

async function ok(route: Route, data: unknown) {
  await route.fulfill({status: 200, contentType: "application/json", body: JSON.stringify({data})});
}

async function fail(route: Route, status: number, message: string) {
  await route.fulfill({status, contentType: "application/json",
    body: JSON.stringify({error: {code: "failed", message, retryable: false}})});
}

async function waitForHarness() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(HARNESS);
      if (response.ok) return;
    } catch { /* not ready */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error("standup harness did not start");
}
