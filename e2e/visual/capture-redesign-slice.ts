/**
 * Redesign capture — analytics / campaigns / inspiration slice.
 *
 * Drives an ALREADY-RUNNING `next dev` (this worktree is shared by several
 * agents, and Next 16 refuses a second dev server in the same directory), logs
 * in as the seeded local e2e user, and shoots each surface at 1440 and 390 in
 * BOTH themes.
 *
 * The theme is set through `localStorage.theme` + the `dark` class BEFORE
 * navigation, because tailwind.config uses `darkMode: "class"` — a
 * `colorScheme` emulation would change nothing at all, and a previous agent
 * shot a whole "dark" set that was really light.
 *
 *   BASE_URL=http://localhost:3477 npx tsx e2e/visual/capture-redesign-slice.ts
 */
import { chromium, type Page } from "playwright";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3477";
const CHROMIUM_PATH = "/Applications/Chromium.app/Contents/MacOS/Chromium";
const OUT = path.join(__dirname, "screenshots", "redesign-slice");
const EMAIL = process.env.TEST_USER_EMAIL ?? "e2e-test@example.com";
const PASSWORD = process.env.TEST_USER_PASSWORD ?? "TestPassword123!";

interface Surface {
  slug: string;
  path: string;
  settleMs?: number;
  action?: (page: Page) => Promise<void>;
  /** Runs before navigation (network stubs for a state the data cannot reach). */
  before?: (page: Page) => Promise<void>;
  /** Runs after the screenshot, to undo whatever `before` set up. */
  after?: (page: Page) => Promise<void>;
  /**
   * Capture this many stacked frames down the page.
   *
   * `fullPage: true` is USELESS inside this app: AppLayout puts the whole
   * creator shell in `h-screen overflow-hidden` with
   * `<main className="flex-1 overflow-y-auto">` as the real scroll container,
   * so the document itself never exceeds the viewport and a "full page"
   * screenshot silently returns exactly one screen. Long surfaces therefore
   * scroll `main` and shoot a frame per screen.
   */
  frames?: number;
}

const SURFACES: Surface[] = [
  { slug: "campaigns-list", path: "/campaigns", settleMs: 1200, frames: 2 },
  {
    // The EMPTY campaigns list. The seeded local database always has one
    // campaign, so the empty state is reached by answering the list endpoint
    // with [] rather than by deleting rows out from under another agent.
    slug: "campaigns-empty",
    path: "/campaigns",
    settleMs: 1400,
    before: async (page) => {
      await page.route("**/api/campaigns**", async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
      });
    },
    after: async (page) => {
      await page.unroute("**/api/campaigns**");
    },
  },
  {
    // The campaign detail page is the slice's densest surface (stat tiles,
    // the platform area chart, the leaderboard, the scheduled-posts list) and
    // its id is per-database, so it is reached by clicking the first card
    // rather than hardcoded.
    slug: "campaign-detail",
    path: "/campaigns",
    settleMs: 1000,
    frames: 6,
    action: async (page) => {
      await page.locator('[data-tutorial="campaign-list"] h3').first().click();
      await page.waitForURL(/\/campaigns\/[^/]+$/, { timeout: 30_000 }).catch(() => {});
      await page.waitForLoadState("networkidle", { timeout: 25_000 }).catch(() => {});
      await page.waitForTimeout(3500);
    },
  },
  { slug: "inspiration", path: "/inspiration", settleMs: 2000, frames: 4 },
  { slug: "inspiration-ask", path: "/inspiration?tab=ask", settleMs: 1500 },
  { slug: "dashboard", path: "/dashboard", settleMs: 1800, frames: 3 },
  // Dev-only harness routes: fixture-fed, no auth, and the only way to see
  // the POPULATED inspiration surfaces on a local database with no scrapes.
  { slug: "h-trending-now", path: "/review/harness/trending-now", settleMs: 1200, frames: 2 },
  { slug: "h-popular-creator", path: "/review/harness/popular-creator-card", settleMs: 1200 },
  { slug: "h-ask-proposal", path: "/review/harness/ask-proposal", settleMs: 1200 },
  { slug: "h-ask-citations", path: "/review/harness/ask-citation-cards", settleMs: 1200 },
  { slug: "h-inspiration-picker", path: "/review/harness/inspiration-picker-preview", settleMs: 1200 },
];

async function setTheme(page: Page, theme: "light" | "dark") {
  await page.addInitScript((t) => {
    try {
      window.localStorage.setItem("theme", t);
    } catch {}
    const apply = () => {
      const el = document.documentElement;
      el.classList.toggle("dark", t === "dark");
      el.classList.toggle("light", t === "light");
    };
    apply();
    document.addEventListener("DOMContentLoaded", apply);
  }, theme);
}

const STATE_FILE = path.join(OUT, ".storage-state.json");

/**
 * Log in ONCE and persist the session.
 *
 * The login endpoint is behind the Redis sliding-window limiter, and logging
 * in per browser context (4 contexts x 3 retries) trips it: the run then
 * screenshots /login for every theme but one, while still reporting "ok".
 * One login, reused as storageState, stays well inside the limit.
 */
async function login(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  // Reuse a session from an earlier run before spending a login attempt.
  // The limiter is per-account and lasts minutes, so a re-run that logs in
  // unconditionally locks itself out of its own capture.
  if (existsSync(STATE_FILE)) {
    const probeCtx = await browser.newContext({ storageState: STATE_FILE });
    const probe = await probeCtx.newPage();
    await probe.goto(`${BASE_URL}/campaigns`, { waitUntil: "domcontentloaded" });
    await probe.waitForTimeout(2500);
    const stillIn = !new URL(probe.url()).pathname.startsWith("/login");
    await probeCtx.close();
    if (stillIn) {
      console.log("reusing saved session");
      return true;
    }
    console.log("saved session expired, logging in");
  }
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  for (let attempt = 1; attempt <= 3; attempt++) {
    await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
    await page.waitForSelector('input[type="email"]', { timeout: 20_000 });
    await page.waitForTimeout(700);
    await page.fill('input[type="email"]', EMAIL);
    await page.fill('input[type="password"]', PASSWORD);
    await page.waitForTimeout(200);
    await page.click('button[type="submit"]');
    await page
      .waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30_000 })
      .catch(() => {});
    await page.waitForTimeout(2000);
    if (!new URL(page.url()).pathname.startsWith("/login")) {
      await ctx.storageState({ path: STATE_FILE });
      console.log(`login ok (attempt ${attempt}) -> ${page.url()}`);
      await ctx.close();
      return true;
    }
    const err = await page
      .locator('[role="alert"], .text-\\[var\\(--color-danger\\)\\]')
      .first()
      .textContent()
      .catch(() => null);
    console.log(`login attempt ${attempt} failed: ${err?.trim() ?? "no message"}`);
    await page.waitForTimeout(4000);
  }
  await ctx.close();
  return false;
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: CHROMIUM_PATH });
  const extra = process.argv.slice(2);
  for (const spec of extra) {
    const [slug, p, ms] = spec.split("::");
    if (slug && p) SURFACES.push({ slug, path: p, settleMs: ms ? Number(ms) : 1500 });
  }

  const authed = await login(browser);
  if (!authed) console.log("!! NOT LOGGED IN — authenticated surfaces will be /login");

  for (const theme of ["light", "dark"] as const) {
    for (const [label, width, height] of [
      ["1440", 1440, 900],
      ["390", 390, 844],
    ] as const) {
      const ctx = await browser.newContext({
        viewport: { width, height },
        deviceScaleFactor: 1,
        ...(authed ? { storageState: STATE_FILE } : {}),
      });
      const page = await ctx.newPage();
      await setTheme(page, theme);
      await page.goto(`${BASE_URL}/campaigns`, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(1500);

      const themedClass = await page.evaluate(() => document.documentElement.className);
      const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      console.log(`[${theme}/${label}] dark=${themedClass.includes("dark")} body.bg=${bodyBg} url=${page.url()}`);

      for (const s of SURFACES) {
        try {
          if (s.before) await s.before(page);
          await page.goto(`${BASE_URL}${s.path}`, { waitUntil: "domcontentloaded", timeout: 45_000 });
          await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
          await page.waitForTimeout(s.settleMs ?? 800);
          if (s.action) await s.action(page);
          const frames = s.frames ?? 1;
          for (let i = 0; i < frames; i++) {
            if (i > 0) {
              const more = await page.evaluate(() => {
                const el = document.querySelector("main");
                if (!el) {
                  window.scrollBy(0, window.innerHeight - 80);
                  return true;
                }
                const before = el.scrollTop;
                el.scrollTop = before + el.clientHeight - 80;
                return el.scrollTop > before;
              });
              await page.waitForTimeout(700);
              if (!more) break;
            }
            const suffix = frames > 1 ? `-f${i + 1}` : "";
            const file = path.join(OUT, `${s.slug}${suffix}--${theme}-${label}.png`);
            await page.screenshot({ path: file });
            console.log(`  ok ${path.basename(file)}`);
          }
        } catch (err) {
          console.log(`  FAIL ${s.slug} ${theme}/${label}: ${(err as Error).message.split("\n")[0]}`);
        } finally {
          if (s.after) await s.after(page).catch(() => {});
        }
      }
      await ctx.close();
    }
  }
  await browser.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
