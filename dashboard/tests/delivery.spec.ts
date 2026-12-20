import {test, expect, Page} from "@playwright/test";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {expectTabAbsent, openTab} from "./nav";

function fixture() { return JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8")); }
async function login(page: Page, observer = false) {
  const data = fixture();
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(observer ? data.observer_token : data.token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await openTab(page, "Agent conversations");
  await expect(page.getByRole("button", {name: "Mark displayed conversations read"})).toBeVisible();
  return data;
}

test("explicit reader accounting survives reload without acknowledging agent delivery", async ({page, request}) => {
  const data = await login(page);
  await expect(page.getByLabel("Unread conversations")).toHaveText("2 unread");
  await page.getByRole("button", {name: "Mark displayed conversations read"}).click();
  await expect(page.getByLabel("Unread conversations")).toHaveText("0 unread");
  await expect(page.locator(".delivery-detail").first()).toContainText("Read by you");
  await page.reload();
  await expect(page.getByLabel("Unread conversations")).toHaveText("0 unread");
  const inbox = await request.get(`/v1/agents/${data.agents[0].id}/inbox?project_id=${data.project_id}`,
    {headers: {Authorization: `Bearer ${data.token}`}});
  expect((await inbox.json()).data[0].state).toBe("available");
  await page.setViewportSize({width: 390, height: 844});
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
});

test("dead-letter retry is explicit, keeps the same envelope, and never impersonates processing", async ({page, request}) => {
  const data = fixture(), headers = {Authorization: `Bearer ${data.token}`, "Idempotency-Key": crypto.randomUUID()};
  const messageId = `msg_${crypto.randomUUID()}`;
  const created = await request.post("/v1/messages", {headers, data: {
    message_id: messageId, project_id: data.project_id, from: data.agents[1].id, to: data.agents[0].id,
    type: "inform", thread_id: `thread_${crypto.randomUUID()}`,
    content: {media_type: "text/plain", text: "Browser dead-letter canary"},
    retry_policy: {max_attempts: 1},
  }});
  expect(created.ok(), await created.text()).toBeTruthy();
  const ledger = (await (await request.get(`/v1/ledger?project_id=${data.project_id}`, {headers})).json()).data;
  const run = ledger.runs.find((item: {agent_id: string}) => item.agent_id === data.agents[0].id);
  const claimed = await request.post(`/v1/messages/${messageId}:claim`, {headers, data: {run_id: run.id}});
  expect(claimed.ok()).toBeTruthy();
  const receipt = (await claimed.json()).data;
  const failed = await request.post(`/v1/messages/${messageId}:fail`, {headers,
    data: {run_id: run.id, delivery_id: receipt.delivery_id, reason: "handler_failed"}});
  expect(failed.ok()).toBeTruthy();
  await login(page, true);
  const row = page.locator(".message").filter({hasText: "Browser dead-letter canary"});
  await expect(row).toContainText("Delivery: dead_letter");
  await expect(row.getByRole("button", {name: "Retry dead-letter message"})).toHaveCount(0);
  await page.getByRole("button", {name: "Mark displayed conversations read"}).click();
  await expect(page.getByLabel("Unread conversations")).toHaveText("0 unread");
  await page.getByRole("button", {name: "Sign out"}).click();
  await login(page);
  await expect(page.getByLabel("Unread conversations")).toHaveText("1 unread");
  await row.getByRole("button", {name: "Retry dead-letter message"}).click();
  await expect(row).toContainText("Delivery: available");
  await expect(row).toContainText("attempt 0");
  await row.getByText("Delivery history", {exact: true}).click();
  await expect(row).toContainText("requeued");
  const detail = (await (await request.get(`/v1/messages/${messageId}`, {headers})).json()).data;
  expect(detail.id).toBe(messageId);
  expect(detail.total_attempts).toBe(1);
  expect(detail.state).toBe("available");
});

test("conversation rail maps agent colors, states direction, and keeps a sticky dock on desktop and mobile", async ({page}) => {
  const data = await login(page);
  await page.setViewportSize({width: 1280, height: 900});
  const rail = page.getByTestId("conversation-rail");
  await expect(rail).toBeVisible();
  await expect(rail.getByRole("heading", {name: "Agents, in conversation."})).toBeVisible();
  await expect(rail.getByText("AUTHORIZED CONVERSATIONS", {exact: true})).toBeVisible();
  await expect(rail.getByText("Agent colors", {exact: true})).toBeVisible();
  await expect(rail.getByText("Oh my Pi worker is talking to Droid worker", {exact: true}).first()).toBeVisible();
  await expect(rail.getByText("Droid worker is talking to Oh my Pi worker", {exact: true}).first()).toBeVisible();
  await expect(rail.getByText("Agent direct message").first()).toBeVisible();
  await expect(rail.getByText("Delivery: available").first()).toBeVisible();
  await expect(rail.getByText("attempt 0").first()).toBeVisible();
  await expect(rail.getByText(/(Unread|Read) by you\. Viewing does not acknowledge receipt\./).first()).toBeVisible();
  await expect(rail.getByText("Queued for delivery. No receipt yet.").first()).toBeVisible();

  // The legend is derived from the loaded participants, not hardcoded names or ids.
  const legend = rail.locator(".legend-chip");
  await expect(legend.first()).toBeVisible();
  expect(await legend.count()).toBeGreaterThanOrEqual(2);
  const legendNames = (await legend.allTextContents()).map(name => name.trim()).sort();
  const agentNames = data.agents.map((agent: {display_name: string}) => agent.display_name).sort();
  for (const name of legendNames) expect(agentNames).toContain(name);
  expect(legendNames).toEqual(expect.arrayContaining(["Droid worker", "Oh my Pi worker"]));
  const legendColors = await legend.evaluateAll(chips => chips.map(chip => {
    const dot = chip.querySelector(".legend-dot");
    return dot ? getComputedStyle(dot).backgroundColor : "";
  }));
  expect(new Set(legendColors).size).toBeGreaterThanOrEqual(2);
  expect(legendColors.every(color => color !== "rgba(0, 0, 0, 0)" && color !== "transparent")).toBeTruthy();

  // Every card has two adjacent colored agent tile pills with no slash divider.
  const card = rail.locator(".message").first();
  await expect(card).toBeVisible();
  const halves = card.locator(".dirbar .dir-half");
  await expect(halves).toHaveCount(2);
  expect(await card.locator(".dirbar").innerText()).not.toContain("/");
  const halfColors = await halves.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor));
  expect(new Set(halfColors).size).toBe(2);
  const pillGeometry = await card.locator(".dirbar .dir-half").evaluateAll(nodes => nodes.map(node => {
    const box = node.getBoundingClientRect();
    return {left: box.left, right: box.right, top: box.top, bottom: box.bottom};
  }));
  expect(pillGeometry[0].right).toBeLessThanOrEqual(pillGeometry[1].left + 1);
  expect(Math.abs(pillGeometry[0].top - pillGeometry[1].top)).toBeLessThan(2);

  // Rail node dots carry the sender and recipient colors, and the node sits left of the card.
  const dotColors = await card.locator(".conv-rail-node .ndot")
    .evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor));
  expect(dotColors).toHaveLength(2);
  expect(dotColors[0]).not.toBe(dotColors[1]);

  const desktop = await page.evaluate(() => {
    const node = document.querySelector(".conv-rail-view .conv-rail-node")!.getBoundingClientRect();
    const inner = document.querySelector(".conv-rail-view .conv-card")!.getBoundingClientRect();
    const dockEl = document.querySelector(".conv-rail-view .conv-dock")!;
    const dock = dockEl.getBoundingClientRect();
    return {nodeRight: node.right, cardLeft: inner.left, cardRight: inner.right,
      dockLeft: dock.left, dockPosition: getComputedStyle(dockEl).position};
  });
  expect(desktop.nodeRight).toBeLessThanOrEqual(desktop.cardLeft);
  expect(desktop.dockLeft).toBeGreaterThanOrEqual(desktop.cardRight);
  expect(desktop.dockPosition).toBe("sticky");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();

  await page.setViewportSize({width: 390, height: 844});
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  const mobile = await page.evaluate(() => {
    const inner = document.querySelector(".conv-rail-view .conv-card")!.getBoundingClientRect();
    const dockEl = document.querySelector(".conv-rail-view .conv-dock")!;
    const dock = dockEl.getBoundingClientRect();
    return {cardBottom: inner.bottom, dockTop: dock.top, dockRight: dock.right,
      dockPosition: getComputedStyle(dockEl).position, width: window.innerWidth};
  });
  expect(mobile.dockPosition).toBe("static");
  expect(mobile.dockTop).toBeGreaterThanOrEqual(mobile.cardBottom);
  expect(mobile.dockRight).toBeLessThanOrEqual(mobile.width);
});

test("conversation search narrows the authorized rail and clears back to loaded items", async ({page}) => {
  await login(page);
  const rail = page.getByTestId("conversation-rail");
  const search = page.getByPlaceholder("Search authorized history");
  await search.fill("navigation breakpoint");
  await rail.getByRole("button", {name: "Search", exact: true}).click();
  await expect(rail.getByText("Can you confirm the navigation breakpoint?", {exact: true})).toBeVisible();
  await expect(rail.getByText("Header rendering on mobile:", {exact: true})).toHaveCount(0);
  await expect(rail.locator(".loaded-status")).toContainText("1 loaded");
  await search.fill("zzzz-no-message");
  await rail.getByRole("button", {name: "Search", exact: true}).click();
  await expect(rail.getByRole("heading", {name: "No matching history."})).toBeVisible();
  await expect(rail.getByText("Try a different phrase or clear the search to see this view.")).toBeVisible();
  await rail.getByRole("button", {name: "Clear search", exact: true}).click();
  await expect.poll(async () =>
    Number(await rail.locator(".timeline").getAttribute("data-vt-total"))).toBeGreaterThanOrEqual(2);
  await rail.locator(".timeline").evaluate(element => element.scrollTo(0, 0));
  await expect(rail.getByText("Can you confirm the navigation breakpoint?", {exact: true})).toBeVisible();
  await expect(rail.getByText("Header rendering on mobile:").first()).toBeVisible();
  await expect(rail.locator(".loaded-status")).toContainText("loaded items");
});

test("refresh delivery re-reads the snapshot and keeps server delivery counts", async ({page}) => {
  let snapshots = 0;
  page.on("request", request => {
    if (request.url().includes("/dashboard-snapshot")) snapshots += 1;
  });
  await login(page);
  const unread = page.getByLabel("Unread conversations");
  const before = await unread.textContent();
  await expect(page.locator(".conv-rail-view .delivery-counts")).toContainText(/retrying · \d+ dead letters/);
  const baseline = snapshots;
  await page.getByRole("button", {name: "Refresh delivery"}).click();
  await expect.poll(() => snapshots).toBeGreaterThan(baseline);
  await expect(unread).toHaveText(before ?? "");
});

test("agent conversations stay gated from human principals and show observer read-only state", async ({page}) => {
  const data = fixture();
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(data.human_token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("header .connection")).toHaveText("Live");
  await expectTabAbsent(page, "Agent conversations");
  await page.goto(`/projects/${data.project_id}/conversations`);
  await expect(page.getByTestId("conversation-rail")).toHaveCount(0);
  await expect(page.getByText("Can you confirm the navigation breakpoint?")).toHaveCount(0);
  await page.getByRole("button", {name: "Sign out"}).click();
  await login(page, true);
  const rail = page.getByTestId("conversation-rail");
  await expect(rail.getByTestId("observer-banner")).toContainText("Observer read-only preview");
  await expect(rail.getByTestId("observer-banner")).toContainText("No direct message sending is offered here");
});
