import {test, expect, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {
  CANVAS_HEIGHT, CANVAS_WIDTH, WHITEBOARD_COLORS, WHITEBOARD_DEFAULT_VIEWS,
  asWhiteboardPayload, clampNotePosition, countNotesByColor, nextNoteColor,
  nextNotePosition, noteMatchesText,
  type WhiteboardNote, type WhiteboardPayload,
} from "../src/whiteboard-model";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5232;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/whiteboard.html`;
let harness: ChildProcess | null = null;

function note(over: Partial<WhiteboardNote> = {}): WhiteboardNote {
  return {
    id: "n1", project_id: "proj-1", text: "Sketch the flow", color: "yellow",
    x: 40, y: 40, width: 240, height: 170, revision: 1,
    created_at: "2026-12-17T10:00:00Z", ...over,
  };
}

function fixture(over: Partial<WhiteboardPayload> = {}): WhiteboardPayload {
  const notes = over.notes ?? [note(), note({id: "n2", text: "Question?", color: "blue", x: 320, y: 40})];
  const by_color: Record<string, number> = {yellow: 0, blue: 0, pink: 0, green: 0, purple: 0, orange: 0};
  for (const item of notes) by_color[item.color] = (by_color[item.color] ?? 0) + 1;
  return {
    project_id: "proj-1", notes, counts: {total: notes.length, by_color},
    limits: {notes: 500}, truncated: false, generated_at: 1_700_000_000,
    snapshot_cursor: "b".repeat(64), ...over,
  };
}

test.describe("whiteboard contracts", () => {
  test("position helpers clamp inside the canvas and stagger new notes", () => {
    expect(clampNotePosition(-5, -10, 240, 170)).toEqual({x: 0, y: 0});
    expect(clampNotePosition(99999, 99999, 240, 170))
      .toEqual({x: CANVAS_WIDTH - 240, y: CANVAS_HEIGHT - 170});
    expect(nextNotePosition(0)).toEqual({x: 40, y: 40});
    expect(nextNotePosition(1).x).toBeGreaterThan(nextNotePosition(0).x);
    expect(nextNotePosition(5).y).toBeGreaterThan(nextNotePosition(0).y);
    expect(asWhiteboardPayload(fixture())).not.toBeNull();
    expect(asWhiteboardPayload({notes: "no"})).toBeNull();
  });

  test("perspective defaults and color helpers derive from real notes", () => {
    expect(WHITEBOARD_DEFAULT_VIEWS.all).toBe("canvas");
    for (const color of WHITEBOARD_COLORS) expect(WHITEBOARD_DEFAULT_VIEWS[color]).toBe("list");
    const notes = [note(), note({id: "n2", color: "blue"})];
    expect(countNotesByColor(notes)).toEqual({
      yellow: 1, blue: 1, pink: 0, green: 0, purple: 0, orange: 0,
    });
    expect(nextNoteColor(notes, "all")).toBe("pink");
    expect(nextNoteColor(notes, "blue")).toBe("blue");
    expect(noteMatchesText(notes[0], "flow")).toBe(true);
    expect(noteMatchesText(notes[0], "zzz")).toBe(false);
    expect(noteMatchesText(notes[0], "   ")).toBe(true);
    expect(noteMatchesText(notes[0], "draft", "my draft")).toBe(true);
  });
});

test.describe("whiteboard (isolated harness)", () => {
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

  test("renders notes with position, color and text", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("wb-total")).toHaveText("2");
    const first = page.locator('[data-testid="wb-note"][data-note="n1"]');
    await expect(first).toHaveAttribute("data-color", "yellow");
    await expect(first).toHaveCSS("left", "40px");
    await expect(first).toHaveCSS("top", "40px");
    await expect(first.locator("textarea")).toHaveValue("Sketch the flow");
    await expect(page.getByTestId("wb-note")).toHaveCount(2);
    await expect(page.getByTestId("wb-error")).toHaveCount(0);
  });

  test("adds a note at the next staggered position with a cycled color", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByRole("button", {name: "Add note"}).click();
    await expect(page.getByTestId("wb-note")).toHaveCount(3);
    await expect(page.getByTestId("wb-total")).toHaveText("3");
    const create = api.requests.find(request => request.method === "POST"
      && request.path.endsWith("/whiteboard-notes"));
    expect(create?.body).toMatchObject({text: "", color: "pink"});
    const newest = page.getByTestId("wb-note").last();
    await expect(newest).toHaveAttribute("data-color", "pink");
  });

  test("text saves on blur with the current revision", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const first = page.locator('[data-testid="wb-note"][data-note="n1"]');
    const textarea = first.locator("textarea");
    await textarea.fill("Updated note");
    await page.getByTestId("wb-total").click();
    await expect.poll(() => api.requests.filter(request => request.method === "PATCH").length).toBe(1);
    const patch = api.requests.find(request => request.method === "PATCH");
    expect(patch?.path).toBe("whiteboard-notes/n1");
    expect(patch?.body).toMatchObject({expected_revision: 1, text: "Updated note"});
    await expect(first.locator("textarea")).toHaveValue("Updated note");
  });

  test("color changes and keyboard nudges persist without dragging", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const first = page.locator('[data-testid="wb-note"][data-note="n1"]');
    await first.getByLabel("Note color").selectOption("green");
    await expect(first).toHaveAttribute("data-color", "green");
    await expect.poll(() => api.requests.filter(request => request.method === "PATCH").length).toBe(1);
    expect(api.requests.find(request => request.method === "PATCH")?.body)
      .toMatchObject({expected_revision: 1, color: "green"});

    await first.focus();
    await page.keyboard.press("ArrowRight");
    await expect(first).toHaveCSS("left", "50px");
    await expect.poll(() => api.requests.filter(request => request.method === "PATCH").length).toBe(2);
    const nudge = api.requests.filter(request => request.method === "PATCH")[1];
    expect(nudge.body).toMatchObject({expected_revision: 2, x: 50, y: 40});
    await first.focus();
    await page.keyboard.press("Shift+ArrowDown");
    await expect(first).toHaveCSS("top", "80px");
  });

  test("dragging the grip patches the final position once", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const first = page.locator('[data-testid="wb-note"][data-note="n1"]');
    const grip = first.getByTestId("wb-grip");
    const box = await grip.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width / 2 + 60, box!.y + box!.height / 2 + 45, {steps: 4});
    await page.mouse.up();
    await expect.poll(() => api.requests.filter(request => request.method === "PATCH").length).toBe(1);
    const patch = api.requests.find(request => request.method === "PATCH");
    expect(patch?.body).toMatchObject({expected_revision: 1});
    expect((patch?.body as {x: number}).x).toBeGreaterThan(90);
    expect((patch?.body as {y: number}).y).toBeGreaterThan(75);
    await expect(first).toHaveCSS("left", "100px");
  });

  test("delete opens the shared confirm dialog and removes the note", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const first = page.locator('[data-testid="wb-note"][data-note="n1"]');
    await first.getByRole("button", {name: "Delete note"}).click();
    const dialog = page.getByRole("dialog", {name: "Delete this note?"});
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", {name: "Cancel"})).toBeFocused();
    await dialog.getByRole("button", {name: "Delete note"}).click();
    await expect(page.getByTestId("wb-note")).toHaveCount(1);
    const remove = api.requests.find(request => request.method === "DELETE");
    expect(remove?.path).toBe("whiteboard-notes/n1");
    expect(remove?.body).toEqual({expected_revision: 1});
  });

  test("blur save and arrow nudge are both sent while a save is in flight", async ({page}) => {
    const api = await stub(page, {payload: fixture(), delayPatch: 150});
    await page.goto(HARNESS);
    const first = page.locator('[data-testid="wb-note"][data-note="n1"]');
    await first.locator("textarea").fill("Fast edit");
    await first.focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => api.requests.filter(request => request.method === "PATCH").length, {timeout: 4000})
      .toBe(2);
    const patches = api.requests.filter(request => request.method === "PATCH");
    expect(patches[0].body).toMatchObject({expected_revision: 1, text: "Fast edit"});
    expect(patches[1].body).toMatchObject({expected_revision: 2, x: 50, y: 40});
    await expect(first).toHaveCSS("left", "50px");
    await expect(first.locator("textarea")).toHaveValue("Fast edit");
  });

  test("failed save clears the rejected draft and restores canonical text", async ({page}) => {
    const state: StubState = {payload: fixture(), failPatch: true};
    await stub(page, state);
    await page.goto(HARNESS);
    const first = page.locator('[data-testid="wb-note"][data-note="n1"]');
    await first.locator("textarea").fill("Rejected edit");
    await page.getByTestId("wb-total").click();
    await expect(page.getByTestId("wb-error")).toContainText("patch failed");
    await expect(first.locator("textarea")).toHaveValue("Sketch the flow");
  });

  test("observer role is read-only on notes and add controls", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByTestId("harness-observer-role").click();
    await expect(page.getByTestId("wb-readonly")).toContainText("Observer view is read-only");
    await expect(page.getByRole("button", {name: "Add note"})).toBeDisabled();
    const first = page.locator('[data-testid="wb-note"][data-note="n1"]');
    await expect(first).toHaveAttribute("data-readonly", "true");
    await expect(first.locator("textarea")).not.toBeEditable();
    await expect(first.getByLabel("Note color")).toBeDisabled();
    await expect(first.getByRole("button", {name: "Delete note"})).toHaveCount(0);
  });

  test("failed reads clear notes and project switches report errors", async ({page}) => {
    const state: StubState = {payload: fixture(), failProject: "proj-2"};
    await stub(page, state);
    await page.goto(HARNESS);
    await expect(page.getByTestId("wb-note")).toHaveCount(2);
    await page.getByTestId("harness-switch-project").click();
    await expect(page.getByTestId("wb-note")).toHaveCount(0);
    await expect(page.getByTestId("wb-error")).toBeVisible();

    const fresh: StubState = {payload: fixture()};
    await page.unroute("**/v1/**");
    await page.goto(HARNESS);
    await stub(page, fresh);
    await expect(page.getByTestId("wb-note")).toHaveCount(2);
    fresh.fail = true;
    await page.getByTestId("harness-refresh").click();
    await expect(page.getByTestId("wb-error")).toContainText("boom");
    await expect(page.getByTestId("wb-note")).toHaveCount(0);
  });

  test("phone width renders notes without document overflow", async ({page}) => {
    await page.setViewportSize({width: 390, height: 844});
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("wb-note")).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
      .toBeLessThanOrEqual(0);
    expect(await page.locator('[data-testid="wb-viewport"]').evaluate(
      element => element.scrollWidth <= element.clientWidth)).toBe(true);
  });

  test("empty whiteboard has a dashed empty state and no overflow at phone width", async ({page}) => {
    await page.setViewportSize({width: 390, height: 844});
    await stub(page, {payload: fixture({notes: []})});
    await page.goto(HARNESS);
    await expect(page.getByTestId("wb-empty")).toContainText("The whiteboard is empty");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
      .toBeLessThanOrEqual(0);
  });

  test("notes do not print raw revision ids", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("wb-note").first()).toBeVisible();
    await expect(page.getByTestId("wb-note").first()).not.toContainText("r1");
  });

  test("a failed board read renders one inline alert and clears it on a good refresh", async ({page}) => {
    const state: StubState = {payload: fixture(), fail: true};
    await stub(page, state);
    await page.goto(HARNESS);
    await expect(page.getByTestId("wb-error")).toBeVisible();
    await expect(page.locator('[role="alert"]')).toHaveCount(1);
    state.fail = false;
    await page.getByTestId("whiteboard").getByRole("button", {name: "Refresh"}).click();
    await expect(page.getByTestId("wb-error")).toHaveCount(0);
    await expect(page.locator('[role="alert"]')).toHaveCount(0);
  });

  test("whiteboard note metadata is opaque 11px and clears AA on every note colour", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const meta = page.locator('[data-testid="wb-note"][data-note="n1"] .wb-note-meta');
    const style = await meta.evaluate(el => {
      const cs = getComputedStyle(el);
      return {size: cs.fontSize, color: cs.color};
    });
    expect(style).toEqual({size: "11px", color: "rgb(47, 52, 64)"});
    const css = readFileSync(resolve("src/whiteboard.css"), "utf8");
    const notes = [...css.matchAll(/\.wb-note-card\[data-color="[a-z]+"\]\s*\{\s*background:\s*(#[0-9a-f]{6})/g)]
      .map(match => match[1]);
    expect(notes).toHaveLength(6);
    const channels = (hex: string) => {
      const raw = hex.replace("#", "");
      return [0, 2, 4].map(offset => parseInt(raw.slice(offset, offset + 2), 16) / 255)
        .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
    };
    const lum = (hex: string) => { const [r, g, b] = channels(hex); return r * .2126 + g * .7152 + b * .0722; };
    for (const note of notes) {
      const [hi, lo] = [lum(note), lum("#2f3440")].sort((a, b) => b - a);
      expect((hi + .05) / (lo + .05), note).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("fit mode keeps a six-note board inside a 390px viewport and shows save state", async ({page}) => {
    const notes = Array.from({length: 6}, (_, index) => note({id: `n${index + 1}`, text: `Note ${index + 1}`,
      x: 40 + index * 240, y: 40 + (index % 3) * 220}));
    await stub(page, {payload: fixture({notes})});
    await page.setViewportSize({width: 390, height: 844});
    await page.goto(HARNESS);
    const viewport = page.getByTestId("wb-viewport");
    await expect(viewport).toBeVisible();
    await expect(page.getByRole("button", {name: "Fit board width"})).toHaveAttribute("aria-pressed", "true");
    const right = await viewport.evaluate(el => el.getBoundingClientRect().right);
    for (const card of await page.getByTestId("wb-note").all()) {
      const left = await card.evaluate(el => el.getBoundingClientRect().left);
      expect(left).toBeGreaterThanOrEqual(0);
      expect(left).toBeLessThan(right);
    }
    const first = page.getByTestId("wb-note").first();
    await expect(first).toHaveAttribute("aria-describedby", "wb-move-hint");
    await expect(page.locator("#wb-move-hint")).toContainText("Arrow keys move this note");
    const text = first.locator("textarea");
    await text.fill("Changed note");
    await expect(first.getByTestId("wb-save-state")).toHaveText("Unsaved");
    await text.blur();
    await expect(first.getByTestId("wb-save-state")).toHaveText("Saved");
    await page.getByRole("button", {name: "Zoom out"}).click();
    await expect(page.getByRole("button", {name: "Fit board width"})).toHaveAttribute("aria-pressed", "false");
  });

  test("the note textarea shows a visible focus ring", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const textarea = page.getByTestId("wb-note").first().locator("textarea");
    await textarea.focus();
    const ring = await textarea.evaluate(el => {
      const style = getComputedStyle(el);
      return {shadow: style.boxShadow, outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth};
    });
    expect(ring.shadow !== "none" || (ring.outlineStyle !== "none" && parseFloat(ring.outlineWidth) > 0))
      .toBe(true);
  });

  test("perspective tabs show real color counts, default views and keyboard navigation", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const tabs = page.getByTestId("wb-persp-tabs");
    await expect(tabs).toHaveAttribute("role", "tablist");
    await expect(page.getByTestId("wb-tab-all")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("wb-tab-all").locator(".wb-ptab-count")).toHaveText("2");
    await expect(page.getByTestId("wb-tab-yellow").locator(".wb-ptab-count")).toHaveText("1");
    await expect(page.getByTestId("wb-tab-blue").locator(".wb-ptab-count")).toHaveText("1");
    await expect(page.getByTestId("wb-tab-pink").locator(".wb-ptab-count")).toHaveText("0");
    await expect(page.getByTestId("wb-tab-pink").locator(".wb-ptab-count")).toHaveClass(/is-zero/);
    await expect(page.getByTestId("wb-view-canvas")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("wb-view-list")).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("wb-lens")).toHaveText("All notes · 2 notes");

    await page.getByTestId("wb-tab-blue").click();
    await expect(page.getByTestId("wb-tab-blue")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("wb-view-list")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("wb-view-canvas")).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("wb-list")).toBeVisible();
    await expect(page.getByTestId("wb-lens")).toHaveText("Blue spotlight · 1 of 2 notes");
    await expect(page.getByTestId("wb-new-color-name")).toHaveText("Blue");
    await expect(page.locator('[data-testid="wb-note"][data-note="n2"]'))
      .toHaveAttribute("data-list-scope", "focused");
    await expect(page.getByTestId("wb-list-others")).toContainText("Other notes in this project · 1");

    await page.getByTestId("wb-tab-all").click();
    await expect(page.getByTestId("wb-view-canvas")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("wb-viewport")).toBeVisible();

    await page.getByTestId("wb-tab-all").focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("wb-tab-yellow")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("wb-tab-yellow")).toBeFocused();
  });

  test("view switcher renders Canvas, Board and List without mutating notes", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("wb-viewport")).toBeVisible();
    await expect(page.getByTestId("wb-minimap")).toBeVisible();
    await expect(page.getByTestId("wb-minimap").locator(".wb-mini-note")).toHaveCount(2);

    await page.getByTestId("wb-view-board").click();
    await expect(page.getByTestId("wb-view-board")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("wb-board")).toBeVisible();
    await expect(page.locator("[data-lane]")).toHaveCount(6);
    await expect(page.getByTestId("wb-lane-yellow").locator(".wb-lane-count")).toHaveText("1");
    await expect(page.getByTestId("wb-lane-yellow").locator('[data-testid="wb-note"]')).toHaveCount(1);
    await expect(page.getByTestId("wb-lane-pink")).toContainText("No pink notes yet");
    await expect(page.getByTestId("wb-viewport")).toHaveCount(0);
    await expect(page.getByRole("button", {name: "Fit board width"})).toBeDisabled();

    await page.getByTestId("wb-view-list").click();
    await expect(page.getByTestId("wb-view-list")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("wb-list")).toBeVisible();
    await expect(page.locator(".wb-list-head")).toBeVisible();
    await expect(page.getByTestId("wb-list").locator('[data-testid="wb-note"]')).toHaveCount(2);
    await expect(page.getByTestId("wb-lens")).toContainText("All notes · 2 notes");

    await page.getByTestId("wb-view-canvas").click();
    await expect(page.getByTestId("wb-view-canvas")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("wb-viewport")).toBeVisible();
    expect(api.requests.filter(request => request.method !== "GET")).toHaveLength(0);
  });

  test("text filter recedes non-matches, reports hidden rows and shows an empty state", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const filter = page.getByTestId("wb-filter");
    await filter.fill("question");
    await expect(page.getByTestId("wb-filter-count")).toHaveText("1 of 2");
    const first = page.locator('[data-testid="wb-note"][data-note="n1"]');
    const second = page.locator('[data-testid="wb-note"][data-note="n2"]');
    await expect(first).toHaveClass(/is-receded/);
    await expect(second).not.toHaveClass(/is-receded/);
    await expect(second).toHaveClass(/is-spot/);

    await page.getByTestId("wb-view-list").click();
    await expect(page.getByTestId("wb-list").locator('[data-testid="wb-note"]')).toHaveCount(1);
    await expect(page.getByTestId("wb-list-hidden")).toContainText("1 note hidden by the filter");

    await filter.fill("zzz");
    const empty = page.getByTestId("wb-no-results");
    await expect(empty).toContainText('No notes match "zzz".');
    await expect(empty).toContainText("0 of 2 notes contain that text");
    await expect(page.getByTestId("wb-note")).toHaveCount(0);
    await expect(page.locator('[role="alert"]')).toHaveCount(0);

    await empty.getByRole("button", {name: "Clear filter"}).click();
    await expect(page.getByTestId("wb-no-results")).toHaveCount(0);
    await expect(page.getByTestId("wb-filter")).toHaveValue("");
    await expect(page.getByTestId("wb-filter-count")).toHaveCount(0);
    await expect(page.getByTestId("wb-list").locator('[data-testid="wb-note"]')).toHaveCount(2);
  });

  test("color perspective presets add color and empty perspectives can add or show all", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByTestId("wb-tab-pink").click();
    await expect(page.getByTestId("wb-view-list")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("wb-perspective-empty")).toContainText("No pink notes yet.");
    await expect(page.getByTestId("wb-new-color-name")).toHaveText("Pink");
    await expect(page.getByTestId("wb-lens")).toHaveText("Pink spotlight · 0 of 2 notes");

    await page.getByTestId("wb-perspective-empty").getByRole("button", {name: "Show all notes"}).click();
    await expect(page.getByTestId("wb-tab-all")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("wb-view-canvas")).toHaveAttribute("aria-pressed", "true");

    await page.getByTestId("wb-tab-blue").click();
    await expect(page.getByTestId("wb-list")).toBeVisible();
    await expect(page.getByTestId("wb-new-color-name")).toHaveText("Blue");
    await expect(page.getByTestId("wb-new-color-sw")).toHaveAttribute("data-color", "blue");
    await page.getByRole("button", {name: "Add note"}).click();
    await expect.poll(() => api.requests.filter(request => request.method === "POST").length).toBe(1);
    const create = api.requests.find(request => request.method === "POST");
    expect(create?.body).toMatchObject({text: "", color: "blue"});
    await expect(page.getByTestId("wb-tab-blue").locator(".wb-ptab-count")).toHaveText("2");
    await expect(page.getByTestId("wb-tab-all").locator(".wb-ptab-count")).toHaveText("3");
    await expect(page.getByTestId("wb-total")).toHaveText("3");
    await expect(page.getByTestId("wb-list").locator('[data-testid="wb-note"]')).toHaveCount(3);
  });

  test("observer can switch perspectives and views but writes stay disabled", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByTestId("harness-observer-role").click();
    await expect(page.getByTestId("wb-readonly")).toContainText("Observer view is read-only");
    await page.getByTestId("wb-tab-blue").click();
    await expect(page.getByTestId("wb-view-list")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", {name: "Add note"})).toBeDisabled();
    await expect(page.getByRole("button", {name: "+ Add blue note"})).toBeDisabled();
    const row = page.locator('[data-testid="wb-note"][data-note="n2"]');
    await expect(row).toHaveAttribute("data-readonly", "true");
    await expect(row.getByLabel("Note color")).toBeDisabled();
    await expect(row.locator("textarea")).not.toBeEditable();
    await expect(row.getByRole("button", {name: "Delete note"})).toHaveCount(0);

    await page.getByTestId("wb-view-board").click();
    await expect(page.getByTestId("wb-lane-blue").getByRole("button", {name: "+ Add blue note"}))
      .toBeDisabled();
    await expect(page.getByTestId("wb-board").locator("textarea").first()).not.toBeEditable();
  });

  test("context tabs and toolbar stay overflow-free at desktop and phone widths", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("wb-persp-tabs")).toBeVisible();
    await expect(page.getByTestId("wb-toolbar")).toBeVisible();
    await expect(page.getByTestId("wb-viewport")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
      .toBeLessThanOrEqual(0);

    await page.setViewportSize({width: 390, height: 844});
    await expect(page.getByTestId("wb-persp-tabs")).toBeVisible();
    await expect(page.getByTestId("wb-toolbar")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
      .toBeLessThanOrEqual(0);

    await page.getByTestId("wb-tab-yellow").click();
    await expect(page.getByTestId("wb-list")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
      .toBeLessThanOrEqual(0);
  });
});

type RequestRecord = {method: string; path: string; body: unknown};
type StubState = {payload: WhiteboardPayload; fail?: boolean; failPatch?: boolean; delayPatch?: number; failProject?: string; requests?: RequestRecord[]};
type Stubbed = Omit<StubState, "requests"> & {requests: RequestRecord[]};

async function stub(page: Page, state: StubState): Promise<Stubbed> {
  state.requests = state.requests ?? [];
  const requests = state.requests;
  await page.route("**/v1/**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/v1\//, "");
    let body: unknown = null;
    try { body = request.postDataJSON(); } catch { body = null; }
    requests.push({method: request.method(), path, body});
    if (state.fail) return fail(route, 500, "boom");
    if (request.method() === "GET" && /^projects\/[^/]+\/whiteboard$/.test(path)) {
      const project = decodeURIComponent(path.split("/")[1]);
      if (project === state.failProject) return fail(route, 404, "not found");
      return ok(route, {...state.payload, project_id: project});
    }
    if (request.method() === "POST" && /^projects\/[^/]+\/whiteboard-notes$/.test(path)) {
      const payload = body as Record<string, unknown>;
      const project = decodeURIComponent(path.split("/")[1]);
      const position = nextNotePosition(state.payload.notes.length);
      const created = note({
        ...payload, id: `new-${state.payload.notes.length + 1}`, project_id: project,
        text: String(payload.text ?? ""), color: (payload.color as WhiteboardNote["color"]) ?? "yellow",
        x: Number(payload.x ?? position.x), y: Number(payload.y ?? position.y),
        width: Number(payload.width ?? 240), height: Number(payload.height ?? 170), revision: 1,
      });
      state.payload.notes.push(created);
      state.payload.counts.total = state.payload.notes.length;
      state.payload.counts.by_color[created.color] = (state.payload.counts.by_color[created.color] ?? 0) + 1;
      return ok(route, created);
    }
    const patch = path.match(/^whiteboard-notes\/([^/]+)$/);
    if (request.method() === "PATCH" && patch) {
      if (state.delayPatch) await new Promise(resolve => setTimeout(resolve, state.delayPatch));
      if (state.failPatch) return fail(route, 500, "patch failed");
      const id = decodeURIComponent(patch[1]);
      const item = state.payload.notes.find(candidate => candidate.id === id);
      const payload = body as Record<string, unknown>;
      if (!item) return fail(route, 404, "not found");
      if (payload.expected_revision !== item.revision) return fail(route, 412, "revision conflict");
      Object.assign(item, payload);
      item.revision += 1;
      item.updated_at = "2026-12-17T11:00:00Z";
      return ok(route, item);
    }
    const remove = path.match(/^whiteboard-notes\/([^/]+)$/);
    if (request.method() === "DELETE" && remove) {
      const id = decodeURIComponent(remove[1]);
      const item = state.payload.notes.find(candidate => candidate.id === id);
      if (!item) return fail(route, 404, "not found");
      const payload = body as Record<string, unknown>;
      if (payload.expected_revision !== item.revision) return fail(route, 412, "revision conflict");
      state.payload.notes = state.payload.notes.filter(candidate => candidate.id !== id);
      state.payload.counts.total = state.payload.notes.length;
      return ok(route, {deleted: true, id});
    }
    return fail(route, 404, "not found");
  });
  return {...state, requests};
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
  throw new Error("whiteboard harness did not start");
}
