/**
 * Capture the real product for the film.
 *
 * Opens the running app, rehearses the VIP change for real, records the layout
 * of every panel, saves a full-page screenshot at 2x, then grabs 48 successive
 * frames of the live 3D population so the video can rotate the actual canvas
 * instead of faking it.
 */
import puppeteer from "puppeteer";
import fs from "node:fs/promises";
import path from "node:path";

const APP = process.env.APP || "http://127.0.0.1:8787/";
const OUT = path.resolve("video/assets");
await fs.mkdir(OUT, { recursive: true });

const browser = await puppeteer.launch({ headless: "new" });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000, deviceScaleFactor: 2 });
await page.goto(APP, { waitUntil: "networkidle0", timeout: 90_000 });
await page.waitForSelector(".proposal", { timeout: 30_000 });
await page.evaluate(() => document.fonts.ready);
await new Promise((resolve) => setTimeout(resolve, 900));

// Rehearse the first proposal. This writes nothing to Flagsmith.
await page.$$eval('.proposal button[data-action="simulate"]', (buttons) => buttons[0]?.click());
await page.waitForFunction(
  () => {
    const text = document.querySelector(".big-number")?.textContent?.trim();
    return text && text !== "0";
  },
  { timeout: 30_000 },
);
await new Promise((resolve) => setTimeout(resolve, 1400));

const layout = await page.evaluate(() => {
  const box = (selector) => {
    const el = document.querySelector(selector);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height };
  };
  const panelOf = (selector) => {
    const el = document.querySelector(selector);
    if (!el) return null;
    const r = el.closest(".panel").getBoundingClientRect();
    return { x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height };
  };
  return {
    page: {
      width: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight,
    },
    topbar: box(".topbar"),
    experiment: panelOf("#experiment-body"),
    proposals: panelOf("#proposal-list"),
    report: panelOf("#report"),
    reportInner: box("#report"),
    firstRehearse: box('.proposal button[data-action="simulate"]'),
    firstSlider: box('.proposal input[type="range"]'),
    firstCard: box(".proposal"),
    bigNumber: box(".big-number"),
    reasons: box(".reasons"),
    flags: box(".flags"),
    population: panelOf("#population"),
    populationCanvas: box("#population"),
    audit: panelOf("#audit-body"),
    auditHigh: box(".audit-item.high"),
    auditAll: box(".audit"),
    method: panelOf(".method"),
    footer: box(".footer"),
    result: box(".proposal-result:not([hidden])"),
    amount: box(".big-number"),
  };
});

await fs.writeFile(path.join(OUT, "layout.json"), JSON.stringify(layout, null, 2));
await page.screenshot({ path: path.join(OUT, "app-full.png"), fullPage: true });

// The 3D view rotates by itself; capture it so the film can show real motion.
const clip = await page.evaluate(() => {
  const el = document.querySelector("#population");
  el.scrollIntoView({ block: "center" });
  const r = el.getBoundingClientRect();
  // Puppeteer clips in page coordinates, not viewport coordinates.
  return {
    x: Math.round(r.x + scrollX),
    y: Math.round(r.y + scrollY),
    w: Math.round(r.width),
    h: Math.round(r.height),
  };
});
await new Promise((resolve) => setTimeout(resolve, 800));

const FRAMES = 96;
for (let index = 0; index < FRAMES; index += 1) {
  await page.screenshot({
    path: path.join(OUT, `pop-${String(index).padStart(2, "0")}.png`),
    clip: { x: clip.x, y: clip.y, width: clip.w, height: clip.h },
  });
  await new Promise((resolve) => setTimeout(resolve, 90));
}

await browser.close();
process.stdout.write(`${JSON.stringify(layout, null, 2)}\n`);
process.stdout.write(`\nCaptured ${FRAMES} population frames at ${clip.w}x${clip.h}\n`);
