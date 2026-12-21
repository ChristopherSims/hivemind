#!/usr/bin/env node
/**
 * Playwright visual test for the live agent screens surfaces.
 *
 * Captures the real dashboard (built `dashboard/dist` served by scripts/serve_ui.py)
 * with 8 NOCA agents fed by the NOCA container bridge:
 *   01-agent-screens-1280x900.png           main-shell Agent screens tab
 *   02-workfloor-1280x900.png               Workfloor floor with 8 NOCA 8-bit stations
 *   03-workfloor-live-view-1280x900.png     live view overlay opened from the station menu
 *   04-workfloor-screens-wall-1280x900.png  Workfloor Screens wall overlay (8 live tiles)
 *   05-workfloor-station-panel-1280x900.png station panel with the selected agent's live screen
 *   06-live-studio-1280x900.png             Live studio fleet + dossier with live screens
 *   07-agent-screens-390x844.png            main-shell tab on mobile (full page)
 *   08-workfloor-screens-wall-390x844.png   Workfloor wall on mobile
 *
 * Also verifies the screen index is actually refreshing (sha changes between reads),
 * every frame image loads (naturalWidth > 0), and there are no console errors or
 * horizontal overflow.
 *
 * Usage:
 *   HIVEMIND_OWNER_TOKEN=... node scripts/noca_visual_test.mjs \
 *     --base-url http://127.0.0.1:8799 --project <project_id> --out .hermes/noca-visual/screenshots
 */
import {createRequire} from "node:module";
import {existsSync, mkdirSync} from "node:fs";
import {dirname, resolve} from "node:path";
import {fileURLToPath} from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const require = createRequire(resolve(ROOT, "dashboard", "package.json"));
const {chromium} = require("playwright");

function arg(name, fallback = "") {
  const index = process.argv.indexOf("--" + name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const baseUrl = arg("base-url", "http://127.0.0.1:8799").replace(/\/$/, "");
const project = arg("project");
const outDir = resolve(arg("out", resolve(ROOT, ".hermes", "noca-visual", "screenshots")));
const token = process.env.HIVEMIND_OWNER_TOKEN || "";
const EXPECTED = 8;
const EXPECTED_NAMES = ["Ada", "Bram", "Cleo", "Dax", "Elin", "Fay", "Gus", "Hana"];
if (!project) {
  console.error("--project is required");
  process.exit(2);
}
mkdirSync(outDir, {recursive: true});

const failures = [];
function check(condition, message) {
  if (!condition) failures.push(message);
}

async function apiIndex() {
  const response = await fetch(`${baseUrl}/v1/projects/${project}/screens`,
    {headers: {Authorization: `Bearer ${token}`}});
  if (!response.ok) throw new Error(`screen index -> ${response.status}`);
  const body = await response.json();
  return body.data.screens;
}

async function waitImages(page, selector, label) {
  await page.waitForFunction(([sel, expected]) => {
    const tiles = [...document.querySelectorAll(sel)];
    if (tiles.length < expected) return false;
    const images = [...document.querySelectorAll(`${sel} .agent-screen-img`)];
    return images.length >= expected && images.every(img => img.complete && img.naturalWidth > 0);
  }, [selector, EXPECTED], {timeout: 30000});
  const meta = await page.evaluate(([sel]) => {
    const tiles = [...document.querySelectorAll(sel)];
    return {
      tiles: tiles.length,
      withImages: tiles.filter(tile => tile.dataset.hasScreen === "true").length,
      images: tiles.filter(tile => {
        const img = tile.querySelector(".agent-screen-img");
        return img && img.complete && img.naturalWidth > 0;
      }).length,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  }, [selector]);
  check(meta.tiles === EXPECTED, `${label}: expected ${EXPECTED} tiles, saw ${meta.tiles}`);
  check(meta.withImages === EXPECTED, `${label}: expected ${EXPECTED} tiles with frames, saw ${meta.withImages}`);
  check(meta.images === EXPECTED, `${label}: expected ${EXPECTED} loaded images, saw ${meta.images}`);
  check(meta.overflow <= 0, `${label}: horizontal overflow ${meta.overflow}px`);
  return meta;
}

/**
 * Re-run a measurement until `ready` passes: a 2 s poll (or a fresh bridge tick) can swap
 * an image's src between the wait and the evaluate, so naturalWidth briefly reads 0.
 */
async function measureLoaded(page, script, ready, timeout = 20000) {
  let value = await page.evaluate(script);
  const deadline = Date.now() + timeout;
  while (!ready(value) && Date.now() < deadline) {
    await page.waitForTimeout(150);
    value = await page.evaluate(script);
  }
  return value;
}

async function ensureSignedIn(page, url) {
  await page.goto(url, {waitUntil: "domcontentloaded"});
  const workspace = page.locator("[data-testid='agent-screens-view'], .workfloor").first();
  // Loopback trust-local opens a session without a token; wait for it before touching
  // the fallback login form (which can flash briefly while POST /v1/session runs).
  for (let attempt = 0; attempt < 40; attempt++) {
    if (await page.locator("[data-testid='agent-screens-view'], .workfloor").count()) return;
    await page.waitForTimeout(250);
  }
  const login = page.locator("#credential");
  if (await login.count()) {
    if (!token) throw new Error("login screen shown but HIVEMIND_OWNER_TOKEN is unset");
    await login.fill(token);
    await login.press("Enter");
    await workspace.waitFor({state: "visible", timeout: 20000}).catch(() => undefined);
    if (await page.locator("[data-testid='agent-screens-view'], .workfloor").count()) return;
  }
  throw new Error(`workspace did not load at ${url}`);
}

function watch(page, errors, benign, tag) {
  const state = {session401: false, unread409: false};
  page.on("response", response => {
    const path = new URL(response.url()).pathname;
    if (response.status() === 401 && path === "/v1/session") state.session401 = true;
    if (response.status() === 409 && path.endsWith("/unread")) state.unread409 = true;
  });
  page.on("pageerror", error => errors.push(`${tag} pageerror: ${error.message}`));
  page.on("console", message => {
    if (message.type() !== "error") return;
    const text = message.text();
    // Known pre-existing shell behavior, unrelated to screens: the CSP header emits an
    // ignored frame-src http://[::1]:*; the SPA probes GET /v1/session once before
    // trust-local auto-login opens a session; and the board unread poll can race a
    // stale snapshot cursor (409) once while the shell retries.
    if (text.includes("frame-src")) {
      benign.push(`${tag}: ${text}`);
      return;
    }
    if (text.includes("Failed to load resource") && text.includes("401") && state.session401) {
      benign.push(`${tag}: ${text}`);
      return;
    }
    if (text.includes("Failed to load resource") && text.includes("409") && state.unread409) {
      benign.push(`${tag}: ${text}`);
      return;
    }
    errors.push(`${tag} console: ${text}`);
  });
}

async function capture(page, name) {
  const path = resolve(outDir, name);
  await page.screenshot({path, fullPage: name.includes("-390x844")});
  return path;
}

const browser = await chromium.launch({headless: true});
const results = {screenshots: [], checks: {}, consoleErrors: [], benignConsole: []};
const benign = results.benignConsole;
try {
  // Frames must be live: at least one index sha changes between two reads. Poll for up
  // to 10s so a slow first bridge tick after container start does not flake the demo.
  const first = await apiIndex();
  const firstHashes = new Map(first.map(item => [item.agent_id, item.sha256]));
  let second = first;
  let refreshed = [];
  const refreshDeadline = Date.now() + 10000;
  while (Date.now() < refreshDeadline) {
    await new Promise(resolve => setTimeout(resolve, 600));
    second = await apiIndex();
    refreshed = second.filter(item => firstHashes.get(item.agent_id)
      && firstHashes.get(item.agent_id) !== item.sha256);
    if (refreshed.length >= 1 && second.length === EXPECTED) break;
  }
  check(second.length === EXPECTED, `index: expected ${EXPECTED} screens, saw ${second.length}`);
  check(refreshed.length >= 1, "index: no frame sha changed within 10s (frames are not live)");
  results.checks.index = {screens: second.length, refreshed: refreshed.length};

  // Desktop 1280x900.
  const desktop = await browser.newContext({viewport: {width: 1280, height: 900}});
  const page = await desktop.newPage();
  const errors = [];
  watch(page, errors, benign, "desktop");

  await ensureSignedIn(page, `${baseUrl}/projects/${project}/screens`);
  await page.getByTestId("agent-screens-view").waitFor({state: "visible"});
  const screensMeta = await waitImages(page, "[data-testid='agent-screen-tile']", "screens tab 1280");
  check((await page.getByTestId("agent-screens-count").innerText()).trim() ===
    `${EXPECTED} agents · ${EXPECTED} screens`, "screens tab: count label mismatch");
  await page.waitForTimeout(800);
  results.screenshots.push(await capture(page, "01-agent-screens-1280x900.png"));
  results.checks.screensTab1280 = screensMeta;
  const tabNames = await page.evaluate(() => ({
    names: [...document.querySelectorAll("[data-testid='agent-screen-tile'] .agent-screen-name")]
      .map(el => el.firstChild?.textContent?.trim()),
    icons: document.querySelectorAll("[data-testid='agent-screen-tile'] .computer-use-icon").length,
  }));
  results.checks.screensTabNames = tabNames;
  check(JSON.stringify([...tabNames.names].sort()) === JSON.stringify([...EXPECTED_NAMES].sort()),
    `screens tab: expected agent names, saw ${tabNames.names.join(", ")}`);
  check(tabNames.icons === EXPECTED,
    `screens tab: expected ${EXPECTED} computer-use icons, saw ${tabNames.icons}`);

  await page.goto(`${baseUrl}/projects/${project}/workfloor`, {waitUntil: "domcontentloaded"});
  await page.locator(".wf-screens-toggle").waitFor({state: "visible", timeout: 30000});
  await page.waitForFunction(expected => document.querySelectorAll(".station").length >= expected,
    EXPECTED, {timeout: 30000});
  await page.waitForTimeout(600);
  results.screenshots.push(await capture(page, "02-workfloor-1280x900.png"));
  const floorMeta = await page.evaluate(() => ({
    stations: document.querySelectorAll(".station").length,
    pixelDesks: document.querySelectorAll(".station .pxdesk").length,
    stationScreens: document.querySelectorAll(".station .stage-screen").length,
    names: [...document.querySelectorAll(".station .plate-head b")]
      .map(el => el.firstChild?.textContent?.trim()),
    computerIcons: document.querySelectorAll(".station .plate-head .computer-use-icon").length,
    runtimeBadges: document.querySelectorAll(".station .wf-runtime-badge").length,
    overflow: document.documentElement.scrollWidth - window.innerWidth,
  }));
  check(floorMeta.stations === EXPECTED, `floor: expected ${EXPECTED} stations, saw ${floorMeta.stations}`);
  check(floorMeta.pixelDesks === EXPECTED, `floor: expected ${EXPECTED} pixel desks, saw ${floorMeta.pixelDesks}`);
  check(floorMeta.stationScreens === 0, "floor: live frames must not replace the 8-bit pixel agents");
  check(JSON.stringify([...floorMeta.names].sort()) === JSON.stringify([...EXPECTED_NAMES].sort()),
    `floor: expected agent names, saw ${floorMeta.names.join(", ")}`);
  check(floorMeta.computerIcons === EXPECTED,
    `floor: expected ${EXPECTED} computer-use icons next to names, saw ${floorMeta.computerIcons}`);
  check(floorMeta.runtimeBadges === 0,
    `floor: noca agents should not show a runtime text chip, saw ${floorMeta.runtimeBadges}`);
  check(floorMeta.overflow <= 0, `floor: horizontal overflow ${floorMeta.overflow}px`);
  results.checks.workfloorFloor = floorMeta;

  // Right-click -> LIVE SCREEN opens the live view overlay; clicking off dismisses it.
  await page.locator(".station").first().click({button: "right"});
  const menu = page.getByTestId("wf-station-menu");
  await menu.waitFor({state: "visible"});
  await menu.locator('[data-act="screen"]').click();
  const liveView = page.getByTestId("wf-live-view");
  await liveView.waitFor({state: "visible"});
  await page.waitForFunction(() => {
    const img = document.querySelector("[data-testid='wf-live-view'] img");
    return img && img.complete && img.naturalWidth > 0;
  }, undefined, {timeout: 20000});
  await page.waitForTimeout(700);
  results.checks.liveView = await measureLoaded(page, () => ({
    title: document.querySelector("[data-testid='wf-live-view'] h2")?.textContent?.trim() || "",
    src: document.querySelector("[data-testid='wf-live-view'] img")?.getAttribute("src") || "",
    naturalWidth: document.querySelector("[data-testid='wf-live-view'] img")?.naturalWidth || 0,
    overflow: document.documentElement.scrollWidth - window.innerWidth,
  }), value => value.naturalWidth > 0);
  check(results.checks.liveView.naturalWidth > 0, "live view: frame image did not load");
  check(results.checks.liveView.overflow <= 0, "live view: horizontal overflow");
  results.screenshots.push(await capture(page, "03-workfloor-live-view-1280x900.png"));
  await liveView.click({position: {x: 6, y: 6}});
  await liveView.waitFor({state: "detached"});
  results.checks.liveViewDismissedByOutsideClick = true;

  await page.locator(".wf-screens-toggle").click();
  await page.getByTestId("wf-screens-wall").waitFor({state: "visible"});
  const wallMeta = await waitImages(page, "[data-testid='wf-screen-tile']", "workfloor wall 1280");
  await page.waitForTimeout(900);
  results.screenshots.push(await capture(page, "04-workfloor-screens-wall-1280x900.png"));
  results.checks.workfloorWall1280 = wallMeta;

  await page.getByTestId("wf-screen-tile").first().click();
  await page.getByTestId("wf-screens-wall").waitFor({state: "hidden"});
  await page.locator(".wf-panel").waitFor({state: "visible"});
  await page.locator("[data-testid='wf-panel-screen'] img").waitFor({state: "visible"});
  await page.waitForFunction(() => {
    const img = document.querySelector("[data-testid='wf-panel-screen'] img");
    return img && img.complete && img.naturalWidth > 0;
  }, undefined, {timeout: 20000});
  await page.waitForTimeout(600);
  results.screenshots.push(await capture(page, "05-workfloor-station-panel-1280x900.png"));
  results.checks.stationPanel = await measureLoaded(page, () => {
    const img = document.querySelector("[data-testid='wf-panel-screen'] img");
    return {src: img?.getAttribute("src") || "", naturalWidth: img?.naturalWidth || 0,
      overflow: document.documentElement.scrollWidth - window.innerWidth};
  }, value => value.naturalWidth > 0);
  check(results.checks.stationPanel.naturalWidth > 0, "station panel: live screen image did not load");
  check(results.checks.stationPanel.overflow <= 0, "station panel: horizontal overflow");

  // Live studio: fleet rows + selected dossier carry live screens.
  await page.goto(`${baseUrl}/projects/${project}/studio`, {waitUntil: "domcontentloaded"});
  await page.getByTestId("studio-dossier").waitFor({state: "visible", timeout: 30000});
  await page.waitForFunction(expected =>
    document.querySelectorAll(".sq-q-item.has-screen .sq-qi-screen img").length >= expected,
  EXPECTED, {timeout: 30000});
  await page.getByTestId("studio-agent").first().click();
  await page.getByTestId("studio-live-screen").waitFor({state: "visible", timeout: 20000});
  await page.waitForFunction(() => {
    const imgs = [...document.querySelectorAll("[data-testid='studio-live-screen'] img, .sq-qi-screen img")];
    return imgs.length > 0 && imgs.every(img => img.complete && img.naturalWidth > 0);
  }, undefined, {timeout: 20000});
  await page.waitForTimeout(700);
  results.checks.liveStudio = await measureLoaded(page, () => ({
    rowsWithScreen: document.querySelectorAll(".sq-q-item.has-screen").length,
    rowThumbs: document.querySelectorAll(".sq-qi-screen img").length,
    rowIcons: document.querySelectorAll(".sq-q-item .sq-qi-name .computer-use-icon").length,
    dossierIcon: document.querySelectorAll(".sq-d-name .computer-use-icon").length,
    dossierName: document.querySelector("[data-testid='studio-dossier-name']")?.firstChild?.textContent?.trim() || "",
    dossierImg: document.querySelector("[data-testid='studio-live-screen'] img")?.naturalWidth || 0,
    overflow: document.documentElement.scrollWidth - window.innerWidth,
  }), value => value.dossierImg > 0);
  check(results.checks.liveStudio.rowsWithScreen === EXPECTED, "live studio: fleet rows missing screens");
  check(results.checks.liveStudio.rowIcons === EXPECTED,
    `live studio: expected ${EXPECTED} computer-use icons in fleet rows, saw ${results.checks.liveStudio.rowIcons}`);
  check(results.checks.liveStudio.dossierIcon === 1, "live studio: dossier name missing computer-use icon");
  check(EXPECTED_NAMES.includes(results.checks.liveStudio.dossierName),
    `live studio: expected a normal agent name in the dossier, saw ${results.checks.liveStudio.dossierName}`);
  check(results.checks.liveStudio.dossierImg > 0, "live studio: dossier live screen not loaded");
  check(results.checks.liveStudio.overflow <= 0, "live studio: horizontal overflow");
  results.screenshots.push(await capture(page, "06-live-studio-1280x900.png"));
  await desktop.close();

  // Mobile 390x844.
  const mobile = await browser.newContext({viewport: {width: 390, height: 844}});
  const phone = await mobile.newPage();
  watch(phone, errors, benign, "mobile");
  await ensureSignedIn(phone, `${baseUrl}/projects/${project}/screens`);
  await phone.getByTestId("agent-screens-view").waitFor({state: "visible"});
  results.checks.screensTab390 = await waitImages(phone, "[data-testid='agent-screen-tile']", "screens tab 390");
  await phone.waitForTimeout(600);
  results.screenshots.push(await capture(phone, "07-agent-screens-390x844.png"));

  await phone.goto(`${baseUrl}/projects/${project}/workfloor`, {waitUntil: "domcontentloaded"});
  await phone.locator(".wf-screens-toggle").waitFor({state: "visible", timeout: 30000});
  await phone.waitForFunction(expected => document.querySelectorAll(".station").length >= expected,
    EXPECTED, {timeout: 30000});
  await phone.locator(".wf-screens-toggle").click();
  await phone.getByTestId("wf-screens-wall").waitFor({state: "visible"});
  results.checks.workfloorWall390 = await waitImages(phone, "[data-testid='wf-screen-tile']", "workfloor wall 390");
  await phone.waitForTimeout(600);
  results.screenshots.push(await capture(phone, "08-workfloor-screens-wall-390x844.png"));
  await mobile.close();

  results.consoleErrors = errors;
  check(errors.length === 0, `console errors: ${errors.join(" | ")}`);
  for (const path of results.screenshots) {
    check(existsSync(path), `screenshot missing: ${path}`);
  }
} finally {
  await browser.close();
}

results.ok = failures.length === 0;
if (!results.ok) {
  console.error(JSON.stringify({failures, ...results}, null, 2));
  process.exit(1);
}
console.log(JSON.stringify(results, null, 2));
