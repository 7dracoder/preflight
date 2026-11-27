import puppeteer from "puppeteer";
import { mkdir } from "node:fs/promises";

const URL = process.env.URL || "http://127.0.0.1:5199/?clean=1";
const FPS = Number(process.env.FPS || 30);
const OUT = process.env.OUT || "frames";

await mkdir(OUT, { recursive: true });
console.log(`launching for ${URL}`);

const browser = await puppeteer.launch({ headless: "new" });
console.log("browser up");
const page = await browser.newPage();
await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });
await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 120_000 });
console.log("dom loaded");
await page.waitForFunction("window.OPENER && window.OPENER.ready", { timeout: 120_000 });
console.log("timeline ready");
await page.evaluate(() => {
  window.OPENER.tl.pause(0);
});

const DURATION = await page.evaluate(() => window.OPENER.DURATION);
const total = Math.ceil(DURATION * FPS);
const first = Math.round(Number(process.env.START ?? 0) * FPS);
const last = Math.round(Number(process.env.END ?? DURATION) * FPS);
console.log(`${first}..${last} of ${total} frames @ ${FPS}fps (${DURATION}s) -> ${OUT}/`);

for (let index = first; index < last; index += 1) {
  const time = index / FPS;
  await page.evaluate(async (seconds) => {
    if (window.OPENER.seekFrame) await window.OPENER.seekFrame(seconds);
    else window.OPENER.tl.time(seconds);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, time);

  await page.screenshot({
    path: `${OUT}/f${String(index).padStart(5, "0")}.png`,
    clip: { x: 0, y: 0, width: 1920, height: 1080 },
    optimizeForSpeed: true,
  });

  if (index % FPS === 0) process.stdout.write(`\r${index}/${total}  ${time.toFixed(1)}s`);
}

console.log(`\nDone: ${total} frames`);
await browser.close();
