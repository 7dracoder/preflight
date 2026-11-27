import puppeteer from "puppeteer";
import fs from "node:fs/promises";

const TIMES = [2, 5, 8, 11, 15.5, 20, 27, 37, 52, 60, 65, 74, 79];
const OUT = ".local/keys";
await fs.mkdir(OUT, { recursive: true });

const browser = await puppeteer.launch({ headless: "new" });
const page = await browser.newPage();
await page.setViewport({ width: 1920, height: 1080 });
await page.goto("http://127.0.0.1:5199/?clean=1", { waitUntil: "networkidle0" });
await page.waitForFunction("window.OPENER && window.OPENER.ready", { timeout: 60000 });
await page.evaluate(() => document.fonts.ready);

for (const time of TIMES) {
  await page.evaluate(async (seconds) => {
    window.OPENER.tl.pause(seconds);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, time);
  await page.screenshot({ path: `${OUT}/${String(time).replace(".", "_")}.png` });
}

await browser.close();
console.log("snapped", TIMES.join(", "));
