/**
 * TikTok Engagement Bot — Playwright-based feed scroller.
 *
 * Scrolls the TikTok For You feed for ~5 minutes, performing probabilistic interactions:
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
  SCROLL: 1.0,
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

function gaussianDelay(min: number, max: number): number {
  const u1 = Math.random();
  const u2 = Math.random();
  const normal = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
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
      `[tt-bot] [${ts()}] ${action}${detail ? ` — "${detail}"` : ""} (total: ${actionCounts[action]})`
    );
  }
  await prisma.engagementAction.create({
    data: { sessionId, action, detail },
  });
}

// ─── Popup dismissal ────────────────────────────────────────────────────

async function dismissPopups(page: Page): Promise<void> {
  const dismissSelectors = [
    // "Not now" button on "Get the full app experience" popup
    'button:has-text("Not now")',
    // Close button (X) on various overlays
    '[data-e2e="modal-close-inner-button"]',
    // "Decline" cookie banners
    'button:has-text("Decline")',
    // Generic close/dismiss buttons
    'button:has-text("Close")',
    'button:has-text("Maybe later")',
  ];

  for (const selector of dismissSelectors) {
    try {
      const btn = page.locator(selector).first();
      if (await btn.isVisible({ timeout: 1_000 })) {
        await btn.click();
        console.log(`[tt-bot] [${ts()}] Dismissed popup: ${selector}`);
        await sleep(500);
      }
    } catch {
      // Not visible — skip
    }
  }
}

// ─── Main bot ────────────────────────────────────────────────────────────────

export interface TikTokBotOptions {
  sessionId: string;
  username: string;
  cookies?: Array<{
    name: string;
    value: string;
    domain: string;
    path: string;
  }>;
  customComments?: readonly string[];
}

export async function runTikTokEngagement(
  options: TikTokBotOptions
): Promise<{ actionsPerformed: number }> {
  const { sessionId, customComments } = options;

  let browser: Browser | null = null;
  let actionsPerformed = 0;

  try {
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
      ...(recordVideo ? { recordVideo: { dir: "recordings/tiktok", size: { width: 390, height: 844 } } } : {}),
    });

    if (options.cookies && options.cookies.length > 0) {
      await context.addCookies(options.cookies);
    }

    const page = await context.newPage();
    console.log(`[tt-bot] [${ts()}] Navigating to TikTok For You feed...`);
    await page.goto("https://www.tiktok.com/foryou", {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });
    console.log(`[tt-bot] [${ts()}] Page loaded — URL: ${page.url()}`);
    console.log(`[tt-bot] [${ts()}] Title: ${await page.title()}`);

    // Dismiss "Get the full app experience" popup and any other overlays
    await dismissPopups(page);
    await sleep(3_000 + Math.random() * 2_000);
    // Dismiss again in case popups appeared during wait
    await dismissPopups(page);
    console.log(`[tt-bot] [${ts()}] Feed ready — starting scroll loop`);

    const startTime = Date.now();

    while (Date.now() - startTime < SESSION_DURATION_MS) {
      // Check cancellation
      const session = await prisma.engagementSession.findUnique({
        where: { id: sessionId },
        select: { status: true },
      });
      if (session?.status === "CANCELLED") {
        console.log(`[tt-bot] Session ${sessionId} cancelled — stopping`);
        break;
      }

      // Dismiss any popups that appeared
      await dismissPopups(page);

      // TikTok uses swipe-down to next video — simulate with keyboard
      await page.keyboard.press("ArrowDown");
      await recordAction(sessionId, "SCROLL");
      actionsPerformed++;

      const loopNum = actionCounts["SCROLL"] ?? 0;
      const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(0);
      console.log(
        `[tt-bot] [${ts()}] scroll #${loopNum} (${elapsedSec}s elapsed)`
      );

      // Watch the video — pause ~30s to simulate viewing the full post
      const viewDuration = 28_000 + Math.floor(Math.random() * 5_000); // 28-33s
      console.log(`[tt-bot] [${ts()}] watching video for ${(viewDuration / 1000).toFixed(0)}s`);
      await sleep(viewDuration);

      // Probabilistic interactions after watching
      await performInteractions(page, sessionId, customComments);

      // Short pause before scrolling to next post
      const delay = gaussianDelay(MIN_DELAY_MS, MAX_DELAY_MS);
      console.log(`[tt-bot] [${ts()}] waiting ${delay}ms before next scroll`);
      await sleep(delay);
    }

    await prisma.engagementSession.update({
      where: { id: sessionId },
      data: { status: "COMPLETED", endedAt: new Date() },
    });

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
    console.log(`\n[tt-bot] ═══ SESSION SUMMARY ═══`);
    console.log(`[tt-bot] Session:  ${sessionId}`);
    console.log(`[tt-bot] Duration: ${elapsed}s`);
    console.log(`[tt-bot] Actions:  ${actionsPerformed} total`);
    for (const [action, count] of Object.entries(actionCounts)) {
      console.log(`[tt-bot]   ${action}: ${count}`);
    }
    console.log(`[tt-bot] ═══════════════════════\n`);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error(`[tt-bot] Session ${sessionId} failed:`, message);

    await prisma.engagementSession.update({
      where: { id: sessionId },
      data: { status: "FAILED", endedAt: new Date(), error: message },
    });
  } finally {
    if (browser) {
      const pages = browser.contexts().flatMap((c) => c.pages());
      for (const p of pages) {
        const video = p.video();
        if (video) {
          const path = await video.path().catch(() => null);
          if (path) console.log(`[tt-bot] Recording saved: ${path}`);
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
    // Like — double-tap the video area or click the heart icon
    if (shouldPerform(ACTION_RATES.LIKE)) {
      const likeButton = page.locator(
        '[data-e2e="like-icon"], [data-e2e="browse-like-icon"]'
      );
      if ((await likeButton.count()) > 0) {
        await likeButton.first().click({ timeout: 2_000 }).catch(() => {});
        await recordAction(sessionId, "LIKE");
        await sleep(500 + Math.random() * 1_000);
      } else {
        console.log(`[tt-bot] [${ts()}] LIKE skipped — no like button found`);
      }
    }

    // Comment
    if (shouldPerform(ACTION_RATES.COMMENT)) {
      const comment = pickRandomComment(customComments);
      const commentButton = page.locator(
        '[data-e2e="comment-icon"], [data-e2e="browse-comment-icon"]'
      );
      if ((await commentButton.count()) > 0) {
        await commentButton.first().click({ timeout: 2_000 }).catch(() => {});
        await sleep(1_000);

        const commentInput = page.locator(
          '[data-e2e="comment-input"] div[contenteditable="true"], textarea[data-e2e="comment-input"]'
        );
        if ((await commentInput.count()) > 0) {
          await commentInput.first().click({ timeout: 2_000 }).catch(() => {});
          await commentInput.first().fill(comment).catch(() => {});
          const postButton = page.locator(
            '[data-e2e="comment-post"], button:has-text("Post")'
          );
          if ((await postButton.count()) > 0) {
            await postButton.first().click({ timeout: 2_000 }).catch(() => {});
          }
          await recordAction(sessionId, "COMMENT", comment);
          await sleep(1_000 + Math.random() * 2_000);
        } else {
          console.log(`[tt-bot] [${ts()}] COMMENT skipped — no input found`);
        }
      } else {
        console.log(`[tt-bot] [${ts()}] COMMENT skipped — no comment button found`);
      }
    }

    // Follow
    if (shouldPerform(ACTION_RATES.FOLLOW)) {
      const followButton = page.locator(
        '[data-e2e="browse-follow"], button:has-text("Follow")'
      );
      if ((await followButton.count()) > 0) {
        await followButton.first().click({ timeout: 2_000 }).catch(() => {});
        await recordAction(sessionId, "FOLLOW");
        await sleep(1_000 + Math.random() * 1_500);
      } else {
        console.log(`[tt-bot] [${ts()}] FOLLOW skipped — no follow button found`);
      }
    }

    // Copy link / Reshare — log intent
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
