/**
 * Screenshot the public portfolio + dashboard editor harnesses.
 *
 * Writes to tmp/portfolio-shots/ (untracked). Does not touch the DB.
 *
 *   npx tsx e2e/visual/shot-portfolio.ts
 */
import { chromium, type Browser } from "playwright";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

const PORT = Number(process.env.VISUAL_PORT ?? 4191);
const BASE_URL = `http://localhost:${PORT}`;
const CHROMIUM_PATH = "/Applications/Chromium.app/Contents/MacOS/Chromium";
const SCREENSHOT_DIR = path.join(__dirname, "..", "..", "tmp", "portfolio-shots");

const SURFACES = [
  { slug: "public", path: "/review/harness/creator-portfolio", settleMs: 400 },
  { slug: "settings", path: "/review/harness/creator-portfolio-editor", settleMs: 600 },
] as const;

const VIEWPORTS = [
  { name: "1440", width: 1440, height: 900 },
  { name: "390", width: 390, height: 844 },
  { name: "375", width: 375, height: 812 },
] as const;

const THEMES = ["light", "dark"] as const;

async function waitForServer(url: string, timeoutMs: number): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status > 0) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Dev server did not respond at ${url} within ${timeoutMs}ms`);
}

function startDevServer(): ChildProcess {
  const child = spawn("npx", ["next", "dev", "--port", String(PORT)], {
    cwd: path.join(__dirname, "..", ".."),
    env: { ...process.env, NODE_ENV: "development" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (d) => process.stdout.write(`[next dev] ${d}`));
  child.stderr?.on("data", (d) => process.stderr.write(`[next dev] ${d}`));
  return child;
}

async function main() {
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const server = startDevServer();
  const killServer = () => {
    if (server.pid) {
      try {
        process.kill(server.pid, "SIGTERM");
      } catch {
        /* already dead */
      }
    }
  };
  process.on("SIGINT", () => {
    killServer();
    process.exit(1);
  });

  let browser: Browser | undefined;
  try {
    await waitForServer(BASE_URL, 90_000);
    browser = await chromium.launch({ executablePath: CHROMIUM_PATH });
    const light = await browser.newContext({ permissions: ["clipboard-write"] });
    const dark = await browser.newContext({ permissions: ["clipboard-write"] });
    await dark.addInitScript(() => {
      window.localStorage.setItem("theme", "dark");
    });
    await light.addInitScript(() => {
      window.localStorage.setItem("theme", "light");
    });
    const contexts = { light, dark };

    for (const surface of SURFACES) {
      for (const viewport of VIEWPORTS) {
        for (const theme of THEMES) {
          const page = await contexts[theme].newPage();
          await page.setViewportSize({
            width: viewport.width,
            height: viewport.height,
          });
          await page.goto(`${BASE_URL}${surface.path}`, {
            waitUntil: "networkidle",
            timeout: 60_000,
          });
          await page.waitForTimeout(surface.settleMs);
          const filename = `${surface.slug}--${viewport.name}--${theme}.png`;
          await page.screenshot({
            path: path.join(SCREENSHOT_DIR, filename),
            fullPage: true,
          });
          console.log(`wrote ${filename}`);
          if (viewport.name === "1440" && surface.slug === "public") {
            const hero = page.locator("header");
            await hero.screenshot({
              path: path.join(SCREENSHOT_DIR, `public-hero--${viewport.name}--${theme}.png`),
            });
            console.log(`wrote public-hero--${viewport.name}--${theme}.png`);
            const analytics = page.getByTestId("portfolio-analytics");
            if (await analytics.count()) {
              await analytics.scrollIntoViewIfNeeded();
              await page.waitForTimeout(200);
              await analytics.screenshot({
                path: path.join(
                  SCREENSHOT_DIR,
                  `public-analytics--${viewport.name}--${theme}.png`,
                ),
              });
              console.log(`wrote public-analytics--${viewport.name}--${theme}.png`);
            }
          }
          if (viewport.name === "1440" && surface.slug === "settings") {
            const brands = page.getByTestId("portfolio-ugc-deals");
            if (await brands.count()) {
              await brands.scrollIntoViewIfNeeded();
              await page.waitForTimeout(200);
              await brands.screenshot({
                path: path.join(
                  SCREENSHOT_DIR,
                  `settings-brands--${viewport.name}--${theme}.png`,
                ),
              });
              console.log(`wrote settings-brands--${viewport.name}--${theme}.png`);
            }
          }
          if (viewport.name === "1440") {
            const connect = page.locator("#connect");
            if (await connect.count()) {
              await connect.scrollIntoViewIfNeeded();
              await page.waitForTimeout(200);
              const connectName = `${surface.slug}-connect--${viewport.name}--${theme}.png`;
              await connect.screenshot({
                path: path.join(SCREENSHOT_DIR, connectName),
              });
              console.log(`wrote ${connectName}`);
            }
          }
          await page.close();
        }
      }
    }
  } finally {
    await browser?.close();
    killServer();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
