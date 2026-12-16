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
