import {expect, test, type Page} from "@playwright/test";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";

/**
 * The dashboard accepts a bootstrap credential at load time: a
 * meta[name="hivemind-bootstrap-credential"] tag or the test harness global
 * window.__HIVEMIND_BOOTSTRAP_TOKEN__ (injected here with addInitScript). It is a convenience,
 * not a bypass: the page gets the same credential a human would type, and the server still
 * authorizes every request through one path. These tests pin both halves -- the gate disappears
 * when the credential is there, and it stays (with an error) when it is wrong.
 */
const fixture = () => JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));

async function inject(page: Page, value: string) {
  await page.addInitScript(token => {
    (window as unknown as {__HIVEMIND_BOOTSTRAP_TOKEN__?: string}).__HIVEMIND_BOOTSTRAP_TOKEN__ = token;
  }, value);
}

test("an injected credential skips the login screen", async ({page}) => {
  await inject(page, fixture().token);
  await page.goto("/");
  await expect(page.getByRole("button", {name: "Agent conversations", exact: true})).toBeVisible();
  await expect(page.getByLabel("Local human credential")).toHaveCount(0);
});

test("without an injected credential the login screen still asks", async ({page}) => {
  await page.goto("/");
  await expect(page.getByLabel("Local human credential")).toBeVisible();
  await expect(page.getByRole("button", {name: "Open workspace"})).toBeVisible();
});

test("a wrong injected credential fails at the gate rather than rendering a blank page", async ({page}) => {
  await inject(page, "definitely-not-the-owner-token");
  await page.goto("/");
  await expect(page.getByLabel("Local human credential")).toBeVisible();
  // The failure is reported where the human can act on it, not swallowed.
  await expect(page.getByRole("alert")).toContainText("401: authentication required");
});
