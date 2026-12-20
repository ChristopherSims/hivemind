import {test, expect, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  asStandupPayload, authorKey, authorsAcrossPeriods, authorsInPeriod, briefDownloadName, briefHeading,
  defaultPeriodStart, intervalLabel, matchesBriefQuery, periodsToDisplay, updateInitials,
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

function multiBriefFixture(): StandupPayload {
  return fixture({periods: [
    {period_start: CURRENT_START, period_end: CURRENT_END, updates: [
      update({id: "u2", agent_id: "agent-1", agent_name: "Ada", agent_zone: "Build",
        markdown: "## Done\n- **Shipped** standup view"}),
      update({id: "u1", agent_id: "agent-2", agent_name: "Bram", agent_zone: "Review",
        author: {kind: "agent", agent_id: "agent-2"},
        markdown: "### Blocked\n> waiting on API"}),
    ]},
    {period_start: PREVIOUS_START, period_end: PREVIOUS_END, updates: [
      update({id: "u0", period_start: PREVIOUS_START, period_end: PREVIOUS_END,
        agent_id: null, agent_name: "Operator", agent_zone: null,
        author: {kind: "operator"}, markdown: "Short operator brief"}),
      update({id: "u3", period_start: PREVIOUS_START, period_end: PREVIOUS_END,
        agent_id: "agent-1", agent_name: "Ada", agent_zone: "Build",
        markdown: "### Timer work\n- Updated timer retry copy"}),
    ]},
  ]});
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

  test("authors group by author, sorted by name, keeping each author's briefs in order", () => {
    const period: StandupPeriod = {
      period_start: CURRENT_START, period_end: CURRENT_END, updates: [
        update({id: "u2", agent_id: "agent-1", agent_name: "Ada", agent_zone: "Build"}),
        update({id: "u1", agent_id: "agent-2", agent_name: "Bram", agent_zone: "Review"}),
        update({id: "u3", agent_id: "agent-1", agent_name: "Ada", agent_zone: "Build"}),
        update({id: "u0", agent_id: null, agent_name: "Operator", agent_zone: null, author: {kind: "operator"}}),
      ],
    };
    const authors = authorsInPeriod(period);
    expect(authors.map(author => author.agent_name)).toEqual(["Ada", "Bram", "Operator"]);
    expect(authors.map(author => author.key)).toEqual(["agent-1", "agent-2", "operator"]);
    expect(authors[0].updates.map(item => item.id)).toEqual(["u2", "u3"]);
    expect(authors[2].updates.map(item => item.id)).toEqual(["u0"]);
    expect(authorKey(update({agent_id: null}))).toBe("operator");
    expect(authorsInPeriod({period_start: CURRENT_START, period_end: CURRENT_END, updates: []})).toEqual([]);
  });

  test("default period is the most recent one with briefs, else the current period", () => {
    expect(defaultPeriodStart(fixture())).toBe(CURRENT_START);
    const olderOnly = fixture({periods: [{
      period_start: PREVIOUS_START, period_end: PREVIOUS_END,
      updates: [update({id: "u0", period_start: PREVIOUS_START, period_end: PREVIOUS_END})],
    }]});
    expect(defaultPeriodStart(olderOnly)).toBe(PREVIOUS_START);
    expect(defaultPeriodStart(fixture({periods: []}))).toBe(CURRENT_START);
  });

  test("author perspective groups briefs across periods and derives headings, downloads and queries", () => {
    const payload = fixture();
    const authors = authorsAcrossPeriods(periodsToDisplay(payload));
    expect(authors.map(author => author.agent_name)).toEqual(["Ada", "Bram", "Operator"]);
    expect(authors[0].items.map(item => item.update.id)).toEqual(["u2"]);
    expect(authors[2].items.map(item => item.period.period_start)).toEqual([PREVIOUS_START]);

    const multi = multiBriefFixture();
    const across = authorsAcrossPeriods(periodsToDisplay(multi));
    const ada = across.find(author => author.key === "agent-1");
    expect(ada?.items.map(item => item.update.id)).toEqual(["u2", "u3"]);
    expect(ada?.items.map(item => item.period.period_start)).toEqual([CURRENT_START, PREVIOUS_START]);

    expect(briefHeading("## Done\n- x")).toBe("Done");
    expect(briefHeading("### Blocked")).toBe("Blocked");
    expect(briefHeading("plain text brief")).toBe("Standup brief");
    expect(briefHeading("")).toBe("Standup brief");
    expect(briefDownloadName({agent_name: "Ada Lovelace"}, {period_start: CURRENT_START}))
      .toBe("ada-lovelace-standup-2026-12-17.md");
    expect(briefDownloadName({agent_name: "!!!"}, {period_start: PREVIOUS_START}))
      .toBe("standup-standup-2026-12-17.md");

    const period = payload.periods[0];
    expect(matchesBriefQuery(period.updates[0], period, "shipped")).toBe(true);
    expect(matchesBriefQuery(period.updates[0], period, "blocked")).toBe(false);
    expect(matchesBriefQuery(period.updates[0], period, "  ")).toBe(true);
    expect(matchesBriefQuery(period.updates[1], period, "bram")).toBe(true);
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

  test("reads agent briefs: perspective tabs, period tabs, author switcher, reader, download, no composer", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("standup-settings")).toBeVisible();
    await expect(page.getByTestId("standup-current")).toContainText("Every 15 min");
    await expect(page.getByTestId("standup-current")).toContainText(/current/i);
    await expect(page.getByTestId("standup-settings")).toContainText("Interval presets");
    await expect(page.getByTestId("standup-settings")).toContainText("Cadence enabled");

    // The user never posts: no composer, no textarea, no post button.
    await expect(page.getByTestId("standup-compose")).toHaveCount(0);
    await expect(page.locator("textarea")).toHaveCount(0);
    await expect(page.getByRole("button", {name: /post/i})).toHaveCount(0);

    // Two-level perspective tabs with real counts and sub labels.
    await expect(page.getByTestId("standup-lens")).toBeVisible();
    const periodLens = page.getByTestId("standup-lens-period");
    const authorLens = page.getByTestId("standup-lens-author");
    await expect(periodLens).toHaveAttribute("aria-selected", "true");
    await expect(authorLens).toHaveAttribute("aria-selected", "false");
    await expect(periodLens).toContainText("By period");
    await expect(periodLens).toContainText("2 periods · history tabs");
    await expect(authorLens).toContainText("By author");
    await expect(authorLens).toContainText("3 authors · briefs across periods");

    // History lists the standup periods, newest first, with the current one marked.
    await expect(page.getByTestId("standup-history")).toBeVisible();
    await expect(page.getByTestId("standup-history-item")).toHaveCount(2);
    const currentItem = page.locator(`[data-testid="standup-history-item"][data-period="${CURRENT_START}"]`);
    await expect(currentItem).toHaveAttribute("data-current", "true");
    await expect(currentItem).toHaveAttribute("aria-selected", "true");
    await expect(currentItem).toContainText("Current");
    await expect(currentItem).toContainText("2 briefs");
    await expect(currentItem).toContainText("Viewing");
    const previousItem = page.locator(`[data-testid="standup-history-item"][data-period="${PREVIOUS_START}"]`);
    await expect(previousItem).toHaveAttribute("data-current", "false");
    await expect(previousItem).toContainText("1 brief");

    // The active period shows an author switcher; Ada is selected first (sorted by name).
    await expect(page.locator('[data-testid="standup-period"]')).toHaveAttribute("data-period", CURRENT_START);
    await expect(page.locator('[data-testid="standup-period"]')).toHaveAttribute("data-current", "true");
    await expect(page.getByTestId("standup-author")).toHaveCount(2);
    const adaButton = page.locator('[data-testid="standup-author"][data-author="agent-1"]');
    const bramButton = page.locator('[data-testid="standup-author"][data-author="agent-2"]');
    await expect(adaButton).toContainText("Ada");
    await expect(adaButton).toContainText("Build · 1 brief");
    await expect(adaButton).toHaveAttribute("aria-pressed", "true");
    await expect(bramButton).toContainText("Bram");
    await expect(bramButton).toContainText("Review · 1 brief");

    // Persistent reader shows the selected brief with markdown, image and .md download.
    await expect(page.getByTestId("standup-reader")).toBeVisible();
    await expect(page.getByTestId("standup-reader")).toHaveAttribute("aria-label", /Standup brief reader\. Ada/);
    await expect(page.getByTestId("standup-update")).toHaveCount(1);
    const adaCard = page.locator('[data-testid="standup-update"][data-update="u2"]');
    await expect(adaCard).toContainText("Ada");
    await expect(adaCard.locator(".standup-brief h4")).toHaveText("Done");
    await expect(adaCard.locator(".standup-brief strong")).toHaveText("Shipped");
    await expect(adaCard.locator(".standup-brief code")).toHaveText("tests");
    await expect(adaCard.locator(".chat-image")).toBeVisible();
    await expect(adaCard.locator(".chat-image figcaption")).toContainText("Screenshot");
    await expect(adaCard).toContainText("Read-only brief, written by the agent and kept as a file.");
    const download = adaCard.locator("a.standup-download");
    await expect(download).toHaveAttribute("href", "/v1/standup-updates/u2/markdown");
    await expect(download).toHaveAttribute("download", "ada-standup-2026-12-17.md");
    await expect(download).toHaveAttribute("aria-label", "Download Ada standup as Markdown");
    await expect(download).toContainText(".md");

    // Switching author updates the persistent reader only, with safe markdown.
    await bramButton.click();
    await expect(bramButton).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-testid="standup-update"][data-update="u2"]')).toHaveCount(0);
    const bramCard = page.locator('[data-testid="standup-update"][data-update="u1"]');
    await expect(bramCard).toBeVisible();
    await expect(bramCard).toContainText("Bram");
    await expect(bramCard.locator("script")).toHaveCount(0);
    await expect(bramCard.locator('a[href^="javascript"]')).toHaveCount(0);
    await expect(bramCard).toContainText("<script>alert(1)</script>");
    await expect(bramCard.locator('a[href="https://example.com"]')).toHaveText("docs");
    await expect(bramCard.locator("a.standup-download")).toHaveAttribute("href", "/v1/standup-updates/u1/markdown");

    // Switching history period switches the context tabs and reader.
    await previousItem.click();
    const period = page.locator('[data-testid="standup-period"]');
    await expect(period).toHaveAttribute("data-period", PREVIOUS_START);
    await expect(period).toHaveAttribute("data-current", "false");
    await expect(page.getByTestId("standup-author")).toHaveCount(1);
    await expect(page.locator('[data-testid="standup-author"][data-author="operator"]')).toContainText("Operator");
    const oldCard = page.locator('[data-testid="standup-update"][data-update="u0"]');
    await expect(oldCard).toContainText("Operator");
    await expect(oldCard).toContainText("Short operator brief");
    await expect(page.getByTestId("standup-reader")).toHaveAttribute("aria-label", /Standup brief reader\. Operator/);

    // Back to the current standup: default author is selected again.
    await currentItem.click();
    await expect(period).toHaveAttribute("data-period", CURRENT_START);
    await expect(page.locator('[data-testid="standup-update"][data-update="u2"]')).toBeVisible();
    await expect(page.getByTestId("standup-error")).toHaveCount(0);
    expect(api.requests.some(request => request.method === "POST")).toBe(false);
  });

  test("author lens lists authors across periods and switches briefs with the tabs and rows", async ({page}) => {
    const api = await stub(page, {payload: multiBriefFixture()});
    await page.goto(HARNESS);
    await page.getByTestId("standup-lens-author").click();
    await expect(page.getByTestId("standup-lens-author")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("standup-lens-period")).toHaveAttribute("aria-selected", "false");
    await expect(page.getByTestId("standup-author-tabs")).toBeVisible();
    await expect(page.getByTestId("standup-author-tab")).toHaveCount(3);
    const adaTab = page.locator('[data-testid="standup-author-tab"][data-author="agent-1"]');
    const bramTab = page.locator('[data-testid="standup-author-tab"][data-author="agent-2"]');
    const operatorTab = page.locator('[data-testid="standup-author-tab"][data-author="operator"]');
    await expect(adaTab).toHaveAttribute("data-briefs", "2");
    await expect(adaTab).toContainText("Ada");
    await expect(adaTab).toContainText("Build · 2 briefs");
    await expect(adaTab).toHaveAttribute("aria-selected", "true");
    await expect(bramTab).toHaveAttribute("data-briefs", "1");
    await expect(operatorTab).toHaveAttribute("data-briefs", "1");
    await expect(page.getByTestId("standup-scope")).toContainText("2 briefs by Ada");

    // Ada has two briefs across two periods; newest is read first.
    await expect(page.getByTestId("standup-brief-row")).toHaveCount(2);
    const rowNew = page.locator('[data-testid="standup-brief-row"][data-brief="u2"]');
    const rowOld = page.locator('[data-testid="standup-brief-row"][data-brief="u3"]');
    await expect(rowNew).toHaveAttribute("aria-pressed", "true");
    await expect(rowNew).toContainText("Done");
    await expect(rowNew).toContainText("Current ·");
    await expect(rowOld).toContainText("Timer work");
    await expect(page.locator('[data-testid="standup-update"][data-update="u2"]')).toBeVisible();
    await expect(page.locator('[data-testid="standup-update"][data-update="u3"]')).toHaveCount(0);

    await rowOld.click();
    await expect(rowOld).toHaveAttribute("aria-pressed", "true");
    const olderBrief = page.locator('[data-testid="standup-update"][data-update="u3"]');
    await expect(olderBrief).toBeVisible();
    await expect(olderBrief).toContainText("Updated timer retry copy");
    await expect(olderBrief.locator("a.standup-download"))
      .toHaveAttribute("download", "ada-standup-2026-12-17.md");

    // Switching author tabs switches the rows and reader.
    await bramTab.click();
    await expect(bramTab).toHaveAttribute("aria-selected", "true");
    await expect(adaTab).toHaveAttribute("aria-selected", "false");
    await expect(page.getByTestId("standup-brief-row")).toHaveCount(1);
    await expect(page.locator('[data-testid="standup-update"][data-update="u1"]')).toContainText("Blocked");
    await expect(page.getByTestId("standup-scope")).toContainText("1 brief by Bram");

    await operatorTab.click();
    await expect(page.getByTestId("standup-brief-row")).toHaveCount(1);
    await expect(page.getByTestId("standup-brief-row")).toContainText("Standup brief");
    await expect(page.locator('[data-testid="standup-update"][data-update="u0"]')).toContainText("Short operator brief");

    // Back to the period lens: the same period history and reader return.
    await page.getByTestId("standup-lens-period").click();
    await expect(page.getByTestId("standup-lens-period")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("standup-history-item")).toHaveCount(2);
    await expect(page.getByTestId("standup-reader")).toBeVisible();
    expect(api.requests.some(request => request.method !== "GET")).toBe(false);
  });

  test("filter narrows the period author switcher and the author brief rows", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const filter = page.getByTestId("standup-filter");
    await filter.fill("Shipped");
    await expect(page.getByTestId("standup-filter-count")).toHaveText("1 of 2 match");
    await expect(page.getByTestId("standup-author")).toHaveCount(1);
    await expect(page.locator('[data-testid="standup-author"][data-author="agent-1"]')).toContainText("Ada");
    await expect(page.locator('[data-testid="standup-author"][data-author="agent-1"]')).toContainText("Build · 1 brief");
    await expect(page.locator('[data-testid="standup-update"][data-update="u2"]')).toBeVisible();
    await expect(page.getByTestId("standup-clear-filter")).toBeVisible();

    await filter.fill("zzz");
    await expect(page.getByTestId("standup-filter-count")).toHaveText("0 of 2 match");
    await expect(page.getByTestId("standup-author")).toHaveCount(0);
    await expect(page.getByTestId("standup-period")).toContainText("No authors match the current filter in this period.");
    await expect(page.getByTestId("standup-reader")).toContainText('No briefs match "zzz" in this period.');
    await page.getByRole("button", {name: "Clear filter"}).click();
    await expect(filter).toHaveValue("");
    await expect(page.getByTestId("standup-author")).toHaveCount(2);
    await expect(page.locator('[data-testid="standup-update"][data-update="u2"]')).toBeVisible();

    await page.getByTestId("standup-lens-author").click();
    await filter.fill("Blocked");
    await expect(page.getByTestId("standup-lens-author")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('[data-testid="standup-author-tab"][data-author="agent-1"]')).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("standup-brief-row")).toHaveCount(0);
    await expect(page.getByTestId("standup-reader")).toContainText('No briefs match "Blocked" in this author perspective.');
    await page.locator('[data-testid="standup-author-tab"][data-author="agent-2"]').click();
    await expect(page.getByTestId("standup-brief-row")).toHaveCount(1);
    await expect(page.getByTestId("standup-reader")).toContainText("waiting on API");
    await expect(page.getByTestId("standup-filter-count")).toHaveText("1 of 1 match");
    await page.getByTestId("standup-clear-filter").click();
    await expect(filter).toHaveValue("");
    await expect(page.locator('[data-testid="standup-update"][data-update="u1"]')).toBeVisible();
  });

  test("docked schedule drawer toggles while the reader keeps its place", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const toggle = page.getByTestId("standup-schedule-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toContainText("Every 15 min");
    await expect(page.getByTestId("standup-work")).not.toHaveClass(/is-collapsed/);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("standup-work")).toHaveClass(/is-collapsed/);
    await expect(page.getByTestId("standup-settings")).toBeHidden();
    await expect(page.locator('[data-testid="standup-update"][data-update="u2"]')).toBeVisible();
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("standup-settings")).toBeVisible();
    await expect(page.locator('[data-testid="standup-update"][data-update="u2"]')).toBeVisible();
  });

  test("preset and custom interval save through the settings route from the drawer", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const drawer = page.getByTestId("standup-settings");
    await drawer.getByRole("button", {name: "Every 30 min"}).click();
    await drawer.getByRole("button", {name: "Save schedule"}).click();
    await expect(page.getByTestId("standup-notice")).toContainText("Standup schedule saved");
    const put = api.requests.find(request => request.method === "PUT");
    expect(put?.path).toBe("projects/proj-1/standup-settings");
    expect(put?.body).toEqual({enabled: true, interval_minutes: 30, expected_revision: 1});
    await expect(page.getByTestId("standup-current")).toContainText("Every 30 min");

    await page.getByLabel("Interval minutes").fill("75");
    await drawer.getByRole("button", {name: "Save schedule"}).click();
    await expect.poll(() => api.requests.filter(request => request.method === "PUT").length).toBe(2);
    expect(api.requests.filter(request => request.method === "PUT")[1].body)
      .toEqual({enabled: true, interval_minutes: 75, expected_revision: 2});
    await expect(page.getByTestId("standup-current")).toContainText("Every 75 min");
  });

  test("invalid interval is refused locally and writes nothing", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const input = page.getByLabel("Interval minutes");
    await input.fill("0");
    await expect(page.getByTestId("standup-unsaved")).toHaveText("Unsaved schedule changes");
    await page.getByRole("button", {name: "Save schedule"}).click();
    await expect(page.getByTestId("standup-error"))
      .toContainText("Interval must be a whole number of minutes between 1 and 10080.");
    await expect(input).toHaveAttribute("aria-invalid", "true");
    expect(api.requests.filter(request => request.method === "PUT")).toHaveLength(0);

    await input.fill("30");
    await expect(page.getByTestId("standup-error")).toHaveCount(0);
    await expect(input).toHaveAttribute("aria-invalid", "false");
    await page.getByRole("button", {name: "Save schedule"}).click();
    await expect.poll(() => api.requests.filter(request => request.method === "PUT").length).toBe(1);
  });

  test("a stale schedule revision reports a conflict after reloading", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("standup-current")).toContainText("Every 15 min");
    api.payload.settings.revision = 9;
    await page.getByRole("button", {name: "Every 30 min"}).click();
    await page.getByRole("button", {name: "Save schedule"}).click();
    await expect(page.getByTestId("standup-error")).toContainText("schedule changed in another tab");
    const put = api.requests.find(request => request.method === "PUT");
    expect((put?.body as {expected_revision: number}).expected_revision).toBe(1);
  });

  test("save is disabled while the schedule matches the payload and enables on a change", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const save = page.getByRole("button", {name: "Save schedule"});
    await expect(save).toBeDisabled();
    await expect(page.getByTestId("standup-unsaved")).toHaveCount(0);
    await page.getByRole("button", {name: "Every 30 min"}).click();
    await expect(save).toBeEnabled();
    await expect(page.getByTestId("standup-unsaved")).toHaveText("Unsaved schedule changes");
  });

  test("start cycle now confirms before writing an explicit UTC anchor", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByRole("button", {name: "Start cycle now"}).click();
    const dialog = page.getByRole("dialog", {name: "Start a new standup cycle now?"});
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("moves the period boundary to now");
    expect(api.requests.filter(request => request.method === "PUT")).toHaveLength(0);
    await dialog.getByRole("button", {name: "Start cycle"}).click();
    await expect.poll(() => api.requests.filter(request => request.method === "PUT").length).toBe(1);
    const put = api.requests.find(request => request.method === "PUT");
    const body = put?.body as {anchor_at?: string; interval_minutes?: number; expected_revision?: number};
    expect(body.anchor_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(body.interval_minutes).toBe(15);
    expect(body.expected_revision).toBe(1);
  });

  test("no role gets a composer; agent and observer lock the schedule but still read briefs", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("standup-compose")).toHaveCount(0);
    await expect(page.locator("textarea")).toHaveCount(0);
    for (const testId of ["harness-agent-role", "harness-observer-role"]) {
      await page.getByTestId(testId).click();
      await expect(page.getByTestId("standup-readonly")).toBeVisible();
      await expect(page.getByTestId("standup-compose")).toHaveCount(0);
      await expect(page.locator("textarea")).toHaveCount(0);
      await expect(page.getByRole("button", {name: "Save schedule"})).toBeDisabled();
      await expect(page.getByRole("button", {name: "Start cycle now"})).toBeDisabled();
      await expect(page.getByLabel("Interval minutes")).toBeDisabled();
      await expect(page.getByTestId("standup-author")).toHaveCount(2);
      await expect(page.getByTestId("standup-update")).toHaveCount(1);
    }
    await expect(page.getByTestId("standup-readonly")).toContainText("only admin and human operator roles can change the cadence");
  });

  test("paused cadence keeps the standup history and briefs readable", async ({page}) => {
    const payload = fixture();
    payload.settings.enabled = false;
    const api = await stub(page, {payload});
    await page.goto(HARNESS);
    await expect(page.getByTestId("standup-paused")).toContainText("Standup cadence is paused");
    await expect(page.getByTestId("standup-compose")).toHaveCount(0);
    await expect(page.getByTestId("standup-history-item")).toHaveCount(2);
    await expect(page.getByTestId("standup-author")).toHaveCount(2);
    await expect(page.getByTestId("standup-update")).toHaveCount(1);
    expect(api.requests.some(request => request.method === "POST")).toBe(false);
  });

  test("opens the latest standup with briefs when the current period is empty", async ({page}) => {
    const payload = fixture({periods: [{
      period_start: PREVIOUS_START, period_end: PREVIOUS_END, updates: [
        update({id: "u0", period_start: PREVIOUS_START, period_end: PREVIOUS_END}),
      ],
    }]});
    await stub(page, {payload});
    await page.goto(HARNESS);
    await expect(page.getByTestId("standup-history-item")).toHaveCount(2);
    const currentItem = page.locator(`[data-testid="standup-history-item"][data-period="${CURRENT_START}"]`);
    await expect(currentItem).toHaveAttribute("data-current", "true");
    await expect(currentItem).toContainText("0 briefs");
    // The reader defaults to the most recent period that actually has briefs.
    await expect(page.locator('[data-testid="standup-period"]')).toHaveAttribute("data-period", PREVIOUS_START);
    await expect(page.locator('[data-testid="standup-update"][data-update="u0"]')).toBeVisible();

    // Selecting the empty current period is honest about having no briefs.
    await currentItem.click();
    const period = page.locator('[data-testid="standup-period"]');
    await expect(period).toHaveAttribute("data-period", CURRENT_START);
    await expect(period).toContainText("No briefs yet for this period.");
    await expect(page.getByTestId("standup-author")).toHaveCount(0);
    await expect(page.getByTestId("standup-reader")).toContainText("No briefs yet for this period.");
  });

  test("empty standup state is explicit and failed reads clear stale briefs", async ({page}) => {
    await stub(page, {payload: fixture({periods: []})});
    await page.goto(HARNESS);
    await expect(page.getByTestId("standup-empty")).toContainText("No standup briefs have been written yet");
    await expect(page.getByTestId("standup-history")).toHaveCount(0);
    await expect(page.getByTestId("standup-compose")).toHaveCount(0);
    await expect(page.getByTestId("standup-error")).toHaveCount(0);
    await expect(page.getByTestId("standup-settings")).toBeVisible();

    const state: StubState = {payload: fixture()};
    await page.unroute("**/v1/**");
    await page.goto(HARNESS);
    await stub(page, state);
    await expect(page.getByTestId("standup-update")).toHaveCount(1);
    await expect(page.getByTestId("standup-history-item")).toHaveCount(2);
    state.fail = true;
    await page.getByTestId("harness-refresh").click();
    await expect(page.getByTestId("standup-error")).toContainText("boom");
    await expect(page.getByTestId("standup-update")).toHaveCount(0);
    await expect(page.getByTestId("standup-history")).toHaveCount(0);
  });

  test("empty standup copy names the human next step, not an API route", async ({page}) => {
    await stub(page, {payload: fixture({periods: []})});
    await page.goto(HARNESS);
    const empty = page.getByTestId("standup-empty");
    await expect(empty).toBeVisible();
    await expect(empty).not.toContainText("/v1/");
    await expect(empty).toContainText("Agents publish their own standup briefs");
  });

  test("fits phone and desktop widths with docked drawer geometry and no horizontal overflow", async ({page}) => {
    for (const width of [390, 1280]) {
      await page.setViewportSize({width, height: width === 390 ? 844 : 900});
      await page.unroute("**/v1/**");
      await stub(page, {payload: fixture()});
      await page.goto(HARNESS);
      await expect(page.getByTestId("standup-history-item")).toHaveCount(2);
      await expect(page.getByTestId("standup-author")).toHaveCount(2);
      await expect(page.getByTestId("standup-update")).toHaveCount(1);
      await expect(page.getByTestId("standup-lens")).toBeVisible();
      await expect(page.getByTestId("standup-reader")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
        .toBeLessThanOrEqual(0);
      const contextBox = await page.locator(".standup-context").boundingBox();
      const drawerBox = await page.getByTestId("standup-settings").boundingBox();
      expect(contextBox).not.toBeNull();
      expect(drawerBox).not.toBeNull();
      if (!contextBox || !drawerBox) continue;
      if (width === 1280) {
        expect(drawerBox.x).toBeGreaterThan(contextBox.x + contextBox.width - 1);
        expect(drawerBox.width).toBeGreaterThan(300);
        expect(drawerBox.width).toBeLessThan(360);
        expect(Math.abs(drawerBox.y - contextBox.y)).toBeLessThan(30);
      } else {
        expect(drawerBox.y).toBeGreaterThanOrEqual(contextBox.y + contextBox.height - 1);
        expect(drawerBox.x).toBeGreaterThanOrEqual(0);
        expect(drawerBox.x + drawerBox.width).toBeLessThanOrEqual(390);
      }
    }
  });

  test("page header uses the shared surface-head primitive", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const head = page.locator(".surface-head");
    await expect(head).toBeVisible();
    const metrics = await head.locator("h2").evaluate(el => {
      const cs = getComputedStyle(el);
      const icon = el.querySelector("svg")!.getBoundingClientRect();
      return {fontSize: cs.fontSize, lineHeight: cs.lineHeight, weight: cs.fontWeight,
        display: cs.display, iconWidth: icon.width, iconHeight: icon.height};
    });
    expect(metrics.fontSize).toBe("24px");
    expect(parseFloat(metrics.lineHeight)).toBeCloseTo(30, 0);
    expect(metrics.weight).toBe("600");
    expect(metrics.display).toBe("flex");
    expect([metrics.iconWidth, metrics.iconHeight]).toEqual([20, 20]);
  });

  test("operator triage opens the intake drawer from a brief and creates a task", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("standup-update")).toHaveCount(1);
    const trigger = page.getByTestId("standup-triage");
    await expect(trigger).toBeVisible();
    await expect(trigger).toHaveText("Draft task");
    await trigger.click();
    await expect(page.getByTestId("intake-title")).toHaveValue("Drafted from brief");
    const draft = api.requests.find(request => request.path === "projects/proj-1/intake:draft");
    expect(draft).toEqual({
      method: "POST", path: "projects/proj-1/intake:draft",
      body: {source: {kind: "standup_update", id: "u2", revision: 1}},
    });
    await page.getByTestId("intake-submit").click();
    await expect(page.getByTestId("intake-created")).toContainText("task_intake_1");
    await expect(page.getByTestId("intake-created")).toContainText("Task queued; nothing was dispatched.");
    const create = api.requests.find(request => request.path === "projects/proj-1/intake:create-task");
    expect(create).toEqual({
      method: "POST", path: "projects/proj-1/intake:create-task",
      body: {
        source: {kind: "standup_update", id: "u2", revision: 1},
        expected_source_revision: 1,
        title: "Drafted from brief",
        description: "Brief details",
        priority: "medium",
        scope_ids: [],
        required_capabilities: ["followup"],
      },
    });
  });

  test("triage is visible for admin on a brief", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS + "?role=admin");
    await expect(page.getByTestId("standup-update")).toHaveCount(1);
    await expect(page.getByTestId("standup-triage")).toBeVisible();
  });

  for (const role of ["observer", "agent"]) {
    test(`triage is hidden for ${role} on a brief`, async ({page}) => {
      const api = await stub(page, {payload: fixture()});
      await page.goto(`${HARNESS}?role=${role}`);
      await expect(page.getByTestId("standup-update")).toHaveCount(1);
      await expect(page.getByTestId("standup-triage")).toHaveCount(0);
      expect(api.requests.some(request => request.path.includes("intake:"))).toBe(false);
    });
  }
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
    if (request.method() === "GET" && /^chat-images\//.test(path)) {
      return route.fulfill({status: 200, contentType: "image/png", body: PNG});
    }
    if (request.method() === "POST" && /^projects\/[^/]+\/intake:draft$/.test(path)) {
      const payload = body as {source?: {kind?: string; id?: string; revision?: number}};
      return ok(route, {
        source: payload.source,
        draft: {
          title: "Drafted from brief", description: "Brief details",
          suggested_priority: "medium", required_capabilities: ["followup"],
          note: "Draft only. No task was created.",
        },
      });
    }
    if (request.method() === "POST" && /^projects\/[^/]+\/intake:create-task$/.test(path)) {
      return ok(route, {id: "task_intake_1"});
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
