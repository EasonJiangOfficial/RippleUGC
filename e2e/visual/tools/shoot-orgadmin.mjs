/**
 * Org / admin / staff capture. Drives the ALREADY-RUNNING `next dev` on 3477
 * (Next 16 refuses a second dev server in the same directory, and this
 * worktree is shared by several agents, so this script must never start or
 * kill one).
 *
 * Signs in ONCE per account and reuses the saved storage state: the login
 * route rate-limits, and re-authenticating for all 32 captures dropped a
 * third of them onto the login page.
 *
 * Theme comes from localStorage BEFORE navigation - tailwind.config is
 * darkMode:"class", so a colorScheme emulation would do nothing at all. Each
 * capture asserts the class actually landed and prints the body background.
 */
import { chromium } from "playwright";
import { mkdirSync, existsSync } from "node:fs";
import path from "node:path";

const BASE = process.env.BASE_URL ?? "http://localhost:3477";
const OUT = process.env.SHOOT_OUT ?? "/tmp/shots-orgadmin";
const STATE_DIR = "/tmp/shot-state";
const CHROMIUM = "/Applications/Chromium.app/Contents/MacOS/Chromium";
const PASSWORD = "TestPassword123!";

const VIEWPORTS = [
  { name: "1440", width: 1440, height: 1100 },
  { name: "390", width: 390, height: 900 },
];
const SURFACES = JSON.parse(process.env.SHOOT_SURFACES ?? "[]");
const THEMES = (process.env.SHOOT_THEMES ?? "light,dark").split(",");

mkdirSync(OUT, { recursive: true });
mkdirSync(STATE_DIR, { recursive: true });
const browser = await chromium.launch({ executablePath: CHROMIUM });

const stateFor = (email) =>
  path.join(STATE_DIR, email.replace(/\W/g, "_") + ".json");

// ── one sign-in per account ──────────────────────────────────────────────
const accounts = new Map();
for (const s of SURFACES) {
  if (!accounts.has(s.email)) accounts.set(s.email, s.loginPath ?? "/login");
}
for (const [email, loginPath] of accounts) {
  const file = stateFor(email);
  if (existsSync(file) && !process.env.SHOOT_RELOGIN) {
    console.log(`reuse  ${email}`);
    continue;
  }
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  let ok = false;
  for (let i = 0; i < 5 && !ok; i++) {
    await page.goto(`${BASE}${loginPath}`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(900);
    if (!page.url().includes("/login")) { ok = true; break; }
    await page.fill('input[type="email"]', email);
    await page.fill('input[type="password"]', PASSWORD);
    await Promise.all([
      page.waitForURL((u) => !u.pathname.includes("/login"), { timeout: 20000 }).catch(() => {}),
      page.click('button[type="submit"]'),
    ]);
    await page.waitForTimeout(1200);
    ok = !page.url().includes("/login");
    if (!ok) await page.waitForTimeout(6000 * (i + 1));
  }
  console.log(`${ok ? "login " : "FAILED"} ${email}`);
  await ctx.storageState({ path: file });
  await ctx.close();
}

// ── captures ─────────────────────────────────────────────────────────────
for (const theme of THEMES) {
  for (const vp of VIEWPORTS) {
    for (const s of SURFACES) {
      const ctx = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        deviceScaleFactor: 1,
        storageState: stateFor(s.email),
      });
      await ctx.addInitScript((t) => {
        try { window.localStorage.setItem("theme", t); } catch {}
      }, theme);
      const page = await ctx.newPage();
      await page.goto(`${BASE}${s.path}`, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(s.settleMs ?? 2500);

      const state = await page
        .evaluate(() => ({
          dark: document.documentElement.classList.contains("dark"),
          bg: getComputedStyle(document.body).backgroundColor,
          url: location.pathname + location.search,
          scrollW: document.documentElement.scrollWidth,
          clientW: document.documentElement.clientWidth,
        }))
        .catch(() => null);
      const bad = [];
      if (!state) bad.push("EVAL-FAILED");
      else {
        if (state.dark !== (theme === "dark")) bad.push(`THEME=${state.dark ? "dark" : "light"}`);
        if (state.url.includes("/login")) bad.push("NOT-SIGNED-IN");
        if (state.scrollW > state.clientW + 1) bad.push(`H-SCROLL ${state.scrollW}>${state.clientW}`);
      }
      const file = path.join(OUT, `${s.slug}-${theme}-${vp.name}.png`);
      await page.screenshot({ path: file, fullPage: true });
      console.log(`${bad.length ? "!! " + bad.join(" ") + "  " : ""}${file}  url=${state?.url} bg=${state?.bg}`);
      await ctx.close();
    }
  }
}
await browser.close();
