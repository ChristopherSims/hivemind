import {test, expect} from "@playwright/test";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {expectTabCurrent, openTab} from "./nav";

test("Inter loads locally and is inherited by text and controls", async ({page}) => {
  await page.goto("/");
  const fonts = await page.evaluate(async () => {
    const loaded = await document.fonts.load('400 14px "Inter Variable"', "Hivemind");
    return loaded.map(face => ({family: face.family, status: face.status}));
  });
  expect(fonts.length).toBeGreaterThan(0);
  expect(fonts.every(face => face.family.replace(/["']/g, "") === "Inter Variable" && face.status === "loaded")).toBeTruthy();
  for (const selector of ["body", "h1", "#credential", ".primary"]) {
    expect(await page.locator(selector).evaluate(element => getComputedStyle(element).fontFamily)).toContain("Inter Variable");
  }
  expect(await page.locator("body").evaluate(element => getComputedStyle(element).fontOpticalSizing)).toBe("auto");
  expect(await page.locator("body").evaluate(element => getComputedStyle(element).fontSynthesis)).toBe("none");
  const requests = await page.evaluate(() => performance.getEntriesByType("resource")
    .map(entry => entry.name).filter(name => name.includes(".woff2")));
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.every(url => new URL(url).origin === new URL(page.url()).origin)).toBeTruthy();
});

test("shared text, semantic, and agent tokens meet AA text contrast", () => {
  const css = readFileSync(resolve("src/tokens.css"), "utf8");
  const color = (name: string) => {
    const hex = css.match(new RegExp(`--${name}:\\s*#([\\da-f]{6});`, "i"))![1];
    const channels = [0, 2, 4].map(offset => parseInt(hex.slice(offset, offset + 2), 16) / 255)
      .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
    return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
  };
  for (const [foreground, background] of [["text", "bg"], ["muted", "surface"], ["muted", "raised"],
    ["accent-ink", "accent"], ["accent-ink", "accent-hover"], ["accent-text", "accent-surface"],
    ["success", "success-surface"], ["warning", "warning-surface"], ["danger", "danger-surface"],
    ...["blue", "teal", "violet", "coral", "green", "magenta", "nexus"].map(name => [`agent-${name}`, "surface"])]) {
    const values = [color(foreground), color(background)].sort((a, b) => b - a);
    expect((values[0] + .05) / (values[1] + .05)).toBeGreaterThanOrEqual(4.5);
  }
});

test("Bento theme tokens meet AA text contrast in light and dark", () => {
  const css = readFileSync(resolve("src/themes/bento.css"), "utf8");
  const block = (selector: string) => {
    const start = css.indexOf(selector);
    expect(start, `missing block ${selector}`).toBeGreaterThanOrEqual(0);
    const open = css.indexOf("{", start);
    const close = css.indexOf("}", open);
    return css.slice(open + 1, close);
  };
  const declarations = (body: string) => {
    const map: Record<string, string> = {};
    for (const match of body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) map[match[1]] = match[2].trim();
    return map;
  };
  const resolveValue = (map: Record<string, string>, name: string, depth = 0): string => {
    expect(depth, `var() cycle at --${name}`).toBeLessThan(8);
    const value = map[name];
    expect(value, `missing --${name}`).toBeTruthy();
    const ref = value.match(/^var\(--([a-z0-9-]+)\)$/);
    return ref ? resolveValue(map, ref[1], depth + 1) : value;
  };
  const luminance = (value: string) => {
    const hex = resolveHex(value);
    const channels = [0, 2, 4].map(offset => parseInt(hex.slice(offset, offset + 2), 16) / 255)
      .map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
    return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
  };
  const resolveHex = (value: string) => {
    const match = value.match(/^#([\da-f]{6})$/i);
    expect(match, `expected a 6-digit hex color, got ${value}`).not.toBeNull();
    return match![1];
  };
  const pairs: [string, string][] = [["text", "bg"], ["muted", "surface"], ["muted", "raised"],
    ["accent-ink", "accent"], ["accent-ink", "accent-hover"], ["accent-text", "accent-surface"],
    ["success", "success-surface"], ["warning", "warning-surface"], ["danger", "danger-surface"],
    ["info", "info-surface"],
    ...["blue", "teal", "violet", "coral", "green", "magenta", "nexus"].map(name => [`agent-${name}`, "surface"] as [string, string])];
  for (const [mode, selector] of [["light", ':root[data-ui-theme="bento"] {'],
    ["dark", ':root[data-ui-theme="bento"][data-theme="dark"] {']] as const) {
    const tokens = declarations(block(selector));
    for (const [foreground, background] of pairs) {
      const values = [luminance(resolveValue(tokens, foreground)), luminance(resolveValue(tokens, background))]
        .sort((a, b) => b - a);
      expect((values[0] + .05) / (values[1] + .05), `${mode} ${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});

for (const [width, height] of [[320, 740], [390, 844], [768, 1024], [1280, 900], [1920, 1080]]) {
  test(`workspace layout at ${width}px`, async ({page}, testInfo) => {
    await page.setViewportSize({width, height});
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const fixture = JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
    await page.goto("/");
    await page.getByLabel("Local human credential").fill(fixture.token);
    await page.getByRole("button", {name: "Open workspace"}).click();
    await expect(page.locator("header .connection")).toHaveText("Live");
    await expect(page.locator(".timeline")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    await expect(page.getByTestId("selected-destination")).toContainText("Selected destination: Main board");
    await expect(page.locator(".app-header .brand-hex")).toBeVisible();
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe("light");
    await expect(page.locator(".timeline-search [role='status']")).toContainText("loaded");
    await page.screenshot({path: testInfo.outputPath("workspace.png"), fullPage: true});
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    if (width <= 800) await page.getByRole("button", {name: "More shell actions"}).click();
    for (const name of ["Project", "Sign out"]) {
      const control = name === "Project" ? page.getByLabel(name, {exact: true})
        : page.getByRole("button", {name, exact: true});
      const box = await control.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    }
    if (width <= 800) await page.keyboard.press("Escape");
    expect(errors).toEqual([]);
    if (width <= 800) {
      const post = page.getByRole("button", {name: "Post to board", exact: true});
      await post.scrollIntoViewIfNeeded();
      const box = await post.boundingBox();
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.y + box!.height).toBeLessThanOrEqual(height);
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }
  });
}

test("the removed roster leaves no details tooltip and the palette reaches every agent by keyboard", async ({page}) => {
  const fixture = JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(fixture.token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("header .connection")).toHaveText("Live");
  await expect(page.locator("#agent-roster, .agent-roster, .roster-card, .roster-details-button")).toHaveCount(0);
  await expect(page.getByRole("button", {name: "Open agent roster", exact: true})).toHaveCount(0);
  await page.getByRole("button", {name: "Open command palette"}).click();
  const palette = page.getByRole("dialog", {name: "Command palette"});
  await expect(palette).toBeVisible();
  const input = palette.getByLabel("Filter commands");
  await expect(input).toBeFocused();
  for (const agent of fixture.agents) {
    await expect(palette.getByText(agent.display_name, {exact: true})).toBeVisible();
  }
  await input.fill(fixture.agents[0].display_name);
  await input.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect(page.locator(".tabs .agent-tab[aria-current='page']")).toContainText(fixture.agents[0].display_name);
});

test("keyboard navigation, empty search recovery, and reduced motion", async ({page}) => {
  const fixture = JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
  await page.emulateMedia({reducedMotion: "reduce"});
  await page.goto("/");
  await expect(page.getByRole("button", {name: "Open workspace"})).toBeDisabled();
  await page.getByLabel("Local human credential").fill(fixture.token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("header .connection")).toHaveText("Live");
  await page.locator(".skip-link").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#workspace")).toBeFocused();
  await page.getByLabel("Search this view", {exact: true}).fill("no-such-history-" + crypto.randomUUID());
  await page.getByRole("button", {name: "Search", exact: true}).click();
  await expect(page.getByRole("heading", {name: "No matching history."})).toBeVisible();
  await page.getByRole("button", {name: "Clear search", exact: true}).click();
  await expect(page.getByLabel("Search this view", {exact: true})).toHaveValue("");
  await openTab(page, "Agent conversations");
  await expectTabCurrent(page, "Agent conversations");
  await expect(page.getByTestId("selected-destination")).not.toContainText("Main board");
  expect(await page.getByRole("button", {name: "Post to board"}).evaluate(element => getComputedStyle(element).transitionDuration)).toBe("0s");
});

for (const width of [390, 1280]) {
  test(`memory and administration layout at ${width}px`, async ({page}, testInfo) => {
    await page.setViewportSize({width, height: 900});
    const fixture = JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
    await page.goto("/");
    await page.getByLabel("Local human credential").fill(fixture.token);
    await page.getByRole("button", {name: "Open workspace"}).click();
    await expect(page.locator("header .connection")).toHaveText("Live");
    for (const [name, selector] of [["Memory review", ".memory-workspace"], ["Administration", ".admin-workspace"]]) {
      await openTab(page, name);
      await expect(page.locator(selector)).toBeVisible();
      await expectTabCurrent(page, name);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
      await page.screenshot({path: testInfo.outputPath(`${name.replaceAll(" ", "-")}.png`), fullPage: true});
    }
  });
}

for (const width of [390, 1280]) {
  test(`additional workspaces fit the soft shell at ${width}px`, async ({page}, testInfo) => {
    await page.setViewportSize({width, height: 900});
    const fixture = JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
    await page.goto("/");
    await page.getByLabel("Local human credential").fill(fixture.token);
    await page.getByRole("button", {name: "Open workspace"}).click();
    await expect(page.locator("header .connection")).toHaveText("Live");
    for (const [name, selector] of [["Context explorer", ".context-explorer"], ["Operations", ".operations-dashboard"],
      ["Goals", ".goal-board"], ["Task board", ".taskboard-view"], ["Whiteboard", ".whiteboard-view"],
      ["Standup", ".standup-view"], ["Timers", ".timers-view"], ["Tasks & runs", ".trw"], ["Live studio", ".studio"]]) {
      await openTab(page, name);
      await expect(page.locator(selector)).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
      await page.screenshot({path: testInfo.outputPath(`${name.replaceAll(" ", "-")}.png`), fullPage: true});
    }
  });
}

test("type scale tokens exist with the documented px values", () => {
  const css = readFileSync(resolve("src/tokens.css"), "utf8");
  const expected: Record<string, number> = {
    "--text-2xs": 10, "--text-xs": 11, "--text-sm": 12, "--text-md": 13,
    "--text-base": 14, "--text-lg": 17, "--text-xl": 20, "--text-2xl": 24, "--text-3xl": 28,
  };
  const found: Record<string, number> = {};
  for (const name of Object.keys(expected)) {
    const match = css.match(new RegExp(`${name}:\\s*(\\d+)px;`));
    expect(match, `missing ${name}`).not.toBeNull();
    found[name] = Number(match![1]);
  }
  expect(found).toEqual(expected);
});

const SHELL_SHEETS = ["style.css", "board-unread.css", "contracts.css",
  "delivery-inspector.css", "quick-create.css", "optimistic-posts.css", "agent-details.css",
  "workspace-delete.css", "virtual-timeline.css", "mention-composer.css",
  "mention-feedback.css", "chat-images.css", "composer-attach.css", "task-budget.css",
  "agent-mention-prefill.css", "standalone-workfloor.css"];

test("shell stylesheets keep informative font sizes at 11px or above", () => {
  const offenders: string[] = [];
  for (const file of SHELL_SHEETS) {
    const css = readFileSync(resolve("src", file), "utf8");
    for (const match of css.matchAll(/font(?:-size)?:\s*(?:[a-z]+\s+)*([0-9.]+)px/g)) {
      if (parseFloat(match[1]) < 11) offenders.push(`${file}: ${match[0].trim()}`);
    }
  }
  expect(offenders).toEqual([]);
  const remOffenders: string[] = [];
  for (const file of PLANNING_SHEETS) {
    const css = readFileSync(resolve("src", file), "utf8");
    for (const match of css.matchAll(/font(?:-size)?:\s*[0-9.]+rem/g)) {
      remOffenders.push(`${file}: ${match[0].trim()}`);
    }
  }
  expect(remOffenders).toEqual([]);
});

const PLANNING_SHEETS = ["standup.css", "timers.css", "taskboard.css", "whiteboard.css",
  "goal-board.css", "handoff-inbox.css", "git-surface.css", "task-run-workspace.css"];
SHELL_SHEETS.push(...PLANNING_SHEETS);

const OPS_SHEETS = ["agent-studio.css", "thread-pane.css", "conflict-control-console.css",
  "operations-dashboard.css", "credential-management.css", "context-explorer.css",
  "privacy-audit.css"];
SHELL_SHEETS.push(...OPS_SHEETS);

test("non-Workfloor stylesheets keep at most 90 literal px font sizes", () => {
  let literals = 0;
  for (const file of SHELL_SHEETS) {
    const css = readFileSync(resolve("src", file), "utf8");
    literals += [...css.matchAll(/font(?:-size)?:\s*(?:[a-z]+\s+)*([0-9.]+)px/g)].length;
  }
  expect(literals).toBeLessThanOrEqual(90);
});

test("header destination menus cover 16 distinct destinations", async ({page}) => {
  const fixture = JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(fixture.token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator(".timeline")).toBeVisible();
  const labels: string[] = [];
  const groupTriggers = page.locator(".app-header .groups");
  for (const [group, expected] of [["Work", 5], ["Agents", 5], ["System", 6]] as const) {
    const trigger = groupTriggers.getByRole("button", {name: group, exact: true});
    await trigger.click();
    const menu = page.locator(`.app-header .group[data-group="${group.toLowerCase()}"] .menu`);
    await expect(menu.locator(".dest")).toHaveCount(expected);
    labels.push(...await menu.locator(".dest-name").allTextContents());
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  }
  expect(labels).toHaveLength(16);
  expect(new Set(labels).size).toBe(16);
});

test("shell and workfloor labels use ASCII except the middot", () => {
  for (const file of ["main.tsx", "Workfloor.tsx"]) {
    const source = readFileSync(resolve("src", file), "utf8");
    const bad = [...source].filter(ch => ch.charCodeAt(0) > 127 && ch !== "\u00B7");
    expect([...new Set(bad)].map(ch => ch.codePointAt(0)!.toString(16)), file).toEqual([]);
  }
});

test("mobile header leaves the page title in the first 200px and cues the tab strip", async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  const fixture = JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(fixture.token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator(".timeline")).toBeVisible();
  const metrics = await page.evaluate(() => {
    const header = document.querySelector(".app-header")!.getBoundingClientRect();
    const title = document.querySelector(".timeline-heading h1")!.getBoundingClientRect();
    const tabs = document.querySelector(".tabs")!;
    const style = getComputedStyle(tabs);
    return {headerHeight: header.height, titleTop: title.top,
      overflow: document.documentElement.scrollWidth - innerWidth,
      snap: style.scrollSnapType, mask: style.maskImage};
  });
  expect(metrics.headerHeight).toBeLessThanOrEqual(112);
  expect(metrics.titleTop).toBeLessThan(200);
  expect(metrics.overflow).toBeLessThanOrEqual(0);
  expect(metrics.snap).toContain("x");
  expect(metrics.mask).not.toBe("none");
});

test("desktop navigation groups views behind dropdown menus", async ({page}) => {
  await page.setViewportSize({width: 1280, height: 900});
  const fixture = JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(fixture.token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("header .connection")).toHaveText("Live");

  await expect(page.locator(".app-header .group-trigger")).toHaveCount(3);
  const groupTriggers = page.locator(".app-header .groups");
  for (const label of ["Work", "Agents", "System"]) {
    await expect(groupTriggers.getByRole("button", {name: label, exact: true}))
      .toHaveAttribute("aria-expanded", "false");
  }
  await expect(page.locator(".app-header .menu")).toHaveCount(0);
  await expect(page.getByTestId("selected-destination")).toContainText("Selected destination: Main board");

  const work = groupTriggers.getByRole("button", {name: "Work", exact: true});
  await work.click();
  await expect(work).toHaveAttribute("aria-expanded", "true");
  const workMenu = page.locator('.app-header .group[data-group="work"] .menu');
  for (const item of ["Main board", "Task board", "Whiteboard", "Goals", "Standup"]) {
    await expect(workMenu.getByRole("button", {name: `Open ${item}`, exact: true})).toBeVisible();
  }
  await expect(workMenu.getByRole("button", {name: "Open Main board", exact: true}))
    .toHaveAttribute("aria-current", "page");
  await page.keyboard.press("Escape");
  await expect(work).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".app-header .menu")).toHaveCount(0);

  await groupTriggers.getByRole("button", {name: "Agents", exact: true}).click();
  const agentsMenu = page.locator('.app-header .group[data-group="agents"] .menu');
  await agentsMenu.getByRole("button", {name: "Open Timers", exact: true}).click();
  await expect(page.locator(".timers-view")).toBeVisible();
  await expect(page.locator(".app-header .menu")).toHaveCount(0);
  await expect(page.getByTestId("selected-destination")).toContainText("Selected destination: Timers");

  await groupTriggers.getByRole("button", {name: "System", exact: true}).click();
  await expect(page.locator(".app-header .menu")).toHaveCount(1);
  await page.mouse.click(1000, 600);
  await expect(page.locator(".app-header .menu")).toHaveCount(0);
});

test("grouped navigation reaches a hidden group view at 390 with aria-current intact", async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  const fixture = JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(fixture.token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("header .connection")).toHaveText("Live");
  await expect(page.getByRole("button", {name: "Open Timers", exact: true})).toHaveCount(0);
  const agents = page.locator(".app-header .groups").getByRole("button", {name: "Agents", exact: true});
  await agents.click();
  const menu = page.locator('.app-header .group[data-group="agents"] .menu');
  await expect(menu).toBeVisible();
  await menu.getByRole("button", {name: "Open Timers", exact: true}).click();
  await expect(page.locator(".timers-view")).toBeVisible();
  await expect(menu).toHaveCount(0);
  await expect(page.getByTestId("selected-destination")).toContainText("Selected destination: Timers");
  await agents.click();
  await expect(page.locator('.app-header .group[data-group="agents"] .menu')
    .getByRole("button", {name: "Open Timers", exact: true})).toHaveAttribute("aria-current", "page");
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
});

test("the main board eyebrow matches the tab label", async ({page}) => {
  const fixture = JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(fixture.token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator(".timeline-heading .eyebrow")).toHaveText("MAIN BOARD");
  await expect(page.getByRole("heading", {name: "A shared view of the work."})).toBeVisible();
});

test("desktop header controls stay inside their columns at 1280", async ({page}) => {
  await page.setViewportSize({width: 1280, height: 900});
  const fixture = JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(fixture.token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("header .connection")).toHaveText("Live");
  const rects = await page.evaluate(() => {
    const pick = (selector: string) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {x: r.x, right: r.right, width: r.width};
    };
    return {select: pick(".project-label select"), connection: pick("header .connection"),
      badge: pick("header .role-badge"), header: pick(".app-header")};
  });
  expect(rects.select).not.toBeNull();
  expect(rects.connection).not.toBeNull();
  expect(rects.select!.right).toBeLessThanOrEqual(rects.connection!.x + 0.5);
  if (rects.badge) expect(rects.connection!.right).toBeLessThanOrEqual(rects.badge.x + 0.5);
  expect(rects.select!.x).toBeGreaterThanOrEqual(rects.header!.x);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
});

test("mobile shell hides desktop-only controls behind header More", async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  const fixture = JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(fixture.token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("header .connection")).toHaveText("Live");
  await expect(page.getByRole("button", {name: "Pair phone"})).toHaveCount(0);
  await expect(page.getByRole("button", {name: /^Switch to (light|dark) theme$/})).toHaveCount(0);
  await expect(page.getByRole("button", {name: "Open command palette"})).toHaveCount(0);
  await page.getByRole("button", {name: "More shell actions"}).click();
  await expect(page.getByRole("button", {name: "Switch to light theme"})).toBeVisible();
  await expect(page.getByRole("button", {name: "Switch to dark theme"})).toBeVisible();
  await expect(page.getByRole("button", {name: "Enable app viewer tab"})).toBeVisible();
  await expect(page.getByRole("button", {name: "Open command palette"})).toBeVisible();
  await expect(page.getByRole("button", {name: "Sign out", exact: true})).toBeVisible();
  await expect(page.getByLabel("Project", {exact: true})).toBeVisible();
  const headerBox = await page.locator(".app-header").boundingBox();
  expect(headerBox!.height).toBeLessThanOrEqual(140);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
});

test("palette exposes combobox semantics and returns focus; status trigger names its reading", async ({page}) => {
  const fixture = JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(fixture.token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("header .connection")).toHaveText("Live");
  const trigger = page.locator(".agent-status-trigger");
  expect(await trigger.getAttribute("aria-label")).toBeNull();
  await expect.poll(async () => (await trigger.innerText()).trim()).toMatch(/working|online|agent/);
  const opener = page.getByRole("button", {name: "Open command palette"});
  await opener.click();
  const dialog = page.getByRole("dialog", {name: "Command palette"});
  const combo = dialog.getByRole("combobox", {name: "Filter commands"});
  await expect(combo).toHaveAttribute("aria-controls", "palette-listbox");
  await expect(combo).toHaveAttribute("aria-expanded", "true");
  await expect(dialog.locator("#palette-listbox")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await trigger.click();
  const panel = page.getByTestId("agent-status-panel");
  await expect(panel).toBeVisible();
  await expect(panel.locator(".agent-status-row").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("reviewed look changes are recorded in the docs and changelog", () => {
  const studio = readFileSync(resolve("../docs/dashboard-live-studio.md"), "utf8");
  expect(studio).toContain("full-width hatch");
  expect(studio).toContain("workfloor-chat.css owns");
  const changelog = readFileSync(resolve("../CHANGELOG.md"), "utf8");
  expect(changelog).toContain("UI-06");
  expect(changelog).toContain("type scale");
});

test("the goals tab has one refresh control and a live updated timestamp", async ({page}) => {
  const fixture = JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(fixture.token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("header .connection")).toHaveText("Live");
  await openTab(page, "Goals");
  const goals = page.locator(".goals-view");
  await expect(goals.locator(".goal-board")).toBeVisible();
  await expect(goals.locator(".handoff-inbox")).toBeVisible();
  const refresh = goals.getByRole("button", {name: "Refresh", exact: true});
  await expect(refresh).toHaveCount(1);
  const updated = page.getByTestId("goals-updated");
  await expect(updated).toHaveAttribute("role", "status");
  await expect(updated).toContainText("Updated");
  const before = await updated.innerText();
  await page.waitForTimeout(1100);
  await refresh.click();
  await expect(updated).not.toHaveText(before);
});

test("mobile shell tab strip and header actions meet 44px touch targets", async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  const fixture = JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(fixture.token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("header .connection")).toHaveText("Live");
  for (const selector of [".tabs button", ".app-header button"]) {
    for (const handle of await page.locator(selector).all()) {
      if (!(await handle.isVisible())) continue;
      const box = await handle.boundingBox();
      expect(box!.height, `${selector} touch target`).toBeGreaterThanOrEqual(44);
    }
  }
});
