import {test, expect} from "@playwright/test";
import {resolve} from "node:path";

test("desktop pairing and phone login handle replacement, failure and restore", async ({page}) => {
  let paired = false;
  let requests = 0;
  let checks = 0;
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const desktop = url.protocol === "http:";
    if (!path.startsWith("/v1/")) {
      return route.fulfill({path: resolve("dist", path === "/" ? "index.html" : path.slice(1))});
    }
    if (path === "/v1/phone-pairing") {
      if (request.method() === "GET") {
        checks++;
        if (checks === 1) return route.fulfill({status: 503, json: {}});
        return route.fulfill({json: {data: {pairing_id: "attempt-4", status: checks === 2 ? "pending" : "paired"}}});
      }
      requests++;
      if (requests === 3) return route.fulfill({status: 503, json: {}});
      return route.fulfill({json: {data: {pairing_id: "attempt-" + requests, code: requests === 2 ? "23456789" : "01234567", expires_in: 120, host: "192.168.1.20", fingerprint: "A".repeat(43) + "="}}});
    }
    if (path === "/v1/phone-pairing/redeem") {
      paired = request.postDataJSON().code === "01234567";
    }
    if (path.includes("session") || path.endsWith("redeem")) {
      return desktop || paired
        ? route.fulfill({json: {data: {role: "admin", csrf_token: "fixture"}}})
        : route.fulfill({status: 401, json: {error: {message: "Invalid or expired code"}}});
    }
    return route.fulfill({json: {data: []}});
  });
  for (const [width, height] of [[1280, 900], [390, 844]]) {
    await page.setViewportSize({width, height});
    if (width === 1280) {
      await page.goto("http://127.0.0.1:8765/");
      await page.getByRole("button", {name: "Pair phone"}).click();

      await expect(page.getByText("01234567")).toBeVisible();
      await expect(page.locator(".pair-phone svg")).toBeVisible();
      expect(requests).toBe(1);
      await page.getByText("Replace code").click();
      await expect(page.getByText("23456789")).toBeVisible();
      await page.getByRole("button", {name: "Close", exact: true}).click();
      await page.getByRole("button", {name: "Pair phone"}).click();
      await expect(page.getByText(/Could not update phone access/)).toBeVisible();
      await expect(page.locator(".pair-phone svg")).toHaveCount(0);
      await page.getByText("Generate code").click();
      await expect(page.locator(".pair-phone svg")).toBeVisible();
      expect(requests).toBe(4);
      await expect(page.getByText("01234567")).toBeVisible();
      await expect.poll(() => checks).toBe(2);
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect(page.getByText("Phone paired successfully")).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page.screenshot({path: test.info().outputPath("confirmation.png")});
    } else {
      await page.goto("https://192.168.1.20:8443/");
      await page.getByLabel("Phone pairing code").fill("11111111");
      await page.getByText("Pair and open").click();
      await expect(page.getByRole("alert")).toContainText("Invalid or expired code");
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({path: test.info().outputPath("pair-" + width + ".png")});
  }
  await page.getByLabel("Phone pairing code").fill("01234567");
  await page.getByText("Pair and open").click();
  await expect(page.locator(".shell")).toBeVisible();
  await page.reload();
  await expect(page.locator(".shell")).toBeVisible();
  await expect(page.getByRole("button", {name:"Pair phone"})).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("disconnect one paired phone without changing the active code", async ({page}) => {
  await page.setViewportSize({width: 1280, height: 900});
  let fail = true;
  const phones = [{id: "012abc123", paired_at: 1775000000}, {id: "456def789", paired_at: 1774000000}];
  await page.route("**/*", route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (!path.startsWith("/v1/")) {
      return route.fulfill({path: resolve("dist", path === "/" ? "index.html" : path.slice(1))});
    }
    if (path === "/v1/session") return route.fulfill({json: {data: {role:"admin", csrf_token:"fixture"}}});
    if (path === "/v1/phone-pairing/phones") return route.fulfill({json: {data: phones}});
    if (path === "/v1/phone-pairing/phones/012abc123" && req.method() === "DELETE") {
      if (fail) { fail = false; return route.fulfill({status: 503, json: {}}); }
      phones.shift();
      return route.fulfill({json: {data: {disconnected: 1}}});
    }
    if (path === "/v1/phone-pairing") return route.fulfill({json: {data: {
      pairing_id: "current", status: "pending", code: "01234567", expires_in: 120,
      host: "192.168.1.20", fingerprint: "A".repeat(43) + "=",
    }}});
    return route.fulfill({json: {data: []}});
  });
  await page.addInitScript(() => {
    (window as unknown as {confirm: () => boolean}).confirm = () => {
      throw new Error("window.confirm must not be called");
    };
  });
  await page.goto("http://127.0.0.1:8765/");
  await page.getByRole("button", {name:"Pair phone"}).click();
  const remove = page.getByRole("button", {name:"Disconnect Phone 012ABC"});
  await expect(remove).toBeEnabled();
  await page.screenshot({path: test.info().outputPath("phones.png")});
  await remove.click();
  const confirm = page.getByRole("dialog", {name: /Disconnect Phone 012ABC/});
  await expect(confirm).toBeVisible();
  await expect(confirm.getByRole("button", {name: "Cancel"})).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(confirm).toHaveCount(0);
  expect(fail).toBe(true);
  await remove.click();
  await confirm.getByRole("button", {name: "Disconnect phone", exact: true}).click();
  await expect(page.getByText(/Could not confirm disconnection/)).toBeVisible();
  await remove.click();
  await confirm.getByRole("button", {name: "Disconnect phone", exact: true}).click();
  await expect(remove).toHaveCount(0);
  await expect(page.getByText("Phone 012ABC disconnected.")).toBeVisible();
  await expect(page.getByRole("button", {name:"Disconnect Phone 456DEF"})).toBeEnabled();
  await expect(page.getByText("01234567")).toBeVisible();
});

test("a pending pairing code can be cancelled when no phones are paired", async ({page}) => {
  await page.setViewportSize({width: 1280, height: 900});
  let codeActive = false;
  let issues = 0;
  let deletes = 0;
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (!path.startsWith("/v1/")) {
      return route.fulfill({path: resolve("dist", path === "/" ? "index.html" : path.slice(1))});
    }
    if (path === "/v1/session") return route.fulfill({json: {data: {role: "admin", csrf_token: "fixture"}}});
    if (path === "/v1/phone-pairing/phones") return route.fulfill({json: {data: []}});
    if (path === "/v1/phone-pairing") {
      if (request.method() === "DELETE") {
        deletes++;
        codeActive = false;
        return route.fulfill({json: {data: {disconnected: 0}}});
      }
      if (request.method() === "POST") {
        issues++;
        codeActive = true;
        return route.fulfill({json: {data: {
          pairing_id: "pending-" + issues, code: "01234567", expires_in: 120,
          host: "192.168.1.20", fingerprint: "A".repeat(43) + "=",
        }}});
      }
      return route.fulfill({json: {data: codeActive
        ? {pairing_id: "pending-" + issues, status: "pending"}
        : {pairing_id: null, status: "inactive"}}});
    }
    return route.fulfill({json: {data: []}});
  });
  await page.goto("http://127.0.0.1:8765/");
  await page.getByRole("button", {name: "Pair phone"}).click();
  await expect(page.getByText("01234567")).toBeVisible();
  const disconnectAll = page.getByRole("button", {name: "Disconnect all phones"});
  await expect(disconnectAll).toBeEnabled();
  await disconnectAll.click();
  await page.getByRole("dialog", {name: "Disconnect all phones?"})
    .getByRole("button", {name: "Disconnect all phones", exact: true}).click();
  await expect.poll(() => deletes).toBe(1);
  await expect(page.getByText("01234567")).toHaveCount(0);
  await expect(page.getByText("Disconnected phones: 0. Pending code cancelled.")).toBeVisible();
  await expect(disconnectAll).toBeDisabled();
  expect(errors).toEqual([]);
});
