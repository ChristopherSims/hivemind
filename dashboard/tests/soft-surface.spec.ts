import {expect, test, type Page} from "@playwright/test";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {openTab} from "./nav";

/**
 * The soft surface language is a set of tokens, and a token is only real if it is applied. A
 * restyle that reverts a card to a 4px box, a tab to a rectangle, or the primary action to a flat
 * fill is invisible to every behavioural spec, so it is measured here instead.
 */
function fixture() {
  return JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
}

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(fixture().token);
  await page.getByRole("button", { name: "Open workspace" }).click();
  await expect(page.locator("header .connection")).toHaveText("Live");
}

test("surfaces stay soft: rounded, lifted, and pastel rather than boxed", async ({page}) => {
  await page.setViewportSize({width: 1280, height: 900});
  await signIn(page);

  const radii = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    return {
      panel: parseFloat(root.getPropertyValue("--radius-panel")),
      tile: parseFloat(root.getPropertyValue("--radius-tile")),
      control: parseFloat(root.getPropertyValue("--radius-control")),
    };
  });
  expect(radii.tile).toBe(22);
  expect(radii.panel).toBe(18);
  expect(radii.control).toBe(12);

  // Header controls are rounded, not rectangles.
  const controlRadius = await page.locator(".app-header .group-trigger").first()
    .evaluate(el => parseFloat(getComputedStyle(el).borderTopLeftRadius));
  expect(controlRadius).toBeGreaterThanOrEqual(7);

  // The composer is a card with a real radius and a shadow, not a hairline box.
  const composer = await page.locator(".composer").first().evaluate(el => {
    const cs = getComputedStyle(el);
    return {radius: parseFloat(cs.borderTopLeftRadius), shadow: cs.boxShadow};
  });
  expect(composer.radius).toBeGreaterThanOrEqual(14);
  expect(composer.shadow).not.toBe("none");

  // Chat rows are uniform rounded Bento rows, painted on the surface (not outlined cards).
  const card = await page.locator(".message").first().evaluate(el => {
    const cs = getComputedStyle(el);
    return {radius: parseFloat(cs.borderTopLeftRadius), bottomRight: parseFloat(cs.borderBottomRightRadius),
      background: cs.backgroundColor, shadow: cs.boxShadow};
  });
  expect(card.radius).toBeGreaterThanOrEqual(10);
  expect(card.radius).toBe(card.bottomRight);
  expect(card.background).not.toBe("rgba(0, 0, 0, 0)");
  expect(card.shadow).toBe("none");

  // The primary action is a gradient with a glow, not a flat fill. Checked before leaving the
  // board, because the composer only exists on a board view.
  const send = await page.locator(".composer-send").first().evaluate(el => {
    const cs = getComputedStyle(el);
    return {image: cs.backgroundImage, shadow: cs.boxShadow};
  });
  expect(send.image).toContain("linear-gradient");
  expect(send.shadow).not.toBe("none");

  // The empty state is a dashed, textured, lifted block: the texture is what stops it reading
  // as a failed load. Goals is empty in the fixture, so it always renders one.
  await openTab(page, "Goals");
  const empty = await page.locator(".goal-empty").first().evaluate(el => {
    const cs = getComputedStyle(el);
    return {radius: parseFloat(cs.borderTopLeftRadius), style: cs.borderTopStyle,
      texture: cs.backgroundSize};
  });
  expect(empty.radius).toBeGreaterThanOrEqual(20);
  expect(empty.style).toBe("dashed");
  expect(empty.texture).toBe("18px 18px");
});
