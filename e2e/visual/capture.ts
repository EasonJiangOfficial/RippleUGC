/**
 * Visual-verification harness — capture script.
 *
 * Standalone script (NOT a Playwright *test*, deliberately): the repo's
 * `playwright.config.ts` wires `globalSetup: e2e/global-setup.ts`, which
 * WRITES to the database — forbidden here (`.env.local` in the repo root
 * points at the PRODUCTION database). This script never touches
 * `playwright.config.ts` or the DB; it drives the `playwright` library
 * directly against a plain `next dev` server and a set of stubbed,
 * fixture-fed `/review/harness/*` routes (see `e2e/visual/README.md`).
 *
 * Usage (from the repo root or this worktree root):
 *   npx tsx e2e/visual/capture.ts
 *
 * Requires `next dev` to NOT already be running on the port below (the
 * script starts its own and kills it on exit). Screenshots land in
 * `e2e/visual/screenshots/` (gitignored — regenerate, don't commit images).
 */
import { chromium, type Browser, type BrowserContext } from "playwright";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

const PORT = 4173; // arbitrary, unlikely to collide with a dev server on 3000
const BASE_URL = `http://localhost:${PORT}`;
const CHROMIUM_PATH = "/Applications/Chromium.app/Contents/MacOS/Chromium";
const SCREENSHOT_DIR = path.join(__dirname, "screenshots");

interface Surface {
  slug: string;
  path: string;
  /** Extra settle time (ms) beyond networkidle — SlideoutPanel-based
   *  surfaces animate in (spring transition) and need a beat to finish. */
  settleMs?: number;
}

const SURFACES: Surface[] = [
  {
    slug: "creator-identity-cards",
    path: "/review/harness/creator-identity-cards",
  },
  { slug: "popular-creator-panel", path: "/review/harness/popular-creator-panel" },
  { slug: "pay-flat-rate", path: "/review/harness/pay-flat-rate" },
  {
    slug: "inspiration-picker-tabs",
    path: "/review/harness/inspiration-picker-tabs",
    settleMs: 500,
  },
  {
    slug: "inspiration-picker-tabs-no-campaign",
    path: "/review/harness/inspiration-picker-tabs-no-campaign",
    settleMs: 500,
  },
  {
    // The player probes on mount and settles into its shell a tick later;
    // `networkidle` cannot see that because the probe fetch is stubbed
    // client-side and never hits the network.
    slug: "inline-video-player",
    path: "/review/harness/inline-video-player",
    settleMs: 500,
  },
  // "Trending Now" after the popular-creators-only ruling. `settleMs` covers
  // the section's own fetch → setState → first paint.
  { slug: "trending-now", path: "/review/harness/trending-now", settleMs: 500 },
  {
    slug: "trending-now-thin",
    path: "/review/harness/trending-now-thin",
    settleMs: 500,
  },
  {
    slug: "trending-now-empty",
    path: "/review/harness/trending-now-empty",
    settleMs: 500,
  },
  // Admin creator-curation (owner ruling 2026-07-26). These render the REAL
  // AdminInspirationTab with a stubbed `fetch`, and the harness clicks into a
  // sub-view from an effect after mount — so `networkidle` is not enough on
  // its own and every one of them needs a settle.
  {
    slug: "admin-curation-popular",
    path: "/review/harness/admin-curation-popular",
    settleMs: 800,
  },
  {
    slug: "admin-curation-all-creators",
    path: "/review/harness/admin-curation-all-creators",
    settleMs: 800,
  },
  {
    slug: "admin-curation-review",
    path: "/review/harness/admin-curation-review",
    settleMs: 800,
  },
  {
    slug: "admin-curation-review-empty",
    path: "/review/harness/admin-curation-review-empty",
    settleMs: 800,
  },
  {
    // AlertGroupCard fetches its member rows only when a group is expanded,
    // through a client-side stub that never hits the network — so
    // `networkidle` resolves before the expanded body has rendered.
    slug: "alert-groups",
    path: "/review/harness/alert-groups",
    settleMs: 500,
  },
];

/**
 * Optional slug filter: `npx tsx e2e/visual/capture.ts alert-groups` captures
 * just that surface. No arguments captures everything (the original behaviour).
 */
const SLUG_FILTER = process.argv.slice(2).filter((a) => !a.startsWith("-"));
const SELECTED_SURFACES =
  SLUG_FILTER.length > 0
    ? SURFACES.filter((s) => SLUG_FILTER.includes(s.slug))
    : SURFACES;

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 900 },
] as const;

const THEMES = ["light", "dark"] as const;

async function waitForServer(url: string, timeoutMs: number): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      // Any HTTP response (even a 404) means the Next.js server is up.
      if (res.status > 0) return;
    } catch {
      // Not up yet — keep polling.
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Dev server did not respond at ${url} within ${timeoutMs}ms`);
}

function startDevServer(): ChildProcess {
  const child = spawn(
    "npx",
    ["next", "dev", "--port", String(PORT)],
    {
      cwd: path.join(__dirname, "..", ".."),
      env: { ...process.env, NODE_ENV: "development" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stdout?.on("data", (d) => process.stdout.write(`[next dev] ${d}`));
  child.stderr?.on("data", (d) => process.stderr.write(`[next dev] ${d}`));
  return child;
}

async function main() {
  mkdirSync(SCREENSHOT_DIR, { recursive: true });

  console.log(`Starting next dev on port ${PORT}...`);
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
    await waitForServer(BASE_URL, 60_000);
    console.log("Dev server is up. Launching Chromium...");

    browser = await chromium.launch({ executablePath: CHROMIUM_PATH });

    const contexts: Record<(typeof THEMES)[number], BrowserContext> = {
      light: await browser.newContext(),
      dark: await browser.newContext(),
    };
    // Seed localStorage BEFORE any page script runs, in each context, so
    // ThemeProvider's mount-time read picks it up on first paint.
    await contexts.dark.addInitScript(() => {
      window.localStorage.setItem("theme", "dark");
    });
    await contexts.light.addInitScript(() => {
      window.localStorage.setItem("theme", "light");
    });

    for (const surface of SELECTED_SURFACES) {
      for (const viewport of VIEWPORTS) {
        for (const theme of THEMES) {
          const page = await contexts[theme].newPage();
          await page.setViewportSize({
            width: viewport.width,
            height: viewport.height,
          });
          await page.goto(`${BASE_URL}${surface.path}`, {
            waitUntil: "networkidle",
          });
          if (surface.settleMs) await page.waitForTimeout(surface.settleMs);
          const filename = `${surface.slug}--${viewport.name}--${theme}.png`;
          const outPath = path.join(SCREENSHOT_DIR, filename);
          await page.screenshot({ path: outPath, fullPage: true });
          console.log(`  ✓ ${filename}`);
          await page.close();
        }
      }
    }

    console.log(`\nDone. Screenshots in ${SCREENSHOT_DIR}`);
  } finally {
    await browser?.close();
    killServer();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
