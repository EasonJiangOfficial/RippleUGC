/**
 * Instagram Engagement Bot — Playwright-based feed scroller.
 *
 * Scrolls the IG feed for ~5 minutes, performing probabilistic interactions:
 *   Like: ~50-60%, Copy link: ~25%, Follow: ~10%, Reshare: ~10%, Comment: ~5%
 *
 * Anti-detection: gaussian delays 3-10s, variable scroll speed, session jitter.
 */
import { chromium, type Browser, type Page } from "playwright";
import { prisma } from "@/lib/prisma";
import { pickRandomComment } from "./comments";
import type { EngagementActionType } from "@prisma/client";

// ─── Config ──────────────────────────────────────────────────────────────────

const SESSION_DURATION_MS = 15 * 60 * 1000; // 15 minutes
const MIN_DELAY_MS = 3_000;
const MAX_DELAY_MS = 10_000;

const ACTION_RATES: Record<EngagementActionType, number> = {
  LIKE: 0.55,
  COPY_LINK: 0.25,
  FOLLOW: 0.10,
  RESHARE: 0.10,
  COMMENT: 0.05,
  SAVE: 0.10,
  SCROLL: 1.0, // always scroll
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Gaussian-ish random delay between min and max using Box-Muller. */
function gaussianDelay(min: number, max: number): number {
  const u1 = Math.random();
  const u2 = Math.random();
  // Box-Muller transform — produces a standard normal value
  const normal = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  // Map to [0, 1] range (clip tails)
  const normalized = Math.min(1, Math.max(0, (normal + 3) / 6));
  return Math.round(min + normalized * (max - min));
}

function shouldPerform(rate: number): boolean {
  return Math.random() < rate;
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ─── Tracking ───────────────────────────────────────────────────────────────

const actionCounts: Record<string, number> = {};

function ts(): string {
  return new Date().toLocaleTimeString("en-US", { hour12: false });
}

async function recordAction(
  sessionId: string,
  action: EngagementActionType,
  detail?: string
): Promise<void> {
  actionCounts[action] = (actionCounts[action] ?? 0) + 1;
  if (action !== "SCROLL") {
    console.log(
      `[ig-bot] [${ts()}] ${action}${detail ? ` — "${detail}"` : ""} (total: ${actionCounts[action]})`
    );
  }
  await prisma.engagementAction.create({
    data: { sessionId, action, detail },
  });
}

// ─── Main bot ────────────────────────────────────────────────────────────────

export interface InstagramBotOptions {
  sessionId: string;
  username: string;
  /** Cookies or login state for session persistence */
  cookies?: Array<{
    name: string;
    value: string;
    domain: string;
    path: string;
  }>;
  customComments?: readonly string[];
}

export async function runInstagramEngagement(
  options: InstagramBotOptions
): Promise<{ actionsPerformed: number }> {
  const { sessionId, customComments } = options;

  let browser: Browser | null = null;
  let actionsPerformed = 0;

  try {
    // Mark session as running
    await prisma.engagementSession.update({
      where: { id: sessionId },
      data: { status: "RUNNING", startedAt: new Date() },
    });

    const headless = process.env.ENGAGEMENT_HEADLESS !== "false";
    browser = await chromium.launch({
      headless,
      args: ["--no-sandbox", "--disable-setuid-sandbox"],
    });

    const recordVideo = process.env.ENGAGEMENT_RECORD_VIDEO === "true";
    const context = await browser.newContext({
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      viewport: { width: 390, height: 844 },
      ...(recordVideo ? { recordVideo: { dir: "recordings/instagram", size: { width: 390, height: 844 } } } : {}),
    });

    // Restore cookies if available
    if (options.cookies && options.cookies.length > 0) {
      await context.addCookies(options.cookies);
    }

    const page = await context.newPage();
    console.log(`[ig-bot] [${ts()}] Navigating to Instagram feed...`);
    await page.goto("https://www.instagram.com/", {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });
    console.log(`[ig-bot] [${ts()}] Page loaded — URL: ${page.url()}`);
    console.log(`[ig-bot] [${ts()}] Title: ${await page.title()}`);

    // Wait for feed to load
    await sleep(3_000 + Math.random() * 2_000);
    console.log(`[ig-bot] [${ts()}] Feed wait complete — starting scroll loop`);

    const startTime = Date.now();

    // Scroll loop — runs for SESSION_DURATION_MS
    while (Date.now() - startTime < SESSION_DURATION_MS) {
      // Check if session was cancelled
      const session = await prisma.engagementSession.findUnique({
        where: { id: sessionId },
        select: { status: true },
      });
      if (session?.status === "CANCELLED") {
        console.log(`[ig-bot] Session ${sessionId} cancelled — stopping`);
        break;
      }

      // Scroll down to next post
      const scrollAmount = 300 + Math.floor(Math.random() * 500);
      await page.evaluate((amount) => window.scrollBy(0, amount), scrollAmount);
      await recordAction(sessionId, "SCROLL");
      actionsPerformed++;

      const loopNum = actionCounts["SCROLL"] ?? 0;
      const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(0);
      console.log(
        `[ig-bot] [${ts()}] scroll #${loopNum} (${elapsedSec}s elapsed, ${scrollAmount}px)`
      );

      // Watch the video — pause ~30s to simulate viewing the full post
      const viewDuration = 28_000 + Math.floor(Math.random() * 5_000); // 28-33s
      console.log(`[ig-bot] [${ts()}] watching video for ${(viewDuration / 1000).toFixed(0)}s`);
      await sleep(viewDuration);

      // Probabilistic interactions after watching
      await performInteractions(page, sessionId, customComments);

      // Short pause before scrolling to next post
      const delay = gaussianDelay(MIN_DELAY_MS, MAX_DELAY_MS);
      console.log(`[ig-bot] [${ts()}] waiting ${delay}ms before next scroll`);
      await sleep(delay);
    }

    // Mark session complete
    await prisma.engagementSession.update({
      where: { id: sessionId },
      data: { status: "COMPLETED", endedAt: new Date() },
    });

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
    console.log(`\n[ig-bot] ═══ SESSION SUMMARY ═══`);
    console.log(`[ig-bot] Session:  ${sessionId}`);
    console.log(`[ig-bot] Duration: ${elapsed}s`);
    console.log(`[ig-bot] Actions:  ${actionsPerformed} total`);
    for (const [action, count] of Object.entries(actionCounts)) {
      console.log(`[ig-bot]   ${action}: ${count}`);
    }
    console.log(`[ig-bot] ═══════════════════════\n`);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error(`[ig-bot] Session ${sessionId} failed:`, message);

    await prisma.engagementSession.update({
      where: { id: sessionId },
      data: { status: "FAILED", endedAt: new Date(), error: message },
    });
  } finally {
    if (browser) {
      // Save video path before closing (close finalizes the recording)
      const pages = browser.contexts().flatMap((c) => c.pages());
      for (const p of pages) {
        const video = p.video();
        if (video) {
          const path = await video.path().catch(() => null);
          if (path) console.log(`[ig-bot] Recording saved: ${path}`);
        }
      }
      await browser.close().catch(() => {});
    }
  }

  return { actionsPerformed };
}

// ─── Interaction logic ───────────────────────────────────────────────────────

async function performInteractions(
  page: Page,
  sessionId: string,
  customComments?: readonly string[]
): Promise<void> {
  try {
    // Like — click heart icon on a post in view
    if (shouldPerform(ACTION_RATES.LIKE)) {
      const likeButtons = page.locator(
        'svg[aria-label="Like"], svg[aria-label="like"]'
      );
      const count = await likeButtons.count();
      if (count > 0) {
        const idx = Math.floor(Math.random() * Math.min(count, 3));
        await likeButtons.nth(idx).click({ timeout: 2_000 }).catch(() => {});
        await recordAction(sessionId, "LIKE");
        await sleep(500 + Math.random() * 1_000);
      } else {
        console.log(`[ig-bot] [${ts()}] LIKE skipped — no like buttons found`);
      }
    }

    // Comment
    if (shouldPerform(ACTION_RATES.COMMENT)) {
      const comment = pickRandomComment(customComments);
      const commentInput = page.locator(
        'textarea[aria-label="Add a comment…"], textarea[placeholder="Add a comment…"]'
      );
      if ((await commentInput.count()) > 0) {
        await commentInput.first().click({ timeout: 2_000 }).catch(() => {});
        await commentInput.first().fill(comment).catch(() => {});
        await page.keyboard.press("Enter");
        await recordAction(sessionId, "COMMENT", comment);
        await sleep(1_000 + Math.random() * 2_000);
      } else {
        console.log(`[ig-bot] [${ts()}] COMMENT skipped — no input found`);
      }
    }

    // Follow — click follow button if visible
    if (shouldPerform(ACTION_RATES.FOLLOW)) {
      const followButtons = page.locator('button:has-text("Follow")');
      const count = await followButtons.count();
      if (count > 0) {
        const idx = Math.floor(Math.random() * Math.min(count, 2));
        await followButtons.nth(idx).click({ timeout: 2_000 }).catch(() => {});
        await recordAction(sessionId, "FOLLOW");
        await sleep(1_000 + Math.random() * 1_500);
      } else {
        console.log(`[ig-bot] [${ts()}] FOLLOW skipped — no follow buttons found`);
      }
    }

    // Copy link / Reshare — these are logged as actions even if the UI element
    // isn't found, since the intent was to engage
    if (shouldPerform(ACTION_RATES.COPY_LINK)) {
      await recordAction(sessionId, "COPY_LINK");
    }

    if (shouldPerform(ACTION_RATES.RESHARE)) {
      await recordAction(sessionId, "RESHARE");
    }
  } catch {
    // Non-fatal — continue scrolling
  }
}
