/** Optional licensed-photo selection check. No provider request or synthetic AI output.
 * Supply LIGHTCRAFT_ARCHAEOLOGY_PHOTO; keep downloaded media in ignored corpus/.
 */
import assert from "node:assert/strict";
import { mkdir, access } from "node:fs/promises";
import path from "node:path";
import { chromium, webkit } from "playwright";

const photoPath = process.env.LIGHTCRAFT_ARCHAEOLOGY_PHOTO || "corpus/reconstruction/temple-of-saturn.jpg";
await access(photoPath);
const engine = process.env.LIGHTCRAFT_TEST_BROWSER || "chromium";
const driver = { chromium, webkit }[engine];
if (!driver) throw new Error("Use chromium or webkit for LIGHTCRAFT_TEST_BROWSER");
const browser = await driver.launch({ headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1180, height: 820 }, isMobile: true, hasTouch: true });
  const page = await context.newPage(); const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  let transmissions = 0;
  page.on("request", r => { if (r.url().includes("/v1/reconstruct")) transmissions++; });
  const call = (command, params = {}) => page.evaluate(async ({ command, params }) =>
    JSON.parse(await lightcraft.command(command, JSON.stringify(params))), { command, params });
  async function poll(fn) {
    const deadline = Date.now() + 180000;
    while (Date.now() < deadline) { const value = await fn(); if (value) return value; await page.waitForTimeout(400); }
    throw new Error("Licensed photo import timed out");
  }
  await page.goto(process.env.LIGHTCRAFT_TEST_URL || "http://127.0.0.1:8765", { waitUntil: "domcontentloaded" });
  await page.locator(".studio-header").waitFor({ timeout: 180000 });
  await page.locator("#files_picker").setInputFiles(photoPath);
  const photo = await poll(async () => (await call("catalog.query", { limit: 200 })).photos.find(p => p.fileName === path.basename(photoPath))?.id);
  await call("library.select", { ids: [photo] });
  if (await page.locator("#library_dialog").evaluate(d => d.open)) await page.locator("#library_dialog").evaluate(d => d.close());
  await page.getByRole("tab", { name: "Effects", exact: true }).click();
  await page.locator(".reconstruct-launch").click();
  const workspace = page.locator(".reconstruct-workspace");
  await workspace.waitFor({ timeout: 180000 });
  const canvas = workspace.locator("canvas").first();
  const dimensions = await canvas.evaluate(c => ({ width: c.width, height: c.height }));
  assert.ok(Math.max(dimensions.width, dimensions.height) <= 768);
  assert.ok(dimensions.width > 100 && dimensions.height > 100);
  await workspace.locator("[data-name]").fill(process.env.LIGHTCRAFT_ARCHAEOLOGY_SITE || "Temple of Saturn, Rome");
  let box = await canvas.boundingBox();
  await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.07);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.07, { steps: 16 });
  await page.mouse.up();
  await workspace.locator('[data-tool="protect"]').click();
  await page.mouse.move(box.x + box.width * 0.36, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.65, { steps: 16 });
  await page.mouse.up();
  const coverage = await workspace.locator(".reconstruct-mask").evaluate(c => {
    const pixels = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let allowed = 0, protectedPixels = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] && pixels[i] === 65) allowed++;
      if (pixels[i + 3] && pixels[i] === 255) protectedPixels++;
    }
    return { allowed, protectedPixels };
  });
  assert.ok(coverage.allowed > 100 && coverage.protectedPixels > 10);
  assert.equal((await call("develop.get", { id: photo })).reconstruction, undefined);
  assert.equal(transmissions, 0);
  assert.deepEqual(errors, []);
  const dir = "target/mobile-lab-screenshots/reconstruction"; await mkdir(dir, { recursive: true });
  await page.screenshot({ path: dir + "/" + path.basename(process.env.LIGHTCRAFT_ARCHAEOLOGY_SCREENSHOT || "licensed-photo-selection.png"), fullPage: true });
  console.log(JSON.stringify({ engine, photo: path.basename(photoPath), dimensions, coverage, transmissions, result: "Selection only; no AI quality claim" }));
} finally { await browser.close(); }
