import {expect, test, type Page} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  CHAT_HISTORY_MAX,
  chatLineParts,
  chatStamp,
  commsHint,
  emptyCommsText,
  mentionLabels,
  mergeChatHistory,
  messageTextWithMentions,
  normalizeChatText,
  type WorkfloorChatItem,
} from "../src/workfloor-chat";
import {operatorLabel} from "../src/api";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5229;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/workfloor-chat.html`;
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64");

type HarnessWindow = {
  __wfChat?: {
    setItems: (items: WorkfloorChatItem[]) => void;
    push: (item: WorkfloorChatItem) => void;
    flash: () => void;
    openMenu: (x: number, y: number, name: string) => void;
    closeMenu: () => void;
    setComposer: (patch: {busy?: boolean; error?: string | null; value?: string}) => void;
    setDeleteMode: (mode: "ok" | "pending" | "error") => void;
  };
};

let harness: ChildProcess | null = null;

function chatItem(seq: number, over: Partial<WorkfloorChatItem> = {}): WorkfloorChatItem {
  return {
    id: `wfmsg-${seq}`,
    seq,
    kind: "agent_message",
    from: "agent-ada",
    to: "agent-bram",
    text: `Line ${seq} of the comms log`,
    created_at: new Date(2026, 0, 2, 3, 4, Math.min(59, seq)).toISOString(),
    ...over,
  };
}

/** 15 lines (scrolls at 148px max-height): 12 agent->agent, 1 agent chat, 1 long line, 1 operator. */
function backlog(): WorkfloorChatItem[] {
  const items: WorkfloorChatItem[] = [];
  for (let seq = 1; seq <= 15; seq += 1) {
    let over: Partial<WorkfloorChatItem> = {};
    if (seq === 10) over = {text: `A deliberately long comms line ${"word ".repeat(40)}`};
    if (seq === 13) over = {kind: "agent_chat", to: null, text: "Quick note from Ada"};
    if (seq === 15) over = {kind: "operator", from: "operator", to: "agent-ada", text: "Run the checks"};
    items.push(chatItem(seq, over));
  }
  return items;
}

async function setItems(page: Page, items: WorkfloorChatItem[]) {
  await page.evaluate(next => {
    (window as unknown as HarnessWindow).__wfChat!.setItems(next);
  }, items);
}

async function pushItem(page: Page, item: WorkfloorChatItem) {
  await page.evaluate(next => {
    (window as unknown as HarnessWindow).__wfChat!.push(next);
  }, item);
}

async function openView(page: Page, view: string, {width = 1280, height = 900} = {}) {
  await page.setViewportSize({width, height});
  await page.goto(`${HARNESS}?view=${view}`);
  await expect(page.locator(".workfloor")).toBeVisible();
  await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");
  await page.evaluate(async () => { await document.fonts.ready; });
}

async function openMenu(page: Page, x: number, y: number, name = "Ada") {
  await page.evaluate(({x, y, name}) => {
    (window as unknown as HarnessWindow).__wfChat!.openMenu(x, y, name);
  }, {x, y, name});
  await expect(page.getByTestId("wf-station-menu")).toBeVisible();
}

test.describe("workfloor chat (isolated harness)", () => {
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

  /* ---------------------------------------------------------------------------------
   * CommsBar: comms history dock, jump pill, CLEAR outside bottom-right, hint tooltip
   * ------------------------------------------------------------------------------- */

  test("comms hint and empty text follow pointer type", () => {
    expect(commsHint(false)).toBe("right-click an agent to send \u00b7 scroll for history");
    expect(commsHint(true)).toBe("tap an agent to send \u00b7 scroll for history");
    expect(emptyCommsText(true)).toBe("NO MESSAGES YET \u00b7 TAP AN AGENT TO SEND \u00b7 SCROLL FOR HISTORY");
  });

  test("coarse pointer wording replaces the right-click hint and CLEAR confirms first", async ({page}) => {
    await page.addInitScript(() => {
      const original = window.matchMedia.bind(window);
      window.matchMedia = (query: string) => query.includes("pointer: coarse")
        ? ({...original(query), matches: true} as MediaQueryList)
        : original(query);
    });
    await openView(page, "comms");
    await expect(page.locator(".comms-tip")).toHaveText("tap an agent to send \u00b7 scroll for history");
    await setItems(page, [chatItem(1), chatItem(2)]);
    await page.locator(".cd-clear").click();
    const dialog = page.getByRole("dialog", {name: "Clear history on this device?"});
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", {name: "Cancel"}).click();
    await expect(page.locator(".cd-line")).toHaveCount(2);
    await page.locator(".cd-clear").click();
    await page.getByRole("dialog").getByRole("button", {name: "Clear history"}).click();
    await expect(page.locator(".cd-line")).toHaveCount(0);
    await expect(page.getByTestId("harness-cleared")).toHaveText("1");
  });

  test("CommsBar renders the empty state, hides the jump pill and shows the hint tooltip",
    async ({page}) => {
      await openView(page, "comms");
      await expect(page.getByTestId("wf-comms-bar")).toBeVisible();
      await expect(page.getByTestId("wf-comms-bar")).toHaveAttribute("aria-label", "Agent comms log");
      await expect(page.locator(".cd-empty"))
        .toHaveText("NO MESSAGES YET \u00b7 RIGHT-CLICK AN AGENT TO SEND \u00b7 SCROLL FOR HISTORY");
      await expect(page.locator(".cd-line")).toHaveCount(0);
      await expect(page.locator(".cd-jump")).toBeHidden();
      await expect(page.locator(".comms-tip"))
        .toHaveText("right-click an agent to send · scroll for history");
      await expect(page.locator(".comms-tip"))
        .toHaveAttribute("title", "right-click an agent to send · scroll for history");
      const scroller = page.locator(".cd-lines");
      await expect(scroller).toHaveAttribute("tabindex", "0");
      await expect(scroller).toHaveAttribute("aria-label", "Message history, scrollable");
      await expect(scroller).toHaveAttribute("aria-live", "polite");
    });

  test("CommsBar renders 15 items scrollable, newest last and highlighted", async ({page}) => {
    await openView(page, "comms");
    await setItems(page, backlog());

    const lines = page.locator(".cd-lines .cd-line");
    await expect(lines).toHaveCount(15);
    await expect(lines.first()).toContainText("Line 1 of the comms log");
    await expect(lines.last()).toContainText("Run the checks");
    await expect(page.locator(".cd-line.latest")).toHaveCount(1);
    await expect(lines.last()).toHaveClass(/latest/);

    const metrics = await page.locator(".cd-lines").evaluate(el => ({
      scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
    }));
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);

    // First load auto-follows to the newest line; no entry animation for history.
    const gap = await page.locator(".cd-lines")
      .evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);
    expect(gap).toBeLessThanOrEqual(2);
    await expect(page.locator(".cd-line.new")).toHaveCount(0);
    await expect(page.locator(".cd-jump")).toBeHidden();

    // An agent -> agent line: sender colour dot, arrow, curly-quoted text and HH:MM:SS stamp.
    const first = lines.first();
    await expect(first.locator(".fromto")).toContainText("ADA");
    await expect(first.locator(".fromto")).toContainText("BRAM");
    await expect(first.locator(".fromto .arr")).toHaveCount(1);
    expect(await first.locator(".tdot").evaluate(el => getComputedStyle(el).backgroundColor))
      .toBe("rgb(122, 162, 255)");
    const msg = await first.locator(".msg").textContent();
    expect(msg?.startsWith("\u201C")).toBe(true);
    expect(msg?.endsWith("\u201D")).toBe(true);
    await expect(first.locator(".stamp")).toHaveText("03:04:01");

    // Agent chat (seq 13) is tagged CHAT and has no arrow.
    const chatLine = lines.nth(12);
    await expect(chatLine.locator(".fromto")).toContainText("ADA");
    await expect(chatLine.locator(".fromto")).toContainText("CHAT");
    await expect(chatLine.locator(".fromto .arr")).toHaveCount(0);

    // The newest line (operator, seq 15) is the highlighted YOU -> ADA line with a honey dot.
    const last = lines.last();
    await expect(last.locator(".fromto")).toContainText("YOU");
    await expect(last.locator(".fromto")).toContainText("ADA");
    await expect(last.locator(".fromto .arr")).toHaveCount(1);
    expect(await last.locator(".tdot").evaluate(el => getComputedStyle(el).backgroundColor))
      .toBe("rgb(242, 204, 143)");
    await expect(last.locator(".stamp")).toHaveText("03:04:15");
  });

  test("CommsBar shows FLOOR for floor messages and @NAME chips for mentions", async ({page}) => {
    await openView(page, "comms");
    await setItems(page, [
      chatItem(1, {kind: "operator", from: "operator", to: null, text: "Floor ping"}),
      chatItem(2, {kind: "operator", from: "operator", to: "agent-ada", text: "Ask both",
        mentions: ["agent-ada", "agent-bram"]}),
    ]);

    const lines = page.locator(".cd-lines .cd-line");
    await expect(lines).toHaveCount(2);
    const floorLine = lines.nth(0);
    await expect(floorLine.locator(".fromto")).toContainText("YOU");
    await expect(floorLine.locator(".fromto")).toContainText("FLOOR");
    await expect(floorLine.locator(".fromto .arr")).toHaveCount(1);
    await expect(floorLine.locator(".mentions")).toHaveCount(0);

    const mentionLine = lines.nth(1);
    await expect(mentionLine.locator(".fromto")).toContainText("YOU");
    await expect(mentionLine.locator(".fromto")).toContainText("ADA");
    await expect(mentionLine.locator(".mentions .mn")).toHaveCount(2);
    await expect(mentionLine.locator(".mentions")).toContainText("@ADA");
    await expect(mentionLine.locator(".mentions")).toContainText("@BRAM");
    await expect(mentionLine.locator(".msg")).toContainText("Ask both");
  });

  test("CommsBar auto-follows new items while at the bottom", async ({page}) => {
    await openView(page, "comms");
    await setItems(page, backlog());
    await pushItem(page, chatItem(16, {text: "Late arrival"}));

    const lines = page.locator(".cd-lines .cd-line");
    await expect(lines).toHaveCount(16);
    await expect(lines.last()).toContainText("Late arrival");
    await expect(lines.last()).toHaveClass(/latest/);
    await expect(page.locator(".cd-line.latest")).toHaveCount(1);
    const gap = await page.locator(".cd-lines")
      .evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);
    expect(gap).toBeLessThanOrEqual(2);
    await expect(page.locator(".cd-jump")).toBeHidden();
  });

  test("scrolled up: jump pill shows LATEST, a pushed item keeps position and flips to NEW MESSAGE," +
    " clicking it returns to the bottom", async ({page}) => {
    await openView(page, "comms");
    await setItems(page, backlog());
    const scroller = page.locator(".cd-lines");
    const jump = page.locator(".cd-jump");

    await scroller.evaluate(el => { el.scrollTop = 0; });
    await expect(jump).toBeVisible();
    await expect(jump).toHaveText("↓ LATEST");
    await expect(jump).not.toHaveClass(/new/);
    const before = await scroller.evaluate(el => el.scrollTop);
    expect(before).toBe(0);

    await pushItem(page, chatItem(16, {text: "While you were reading"}));
    await expect(page.locator(".cd-lines .cd-line")).toHaveCount(16);
    await expect(jump).toBeVisible();
    await expect(jump).toHaveText("↓ NEW MESSAGE");
    await expect(jump).toHaveClass(/new/);
    await expect(page.locator(".cd-lines .cd-line.new")).toHaveCount(1);
    await expect(page.locator(".cd-lines .cd-line").last()).toHaveClass(/new/);
    const after = await scroller.evaluate(el => el.scrollTop);
    expect(Math.abs(after - before)).toBeLessThanOrEqual(1);

    await jump.click();
    await expect(jump).toBeHidden();
    await expect(jump).toHaveText("↓ LATEST");
    const gap = await scroller.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);
    expect(gap).toBeLessThanOrEqual(2);
  });

  test("CLEAR sits outside the panel at the bottom-right, the tooltip below the dock, and CLEAR clears",
    async ({page}) => {
      await openView(page, "comms");
      await setItems(page, backlog());

      const dockBox = await page.getByTestId("wf-comms-bar").boundingBox();
      const clearBox = await page.locator(".cd-clear").boundingBox();
      const tipBox = await page.locator(".comms-tip").boundingBox();
      expect(dockBox).not.toBeNull();
      expect(clearBox).not.toBeNull();
      expect(tipBox).not.toBeNull();
      const dock = dockBox!;
      const clear = clearBox!;
      const tip = tipBox!;

      // CLEAR is right-aligned within 5px of the dock's right edge and sits below its bottom edge.
      expect(Math.abs((clear.x + clear.width) - (dock.x + dock.width))).toBeLessThanOrEqual(5);
      expect(clear.y).toBeGreaterThanOrEqual(dock.y + dock.height);
      // The tooltip is below the dock and is not overlapped by CLEAR.
      expect(tip.y).toBeGreaterThanOrEqual(dock.y + dock.height);
      const overlaps = !(tip.x + tip.width <= clear.x || clear.x + clear.width <= tip.x
        || tip.y + tip.height <= clear.y || clear.y + clear.height <= tip.y);
      expect(overlaps).toBe(false);

      await page.locator(".cd-clear").click();
      await page.getByRole("dialog", {name: "Clear history on this device?"})
        .getByRole("button", {name: "Clear history"}).click();
      await expect(page.locator(".cd-lines .cd-line")).toHaveCount(0);
      await expect(page.locator(".cd-empty"))
        .toHaveText("NO MESSAGES YET \u00b7 RIGHT-CLICK AN AGENT TO SEND \u00b7 SCROLL FOR HISTORY");
      await expect(page.getByTestId("harness-cleared")).toHaveText("1");
    });

  test("flashKey flashes the dock border for about 1.4s", async ({page}) => {
    await openView(page, "comms");
    await setItems(page, backlog());
    const dock = page.locator(".comms-dock");
    await expect(dock).not.toHaveClass(/flash/);
    await page.evaluate(() => {
      (window as unknown as HarnessWindow).__wfChat!.flash();
    });
    await expect(dock).toHaveClass(/flash/);
    await expect(dock).not.toHaveClass(/flash/, {timeout: 4000});
  });

  test("CommsBar has no horizontal overflow at 1280x900 or 390x844, with the phone rules applied",
    async ({page}) => {
      await openView(page, "comms");
      await setItems(page, backlog());
      for (const [width, height] of [[1280, 900], [390, 844]] as const) {
        await page.setViewportSize({width, height});
        await expect(page.locator(".comms-dock")).toBeVisible();
        const overflow = await page.evaluate(() =>
          document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `document overflow at ${width}`).toBeLessThanOrEqual(0);
        const bar = await page.locator(".comms-dock").evaluate(el => el.getBoundingClientRect().right);
        expect(bar, `dock right edge at ${width}`).toBeLessThanOrEqual(width + 1);
        const tip = await page.locator(".comms-tip").evaluate(el => el.getBoundingClientRect().right);
        expect(tip, `tooltip right edge at ${width}`).toBeLessThanOrEqual(width + 1);
        if (width <= 700) {
          const lines = await page.locator(".comms-dock .cd-lines").evaluate(el => ({
            maxHeight: getComputedStyle(el).maxHeight,
            stampDisplay: getComputedStyle(el.querySelector(".stamp")!).display,
          }));
          expect(lines.maxHeight).toBe("134px");
          expect(lines.stampDisplay).toBe("none");
        }
      }
    });

  /* ---------------------------------------------------------------------------------
   * StationMenu: right-click menu
   * ------------------------------------------------------------------------------- */

  test("comms stamps, empty text and both composer placeholders share one AA colour", async ({page}) => {
    await openView(page, "all");
    await setItems(page, [chatItem(1)]);
    const read = (locator: ReturnType<typeof page.locator>) =>
      locator.first().evaluate(el => ({color: getComputedStyle(el).color, bg: "rgb(7, 12, 26)"}));
    // Chromium ignores the pseudo-element argument to getComputedStyle, so resolve the
    // loaded ::placeholder rule's colour declaration (following a var() token) instead.
    const readPlaceholder = (locator: ReturnType<typeof page.locator>) =>
      locator.first().evaluate(el => {
        const probe = document.createElement("span");
        document.body.appendChild(probe);
        let color: string | null = null;
        for (const sheet of Array.from(document.styleSheets)) {
          let rules: CSSRuleList;
          try { rules = sheet.cssRules; } catch { continue; }
          for (const rule of Array.from(rules)) {
            if (!(rule instanceof CSSStyleRule) || !rule.selectorText.includes("::placeholder")) continue;
            for (const selector of rule.selectorText.split(",")) {
              if (!selector.includes("::placeholder")) continue;
              const base = selector.split("::placeholder").join("").trim();
              if (!el.matches(base)) continue;
              const value = rule.style.color;
              const token = value.match(/var\(\s*(--[^),\s]+)/);
              probe.style.color = token
                ? getComputedStyle(el).getPropertyValue(token[1]).trim()
                : value;
              color = getComputedStyle(probe).color;
            }
          }
        }
        probe.remove();
        return color;
      });
    const stamp = await read(page.locator(".comms-dock .cd-line .stamp"));
    expect(stamp.color).toBe("rgb(167, 185, 207)");
    const empty = await setItems(page, []);
    const emptyText = await read(page.locator(".comms-dock .cd-empty"));
    expect(emptyText.color).toBe(stamp.color);
    const bubblePlaceholder = await readPlaceholder(page.locator(".composer input"));
    expect(bubblePlaceholder).toBe(stamp.color);
    const dockPlaceholder = await readPlaceholder(page.locator(".wf-dock-composer .mention-field"));
    expect(dockPlaceholder).toBe(stamp.color);
    void empty;
    const channels = (rgb: string) => rgb.match(/\d+/g)!.slice(0, 3).map(Number)
      .map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
    const lum = (rgb: string) => { const [r, g, b] = channels(rgb); return r * .2126 + g * .7152 + b * .0722; };
    const [hi, lo] = [lum(stamp.color), lum(stamp.bg)].sort((a, b) => b - a);
    expect((hi + .05) / (lo + .05)).toBeGreaterThanOrEqual(4.5);
  });

  test("demo chip uses the honey outline treatment", async ({page}) => {
    await openView(page, "comms");
    await setItems(page, [chatItem(1, {demo: true}), chatItem(2)]);
    const chips = page.getByTestId("wf-demo");
    await expect(chips).toHaveCount(1);
    const style = await chips.first().evaluate(el => {
      const cs = getComputedStyle(el);
      return {font: cs.fontFamily, size: cs.fontSize, color: cs.color,
        bg: cs.backgroundColor, border: cs.borderTopColor};
    });
    expect(style.font).toContain("Press Start");
    expect(parseFloat(style.size)).toBeGreaterThanOrEqual(8);
    expect(style.color).toBe("rgb(255, 243, 171)");
    expect(style.bg).toBe("rgb(43, 37, 54)");
    expect(style.border).toBe("rgb(242, 204, 143)");
  });

  test("StationMenu renders role=menu with three items, focuses the first and closes on Escape",
    async ({page}) => {
      await openView(page, "menu");
      await openMenu(page, 420, 300);

      const menu = page.getByRole("menu", {name: "Actions for Ada"});
      await expect(menu).toBeVisible();
      await expect(menu).toHaveAttribute("data-testid", "wf-station-menu");
      await expect(menu.locator(".chead")).toHaveText("ADA");
      await expect(menu.getByRole("menuitem")).toHaveCount(3);

      const send = menu.locator('[data-act="message"]');
      const open = menu.locator('[data-act="open"]');
      const copy = menu.locator('[data-act="copy"]');
      await expect(send).toContainText("SEND MESSAGE");
      await expect(send.locator(".k")).toHaveText("↵");
      await expect(open).toContainText("OPEN AGENT");
      await expect(open.locator(".k")).toHaveText("O");
      await expect(copy).toContainText("COPY ID");
      await expect(copy.locator(".k")).toHaveText("C");
      await expect(send).toBeFocused();

      await page.keyboard.press("Escape");
      await expect(page.getByTestId("wf-station-menu")).toHaveCount(0);
    });

  test("StationMenu clamps into the viewport at both corners", async ({page}) => {
    await openView(page, "menu", {width: 900, height: 600});
    await openMenu(page, 890, 590);
    let box = await page.getByTestId("wf-station-menu").boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(8);
    expect(box!.y).toBeGreaterThanOrEqual(8);
    expect(box!.x + box!.width).toBeLessThanOrEqual(900 - 8 + 1);
    expect(box!.y + box!.height).toBeLessThanOrEqual(600 - 8 + 1);

    await page.evaluate(() => {
      (window as unknown as HarnessWindow).__wfChat!.closeMenu();
    });
    await expect(page.getByTestId("wf-station-menu")).toHaveCount(0);

    await openMenu(page, 2, 3);
    box = await page.getByTestId("wf-station-menu").boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(8);
    expect(box!.y).toBeGreaterThanOrEqual(8);
  });

  test("StationMenu closes on an outside click and each item calls its own callback",
    async ({page}) => {
      await openView(page, "menu");
      await openMenu(page, 400, 260);
      await page.mouse.click(40, 520);
      await expect(page.getByTestId("wf-station-menu")).toHaveCount(0);
      await expect(page.getByTestId("harness-menu-events")).toHaveText("");

      // A click inside the menu (the header) does not dismiss it.
      await openMenu(page, 400, 260);
      await page.getByTestId("wf-station-menu").locator(".chead").click();
      await expect(page.getByTestId("wf-station-menu")).toBeVisible();

      await page.locator('[data-act="message"]').click();
      await expect(page.getByTestId("wf-station-menu")).toHaveCount(0);
      await openMenu(page, 400, 260);
      await page.locator('[data-act="open"]').click();
      await expect(page.getByTestId("wf-station-menu")).toHaveCount(0);
      await openMenu(page, 400, 260);
      await page.locator('[data-act="copy"]').click();
      await expect(page.getByTestId("wf-station-menu")).toHaveCount(0);
      await expect(page.getByTestId("harness-menu-events")).toHaveText("send,open,copy");
    });

  test("StationMenu hides DELETE AGENT from non-admins and shows it for admins",
    async ({page}) => {
      await openView(page, "menu");
      await openMenu(page, 400, 260);
      await expect(page.getByRole("menu", {name: "Actions for Ada"})
        .locator('[data-act="delete"]')).toHaveCount(0);
      await page.keyboard.press("Escape");

      await openView(page, "menu-admin");
      await openMenu(page, 400, 260);
      const menu = page.getByRole("menu", {name: "Actions for Ada"});
      await expect(menu.getByRole("menuitem")).toHaveCount(4);
      const del = menu.locator('[data-act="delete"]');
      await expect(del).toContainText("DELETE AGENT");
      await expect(del).toHaveClass(/danger/);
      expect(await del.evaluate(el => getComputedStyle(el).color)).toBe("rgb(255, 157, 140)");
    });

  test("StationMenu admin DELETE requires confirmation, CANCEL returns and Escape closes",
    async ({page}) => {
      await openView(page, "menu-admin");
      await openMenu(page, 400, 260);
      const menu = page.getByRole("menu", {name: "Actions for Ada"});
      const del = menu.locator('[data-act="delete"]');
      expect(await del.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe("rgb(226, 86, 63)");
      await del.click();
      // One click only switches to confirmation; it never calls onDelete yet.
      await expect(page.getByTestId("harness-menu-events")).toHaveText("");
      await expect(menu.locator('[data-act="delete-confirm"]')).toContainText("CONFIRM DELETE ADA");
      await expect(menu.locator('[data-act="delete-cancel"]')).toContainText("CANCEL");
      await expect(menu.getByRole("menuitem")).toHaveCount(2);
      // Safe focus lands on CANCEL; the destructive item is the second Tab stop.
      await expect(menu.locator('[data-act="delete-cancel"]')).toBeFocused();
      await menu.locator('[data-act="delete-cancel"]').click();
      await expect(menu.getByRole("menuitem")).toHaveCount(4);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("wf-station-menu")).toHaveCount(0);
    });

  test("StationMenu admin delete supports keyboard confirm and reports errors without closing",
    async ({page}) => {
      await openView(page, "menu-admin");
      await page.evaluate(() => {
        (window as unknown as HarnessWindow).__wfChat!.setDeleteMode("error");
      });
      await openMenu(page, 400, 260);
      const menu = page.getByRole("menu", {name: "Actions for Ada"});
      // Keyboard path: Tab to DELETE AGENT, Enter opens confirmation, Tab to confirm, Enter.
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await expect(menu.locator('[data-act="delete"]')).toBeFocused();
      await page.keyboard.press("Enter");
      const cancel = menu.locator('[data-act="delete-cancel"]');
      const confirm = menu.locator('[data-act="delete-confirm"]');
      await expect(cancel).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(confirm).toBeFocused();
      await page.keyboard.press("Enter");
      const alert = menu.getByRole("alert");
      await expect(alert).toContainText("409: agent has active runs");
      await expect(menu).toBeVisible();
      await expect(confirm).toBeEnabled();
      await expect(page.getByTestId("harness-menu-events")).toHaveText("delete:error");

      // Retry succeeds and closes the menu.
      await page.evaluate(() => {
        (window as unknown as HarnessWindow).__wfChat!.setDeleteMode("pending");
      });
      await confirm.click();
      await expect(page.getByTestId("wf-station-menu")).toHaveCount(0);
      await expect(page.getByTestId("harness-menu-events")).toHaveText("delete:error,delete:pending");
    });

  /* ---------------------------------------------------------------------------------
   * ChatComposer: honey bubble
   * ------------------------------------------------------------------------------- */

  test("ChatComposer sends on Enter, disables when empty/whitespace/busy, closes on Escape, shows errors",
    async ({page}) => {
      await openView(page, "composer");
      const dialog = page.getByRole("dialog", {name: "Message Ada"});
      await expect(dialog).toBeVisible();
      await expect(dialog).toHaveAttribute("data-testid", "wf-chat-composer");
      await expect(dialog.locator(".cto")).toContainText("MESSAGE TO ADA");
      await expect(dialog.locator(".chint")).toHaveText("ENTER SENDS · ESC CANCELS");
      const input = dialog.getByLabel("Message text");
      const send = dialog.locator(".csend");
      await expect(input).toBeFocused();
      await expect(input).toHaveAttribute("maxlength", "280");

      // Empty and whitespace-only input keep SEND disabled and Enter does nothing.
      await expect(send).toBeDisabled();
      await input.fill("   ");
      await expect(send).toBeDisabled();
      await input.press("Enter");
      await expect(page.getByTestId("harness-sent")).toHaveText("0");

      await input.fill("Hello Ada");
      await expect(send).toBeEnabled();
      await input.press("Enter");
      await expect(page.getByTestId("harness-sent")).toHaveText("1");
      await expect(input).toHaveValue("");

      // The SEND button posts too.
      await input.fill("Second message");
      await send.click();
      await expect(page.getByTestId("harness-sent")).toHaveText("2");

      // Busy disables SEND and Enter while keeping the text.
      await page.evaluate(() => {
        (window as unknown as HarnessWindow).__wfChat!.setComposer({busy: true, value: "Blocked"});
      });
      await expect(send).toBeDisabled();
      await expect(input).toHaveValue("Blocked");
      await input.press("Enter");
      await expect(page.getByTestId("harness-sent")).toHaveText("2");
      await page.evaluate(() => {
        (window as unknown as HarnessWindow).__wfChat!.setComposer({busy: false});
      });
      await expect(send).toBeEnabled();

      // Escape closes without sending.
      await input.press("Escape");
      await expect(page.getByTestId("harness-closed")).toHaveText("1");
      await expect(page.getByTestId("harness-sent")).toHaveText("2");

      // An inline error renders as role=alert.
      await expect(dialog.getByRole("alert")).toHaveCount(0);
      await page.evaluate(() => {
        (window as unknown as HarnessWindow).__wfChat!.setComposer({error: "network down"});
      });
      const alert = dialog.getByRole("alert");
      await expect(alert).toHaveText("network down");
      await expect(alert).toHaveClass(/cerror/);
    });

  /* ---------------------------------------------------------------------------------
   * Attachments: CommsBar lines, live bubbles, and the ChatComposer `+` control
   * ------------------------------------------------------------------------------- */

  async function stubAttachmentFiles(page: Page) {
    await page.route("**/v1/chat-images/chat_image_*", route => route.fulfill({
      status: 200, contentType: "image/png", body: PNG,
    }));
    await page.route("**/v1/chat-media/chat_media_*", route => {
      if (route.request().method() === "HEAD") {
        return route.fulfill({status: 200, headers: {"content-type": "audio/wav"}, body: ""});
      }
      return route.fulfill({status: 200, contentType: "audio/wav", body: Buffer.alloc(0)});
    });
  }

  test("CommsBar renders mentions plus attachments and attachment-only lines cleanly", async ({page}) => {
    await stubAttachmentFiles(page);
    await openView(page, "comms");
    await setItems(page, [
      chatItem(1, {kind: "operator", from: "operator", to: "agent-ada", text: "See attached",
        mentions: ["agent-ada", "agent-bram"],
        attachments: [
          {kind: "image", image_id: "chat_image_harness-0001", alt: "screenshot"},
          {kind: "file", file_id: "chat_file_harness-0001", alt: "notes.txt"},
          {kind: "media", media_id: "chat_media_harness-0001", alt: "voice.wav"},
        ]}),
      chatItem(2, {kind: "operator", from: "operator", to: null, text: "",
        attachments: [{kind: "file", file_id: "chat_file_harness-0001", alt: "only.txt"}]}),
    ]);
    const lines = page.locator(".cd-lines .cd-line");
    await expect(lines).toHaveCount(2);
    const first = lines.nth(0);
    await expect(first.locator(".mentions .mn")).toHaveCount(2);
    await expect(first.getByTestId("chat-image")).toHaveCount(1);
    await expect(first.getByTestId("chat-image")).toBeVisible();
    await expect(first.getByTestId("chat-file")).toContainText("notes.txt");
    await expect(first.getByTestId("chat-media")).toHaveCount(1);
    const second = lines.nth(1);
    await expect(second.locator(".msg")).toHaveText("(attachment)");
    await expect(second.getByTestId("chat-file")).toContainText("only.txt");
  });

  test("ChatBubble renders attachment-only and mixed bubbles with the shared attachment viewers",
    async ({page}) => {
      await stubAttachmentFiles(page);
      await openView(page, "attachments");
      const bubbles = page.locator(".fx-inc");
      await expect(bubbles).toHaveCount(2);
      const you = bubbles.nth(0);
      await expect(you).toHaveClass(/you/);
      await expect(you.locator(".itext")).toHaveCount(0);
      await expect(you.getByTestId("chat-image")).toHaveCount(1);
      await expect(you.getByTestId("chat-file")).toContainText("notes.txt");
      await expect(you.getByTestId("chat-media")).toHaveCount(1);
      const incoming = bubbles.nth(1);
      await expect(incoming.locator(".itext")).toHaveText("With attachment");
      await expect(incoming.getByTestId("chat-image")).toHaveCount(1);
    });

  test("ChatComposer `+` menu uploads an attachment and sends with empty text", async ({page}) => {
    await page.route("**/v1/chat-images", route => route.fulfill({
      status: 201, contentType: "application/json",
      body: JSON.stringify({data: {
        id: "chat_image_test0001", project_id: "proj-1", media_type: "image/png",
        width: 16, height: 16, size_bytes: PNG.length, alt_text: "shot.png",
      }}),
    }));
    await stubAttachmentFiles(page);
    await openView(page, "composer");
    const dialog = page.getByRole("dialog", {name: "Message Ada"});
    const add = dialog.locator(".composer-add");
    await expect(add).toHaveCount(1);
    await add.click();
    const items = dialog.locator(".composer-attach-menu [role=menuitem]");
    await expect(items).toHaveCount(3);
    await expect(items.nth(0)).toContainText("Image");
    await expect(items.nth(1)).toContainText("Clip");
    await expect(items.nth(2)).toContainText("File");
    // Escape closes the menu but not the honey bubble.
    await page.keyboard.press("Escape");
    await expect(dialog.locator(".composer-attach-menu")).toHaveCount(0);
    await expect(dialog).toBeVisible();

    await dialog.locator('input[aria-label="Attach image"]').setInputFiles({
      name: "shot.png", mimeType: "image/png", buffer: PNG});
    await expect(dialog.getByTestId("chat-image-pending")).toHaveCount(1);
    const send = dialog.locator(".csend");
    await expect(send).toBeEnabled();
    await send.click();
    await expect(page.getByTestId("harness-sent")).toHaveText("1");
    await expect(dialog.getByTestId("chat-image-pending")).toHaveCount(0);
    await expect(send).toBeDisabled();
  });

  test("the workfloor composer input shows a visible focus ring", async ({page}) => {
    await openView(page, "composer");
    const input = page.locator(".composer input").first();
    await input.focus();
    const ring = await input.evaluate(el => {
      const style = getComputedStyle(el);
      return {shadow: style.boxShadow, outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth};
    });
    expect(ring.shadow !== "none" || (ring.outlineStyle !== "none" && parseFloat(ring.outlineWidth) > 0))
      .toBe(true);
  });

  /* ---------------------------------------------------------------------------------
   * ChatBubble + CourierPacket
   * ------------------------------------------------------------------------------- */

  test("ChatBubble variants map to fx-inc/you/chat and CourierPacket renders its label",
    async ({page}) => {
      await openView(page, "bubbles");
      const bubbles = page.locator(".fx-inc");
      await expect(bubbles).toHaveCount(3);
      await expect(bubbles.nth(0)).toHaveClass(/^fx-inc$/);
      await expect(bubbles.nth(1)).toHaveClass(/^fx-inc you$/);
      await expect(bubbles.nth(2)).toHaveClass(/^fx-inc chat$/);
      for (let index = 0; index < 3; index += 1) {
        await expect(bubbles.nth(index)).toHaveAttribute("role", "status");
        await expect(bubbles.nth(index).locator(".ifrom i")).toHaveCount(1);
      }
      await expect(bubbles.nth(0).locator(".ifrom")).toContainText("FROM ADA");
      await expect(bubbles.nth(0).locator(".itext")).toHaveText("Token endpoint is green.");
      await expect(bubbles.nth(1).locator(".ifrom")).toContainText("YOU → ADA");
      await expect(bubbles.nth(2).locator(".ifrom")).toContainText("ADA · CHAT");
      expect(await bubbles.nth(0).getAttribute("style")).toContain("--pc");
      // The colour drives the bubble border (incoming uses its --pc; you/chat keep their own).
      expect(await bubbles.nth(0).evaluate(el => getComputedStyle(el).borderTopColor))
        .toBe("rgb(122, 162, 255)");
      expect(await bubbles.nth(1).evaluate(el => getComputedStyle(el).borderTopColor))
        .toBe("rgb(242, 204, 143)");
      expect(await bubbles.nth(2).evaluate(el => getComputedStyle(el).borderTopColor))
        .toBe("rgb(127, 240, 168)");

      const packet = page.locator(".fx-packet");
      await expect(packet).toHaveCount(1);
      await expect(packet).toHaveAttribute("aria-hidden", "true");
      await expect(packet.locator(".pkv")).toHaveText("ADA → BRAM");
      await expect(packet.locator("svg.pxenv")).toHaveCount(1);
      expect(await packet.locator("svg.pxenv rect").count()).toBeGreaterThan(0);
      await expect(packet).toBeVisible();
    });
});

/* -----------------------------------------------------------------------------------
 * Pure helpers (no browser): feed merge, text normalisation, stamp and line labels
 * --------------------------------------------------------------------------------- */

test.describe("workfloor chat helpers", () => {
  test("normalizeChatText folds CR/LF/tabs, collapses whitespace and trims", () => {
    expect(normalizeChatText("  hello\n\tworld\r\n  again  ")).toBe("hello world again");
    expect(normalizeChatText("plain")).toBe("plain");
    expect(normalizeChatText("a \t\t b\n\nc")).toBe("a b c");
    expect(normalizeChatText("   \n\t ")).toBe("");
    expect(normalizeChatText("")).toBe("");
  });

  test("chatStamp formats local HH:MM:SS and rejects unparseable input", () => {
    const local = new Date(2026, 4, 6, 7, 8, 9);
    expect(chatStamp(local.toISOString())).toBe("07:08:09");
    expect(chatStamp(new Date(2026, 11, 31, 23, 59, 5).toISOString())).toBe("23:59:05");
    expect(chatStamp("")).toBe("");
    expect(chatStamp(null)).toBe("");
    expect(chatStamp(undefined)).toBe("");
    expect(chatStamp("not-a-date")).toBe("");
  });

  test("chatLineParts labels operator, agent_message and agent_chat rows", () => {
    const names: Record<string, string> = {ada: "Ada", bram: "Bram"};
    const nameOf = (id: string) => names[id] ?? id;
    expect(chatLineParts(chatItem(1, {kind: "operator", from: "operator", to: "ada", text: "Go"}), nameOf))
      .toEqual({fromLabel: "YOU", toLabel: "Ada", text: "Go"});
    expect(chatLineParts(chatItem(4, {kind: "operator", from: "operator", to: null, text: "Floor"}), nameOf))
      .toEqual({fromLabel: "YOU", toLabel: "FLOOR", text: "Floor"});
    expect(chatLineParts(chatItem(2, {kind: "agent_message", from: "ada", to: "bram", text: "Hi"}), nameOf))
      .toEqual({fromLabel: "Ada", toLabel: "Bram", text: "Hi"});
    expect(chatLineParts(chatItem(3, {kind: "agent_chat", from: "ada", to: null, text: "Note"}), nameOf))
      .toEqual({fromLabel: "Ada", toLabel: "CHAT", text: "Note"});
  });

  test("operatorLabel uses Operator for legacy rows and short hashes for other profiles", () => {
    expect(operatorLabel(undefined)).toBe("Operator");
    expect(operatorLabel({})).toBe("Operator");
    expect(operatorLabel({user_hash: "abcdef123456"})).toBe("#ABCDEF");
  });

  test("mentionLabels and messageTextWithMentions resolve @NAME through nameOf", () => {
    const names: Record<string, string> = {ada: "Ada", bram: "Bram"};
    const nameOf = (id: string) => names[id] ?? id;
    expect(mentionLabels(undefined, nameOf)).toEqual([]);
    expect(mentionLabels([], nameOf)).toEqual([]);
    expect(mentionLabels(["ada", "bram"], nameOf)).toEqual(["@Ada", "@Bram"]);
    expect(mentionLabels(["ada", "", "ghost"], nameOf)).toEqual(["@Ada", "@ghost"]);
    expect(messageTextWithMentions("Go", undefined, nameOf)).toBe("Go");
    expect(messageTextWithMentions("Go", ["ada"], nameOf)).toBe("@Ada Go");
    expect(messageTextWithMentions("Go", ["ada", "bram"], nameOf)).toBe("@Ada @Bram Go");
    expect(messageTextWithMentions("", ["ada"], nameOf)).toBe("@Ada");
  });

  test("mergeChatHistory preserves optional mentions and attachments", () => {
    const item = chatItem(1, {
      mentions: ["agent-ada", "agent-bram"],
      attachments: [{kind: "image", image_id: "img-1", alt: "screenshot"}],
    });
    const merged = mergeChatHistory([], [item]);
    expect(merged).toHaveLength(1);
    expect(merged[0].mentions).toEqual(["agent-ada", "agent-bram"]);
    expect(merged[0].attachments).toEqual([{kind: "image", image_id: "img-1", alt: "screenshot"}]);
  });

  test("mergeChatHistory dedupes by id, sorts by seq and keeps the newest 120", () => {
    const one = chatItem(1, {text: "one"});
    const two = chatItem(2, {text: "two"});
    const merged = mergeChatHistory([two], [one, two]);
    expect(merged.map(item => item.id)).toEqual(["wfmsg-1", "wfmsg-2"]);
    expect(merged.map(item => item.text)).toEqual(["one", "two"]);

    // The incoming row wins for a repeated id, without duplicating the line.
    const updated = chatItem(2, {text: "two updated"});
    const deduped = mergeChatHistory([one, two], [updated, updated]);
    expect(deduped).toHaveLength(2);
    expect(deduped[1].text).toBe("two updated");

    expect(mergeChatHistory([], [])).toEqual([]);
    expect(mergeChatHistory([one], [])).toEqual([one]);
    expect(CHAT_HISTORY_MAX).toBe(120);

    const many = Array.from({length: 130}, (_, index) => chatItem(index + 1));
    const capped = mergeChatHistory([], many);
    expect(capped).toHaveLength(120);
    expect(capped[0].seq).toBe(11);
    expect(capped[119].seq).toBe(130);
    expect(capped[119].id).toBe("wfmsg-130");

    // Out-of-order input still ends up ascending by seq.
    const shuffled = mergeChatHistory([chatItem(5), chatItem(2)], [chatItem(4), chatItem(1)]);
    expect(shuffled.map(item => item.seq)).toEqual([1, 2, 4, 5]);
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
