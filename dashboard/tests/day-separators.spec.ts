import {test, expect, type Page} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {resolve} from "node:path";
import {dayLabel, daySeparators, localDay, shiftDay} from "../src/timeline";

/*
 * Calendar day separators in VirtualTimeline.
 *
 * The pure half covers the day arithmetic, which is the part that rots silently: a local
 * day derived from a UTC timestamp, a "Yesterday" that is wrong at midnight, a group
 * boundary inferred for a record that carries no date. The browser half covers placement:
 * the separator must be INSIDE the measured row, because a separator that adds height the
 * offsets do not know about makes the window drift by one row per day.
 */

const HARNESS_PORT_BASE = 5222;
/** Chosen at startup: a fixed port belongs to whoever got there first, not to this spec. */
let HARNESS_URL = `http://127.0.0.1:${HARNESS_PORT_BASE}/tests/harness/day-separators.html`;

let harness: ChildProcess | undefined;

/** First port at or above `start` that nothing is listening on. */
async function freePort(start: number): Promise<number> {
  const net = await import("node:net");
  for (let port = start; port < start + 200; port++) {
    const taken = await new Promise<boolean>(resolve => {
      const server = net.createServer();
      server.once("error", () => resolve(true));
      server.once("listening", () => server.close(() => resolve(false)));
      server.listen(port, "127.0.0.1");
    });
    if (!taken) return port;
  }
  throw new Error("no free port for the harness");
}

async function waitForServer(url: string, timeout: number) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise(ready => setTimeout(ready, 250));
  }
  throw new Error(`harness server did not start: ${url}`);
}

test.beforeAll(async () => {
  // Same launch as virtualization.spec.ts: node on Vite's own entry (`npx.cmd` needs a
  // shell on Windows and `spawn` refuses it with EINVAL), pinned to IPv4 because the
  // readiness probe and every goto use 127.0.0.1.
  const port = await freePort(HARNESS_PORT_BASE);
  HARNESS_URL = `http://127.0.0.1:${port}/tests/harness/day-separators.html`;
  harness = spawn(process.execPath, [
    resolve("node_modules/vite/bin/vite.js"),
    "--host", "127.0.0.1", "--port", String(port), "--strictPort", "--clearScreen", "false",
  ], {cwd: resolve("."), stdio: "ignore"});
  await waitForServer(HARNESS_URL, 90_000);
});

test.afterAll(() => { harness?.kill(); });

async function open(page: Page) {
  await page.goto(HARNESS_URL);
  await expect(page.locator(".virtual-timeline-day").first()).toBeVisible();
}

/** The day drawn at the top of one item's row, or null when it has none. */
async function dayAbove(page: Page, key: string) {
  return page.evaluate(([selector, wanted]) => {
    const row = document.querySelector(`${selector} [data-vt-key="${wanted}"]`);
    const day = row?.querySelector<HTMLElement>(".virtual-timeline-day");
    return day?.dataset.vtDay ?? null;
  }, [".harness-timeline", key] as const);
}

test.describe("day arithmetic", () => {
  test("a UTC timestamp is grouped by the reader's local day", () => {
    // 02:30Z is the previous evening anywhere west of UTC, and 23:30Z is the next morning
    // east of it -- both are the reader's day, not the server's.
    const evening = new Date("2026-03-03T02:30:00Z");
    const expected = `${evening.getFullYear()}-${String(evening.getMonth() + 1).padStart(2, "0")}`
      + `-${String(evening.getDate()).padStart(2, "0")}`;
    expect(localDay("2026-03-03T02:30:00Z")).toBe(expected);
  });

  test("a missing or malformed timestamp has no day rather than a default", () => {
    expect(localDay(undefined)).toBeNull();
    expect(localDay(null)).toBeNull();
    expect(localDay("")).toBeNull();
    expect(localDay("not a date")).toBeNull();
  });

  test("shifting across a month and a year boundary stays correct", () => {
    expect(shiftDay("2026-03-01", -1)).toBe("2026-02-28");
    expect(shiftDay("2024-03-01", -1)).toBe("2024-02-29");
    expect(shiftDay("2026-01-01", -1)).toBe("2025-12-31");
    expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01");
  });

  test("today and yesterday are named, anything older is dated", () => {
    expect(dayLabel("2026-03-03", "2026-03-03")).toBe("Today");
    expect(dayLabel("2026-03-02", "2026-03-03")).toBe("Yesterday");
    expect(dayLabel("2026-03-01", "2026-03-03")).toBe("1 March 2026");
    expect(dayLabel("2025-12-31", "2026-01-01")).toBe("Yesterday");
    expect(dayLabel("2026-03-01", "2026-03-01")).toBe("Today");
  });

  test("a day boundary opens a group and the rest of the day does not", () => {
    const rows = [
      {day: "2026-03-02"}, {day: "2026-03-02"}, {day: "2026-03-03"}, {day: "2026-03-03"},
    ];
    expect(daySeparators(rows, row => row.day)).toEqual([true, false, true, false]);
  });

  test("an undated record neither opens a day nor ends the one above it", () => {
    const rows = [
      {day: "2026-03-03"}, {day: null}, {day: "2026-03-03"}, {day: null}, {day: "2026-03-04"},
    ];
    // One header for the third, none for the undated rows, one for the fourth: the group
    // above keeps the undated row without asserting a date the record never carried.
    expect(daySeparators(rows, row => row.day)).toEqual([true, false, false, false, true]);
  });

  test("a list that starts with an undated record opens nothing until a day appears", () => {
    const rows = [{day: null}, {day: "2026-03-03"}, {day: "2026-03-03"}];
    expect(daySeparators(rows, row => row.day)).toEqual([false, true, false]);
  });
});

test.describe("day separators in the rendered timeline", () => {
  test("one header per day, drawn inside the measured row", async ({page}) => {
    await open(page);
    expect(await dayAbove(page, "r1")).toBe("2026-03-02");
    expect(await dayAbove(page, "r2")).toBeNull();
    expect(await dayAbove(page, "r3")).toBe("2026-03-03");
    // The undated row stays inside the group above it, and the row after keeps it there.
    expect(await dayAbove(page, "r4")).toBeNull();
    expect(await dayAbove(page, "r5")).toBeNull();
    expect(await dayAbove(page, "r6")).toBe("2026-03-04");

    // Inside the row, not between rows: otherwise the offsets never see its height.
    const nested = await page.evaluate(() => {
      const day = document.querySelector<HTMLElement>(".virtual-timeline-day");
      return day?.parentElement?.classList.contains("virtual-timeline-item") ?? false;
    });
    expect(nested).toBe(true);
  });

  test("the label is formatted, not the raw day string", async ({page}) => {
    await open(page);
    const first = page.locator(".virtual-timeline-day").first();
    await expect(first).toHaveAttribute("role", "heading");
    await expect(first).toHaveAttribute("aria-level", "3");
    await expect(first).not.toHaveText("2026-03-02");
    await expect(first).toContainText("March 2026");
  });

  test("the day stays pinned to the top of the viewport while its group is on screen", async ({page}) => {
    await open(page);
    // Sticky, not scrolling: once the group's first row has scrolled past, the reader must
    // still know which day the rows below belong to. `contain: layout` on the row keeps the
    // pinning scoped to the scrollport rather than to the row's translated box.
    const position = await page.locator(".virtual-timeline-day").first()
      .evaluate(node => getComputedStyle(node).position);
    expect(position).toBe("sticky");
    const top = await page.locator(".virtual-timeline-day").first()
      .evaluate(node => getComputedStyle(node).top);
    expect(top).toBe("0px");
  });
});
