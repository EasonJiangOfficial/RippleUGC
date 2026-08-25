/**
 * Screenshot the Editing jobs list: hover a card, then open the slideout.
 *
 * Writes to tmp/editing-jobs-shots/ (untracked). Does not touch the DB.
 *
 *   VISUAL_PORT=4193 npx tsx e2e/visual/shot-editing-jobs.ts
 */
import { chromium, type Browser } from "playwright";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const PORT = Number(process.env.VISUAL_PORT ?? 4193);
const BASE_URL = `http://localhost:${PORT}`;
const CHROMIUM_PATH = "/Applications/Chromium.app/Contents/MacOS/Chromium";
const SCREENSHOT_DIR = path.join(__dirname, "..", "..", "tmp", "editing-jobs-shots");
const HARNESS = "/review/harness/editing-jobs";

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

  const notes: string[] = [];
  let browser: Browser | undefined;
  try {
    await waitForServer(BASE_URL, 90_000);
    browser = await chromium.launch({ executablePath: CHROMIUM_PATH });
    const context = await browser.newContext();
    await context.addInitScript(() => {
      window.localStorage.setItem("theme", "dark");
    });

    const desktop = await context.newPage();
    await desktop.setViewportSize({ width: 1440, height: 900 });
    await desktop.goto(`${BASE_URL}${HARNESS}`, {
      waitUntil: "networkidle",
      timeout: 60_000,
    });
    await desktop.waitForTimeout(400);

    const card = desktop.getByTestId("editing-job-row").first();
    await card.hover();
    await desktop.waitForTimeout(200);
    await desktop.screenshot({
      path: path.join(SCREENSHOT_DIR, "1440-hover.png"),
      fullPage: false,
    });
    notes.push("wrote 1440-hover.png");

    await card.click();
    const dialog = desktop.getByRole("dialog", { name: "Post details" });
    await dialog.waitFor({ state: "visible", timeout: 8_000 });
    await desktop.waitForTimeout(500);
    const box = await dialog.boundingBox();
    if (!box) throw new Error("Slideout dialog has no bounding box");
    if (box.x < 1440 * 0.35) {
      throw new Error(
        `Dialog is not a right drawer (x=${box.x}, expected toward the right)`,
      );
    }
    if (box.height < 700) {
      throw new Error(
        `Dialog is not full-height (height=${box.height}, expected a side panel)`,
      );
    }
    notes.push(
      `1440 slideout box x=${Math.round(box.x)} y=${Math.round(box.y)} w=${Math.round(box.width)} h=${Math.round(box.height)}`,
    );
    await desktop.screenshot({
      path: path.join(SCREENSHOT_DIR, "1440-slideout.png"),
      fullPage: false,
    });
    notes.push("wrote 1440-slideout.png");
    await desktop.close();

    const mobile = await context.newPage();
    await mobile.setViewportSize({ width: 375, height: 812 });
    await mobile.goto(`${BASE_URL}${HARNESS}`, {
      waitUntil: "networkidle",
      timeout: 60_000,
    });
    await mobile.waitForTimeout(400);
    await mobile.getByTestId("editing-job-row").first().click();
    const mobileDialog = mobile.getByRole("dialog", { name: "Post details" });
    await mobileDialog.waitFor({ state: "visible", timeout: 8_000 });
    await mobile.waitForTimeout(500);
    const mobileBox = await mobileDialog.boundingBox();
    if (!mobileBox) throw new Error("Mobile slideout has no bounding box");
    if (mobileBox.width < 300) {
      throw new Error(`Mobile slideout too narrow (${mobileBox.width})`);
    }
    const close = mobile.getByRole("button", { name: "Close" });
    if (!(await close.isVisible())) {
      throw new Error("Close control is not visible at 375");
    }
    notes.push(
      `375 slideout box x=${Math.round(mobileBox.x)} w=${Math.round(mobileBox.width)} h=${Math.round(mobileBox.height)}`,
    );
    await mobile.screenshot({
      path: path.join(SCREENSHOT_DIR, "375-slideout.png"),
      fullPage: false,
    });
    notes.push("wrote 375-slideout.png");
    await mobile.close();

    writeFileSync(
      path.join(SCREENSHOT_DIR, "proof.txt"),
      notes.join("\n") + "\n",
    );
    console.log(notes.join("\n"));
  } finally {
    await browser?.close();
    killServer();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
