/**
 * Warmup Bot — lightweight Playwright engagement that accepts an existing BrowserContext.
 *
 * Unlike the full engagement bots (instagram-bot.ts, tiktok-bot.ts) which launch
 * their own browser, the warmup bot runs on a shared browser with parallel contexts.
 * Each context gets its own isolated cookie jar for a specific account.
 *
 * Session duration: 5 minutes (configurable via WARMUP_DURATION_MS env var).
 */
import type { BrowserContext, Page } from "playwright";
import { prisma } from "@/lib/prisma";
import { pickRandomComment } from "./comments";
import type { EngagementActionType } from "@prisma/client";

// ─── Config ──────────────────────────────────────────────────────────────────

const WARMUP_DURATION_MS = parseInt(
  process.env.WARMUP_DURATION_MS ?? String(5 * 60 * 1000),
  10
);
const MIN_DELAY_MS = 3_000;
const MAX_DELAY_MS = 10_000;

const ACTION_RATES: Record<EngagementActionType, number> = {
  LIKE: 0.55,
  COPY_LINK: 0.25,
  FOLLOW: 0.10,
  RESHARE: 0.10,
  COMMENT: 0.05,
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

function ts(): string {
  return new Date().toLocaleTimeString("en-US", { hour12: false });
}

// ─── Types ──────────────────────────────────────────────────────────────────

export interface WarmupBotOptions {
  sessionId: string;
  platform: "INSTAGRAM" | "TIKTOK";
  username: string;
  context: BrowserContext;
  customComments?: readonly string[];
}

// ─── Popup dismissal ────────────────────────────────────────────────────────

async function dismissPopups(
  page: Page,
  platform: string,
  tag: string,
  username: string
): Promise<void> {
  for (let round = 0; round < 3; round++) {
    let dismissed = false;

    // Strategy 1: Click by visible text (works for div, button, span, etc.)
    const dismissTexts =
      platform === "INSTAGRAM"
        ? ["Not now", "Not Now", "Decline optional cookies", "Allow all cookies"]
        : ["Not now", "Not Now", "Decline", "Close", "Maybe later"];

    for (const text of dismissTexts) {
      try {
        const el = page.getByText(text, { exact: true }).first();
        if (await el.isVisible({ timeout: 500 })) {
          await el.click();
          console.log(`[${tag}] [${ts()}] @${username} dismissed: "${text}"`);
          await sleep(800);
          dismissed = true;
        }
      } catch { /* not found */ }
    }

    // Strategy 2: Click by role (aria buttons, close icons)
    const roleSelectors =
      platform === "INSTAGRAM"
        ? ['[aria-label="Close"]', '[aria-label="Dismiss"]', 'div[role="dialog"] [aria-label="Close"]']
        : ['[data-e2e="modal-close-inner-button"]', '[aria-label="Close"]'];

    for (const selector of roleSelectors) {
      try {
        const btn = page.locator(selector).first();
        if (await btn.isVisible({ timeout: 500 })) {
          await btn.click();
          console.log(`[${tag}] [${ts()}] @${username} dismissed: ${selector}`);
          await sleep(800);
          dismissed = true;
        }
      } catch { /* not found */ }
    }

    // Strategy 3: JavaScript fallback — find and click any element containing "Not now"
    if (!dismissed) {
      try {
        const clicked = await page.evaluate(() => {
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
          while (walker.nextNode()) {
            const el = walker.currentNode as HTMLElement;
            const text = el.textContent?.trim();
            if (
              (text === "Not now" || text === "Not Now") &&
              el.offsetParent !== null &&
              el.children.length === 0
            ) {
              el.click();
              return true;
            }
          }
          return false;
        });
        if (clicked) {
          console.log(`[${tag}] [${ts()}] @${username} dismissed via JS click: "Not now"`);
          await sleep(800);
          dismissed = true;
        }
      } catch { /* eval failed */ }
    }

    if (!dismissed) break;
    await sleep(500);
  }
}

// ─── Main ───────────────────────────────────────────────────────────────────

export async function runWarmup(
  options: WarmupBotOptions
): Promise<{ actionsPerformed: number }> {
  const { sessionId, platform, username, context, customComments } = options;
  const tag = platform === "INSTAGRAM" ? "ig-warmup" : "tt-warmup";
  const actionCounts: Record<string, number> = {};
  let actionsPerformed = 0;

  async function recordAction(
    action: EngagementActionType,
    detail?: string
  ): Promise<void> {
    actionCounts[action] = (actionCounts[action] ?? 0) + 1;
    const total = actionCounts[action];
    const elapsed = ((Date.now() - startTimeRef) / 1000).toFixed(0);
    if (action === "SCROLL") {
      console.log(`[${tag}] [${ts()}] @${username} scroll #${total} (${elapsed}s elapsed)`);
    } else {
      console.log(
        `[${tag}] [${ts()}] @${username} ${action}${detail ? ` — "${detail}"` : ""} (total: ${total}, ${elapsed}s elapsed)`
      );
    }
    await prisma.engagementAction.create({
      data: { sessionId, action, detail },
    });
  }

  const startTimeRef = Date.now();
  let screenshotInterval: ReturnType<typeof setInterval> | undefined;

  try {
    await prisma.engagementSession.update({
      where: { id: sessionId },
      data: { status: "RUNNING", startedAt: new Date() },
    });

    const page = await context.newPage();
    const feedUrl =
      platform === "INSTAGRAM"
        ? "https://www.instagram.com/reels/"
        : "https://www.tiktok.com/foryou";

    console.log(`[${tag}] [${ts()}] @${username} navigating to ${feedUrl}`);
    await page.goto(feedUrl, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });

    // Dismiss popups (Instagram: "Save login info?", "Turn on notifications?", etc.)
    // (TikTok: "Get the full app experience", cookie banners, etc.)
    await dismissPopups(page, platform, tag, username);
    await sleep(3_000 + Math.random() * 2_000);
    await dismissPopups(page, platform, tag, username);
    console.log(`[${tag}] [${ts()}] @${username} feed ready — starting warmup`);

    // Start live screenshot streaming via Redis pub/sub
    try {
      const { getPublisher } = await import("@/lib/redis-pubsub");
      const pub = getPublisher();
      screenshotInterval = setInterval(async () => {
        try {
          const screenshot = await page.screenshot({ type: "jpeg", quality: 50 });
          await pub.publish(
            `warmup-live:${sessionId}`,
            screenshot.toString("base64")
          );
        } catch {
          /* page may be navigating or closed */
        }
      }, 3000);
    } catch {
      console.warn(`[${tag}] @${username} could not start live screenshot streaming`);
    }

    const startTime = Date.now();

    while (Date.now() - startTime < WARMUP_DURATION_MS) {
      // Check cancellation
      const session = await prisma.engagementSession.findUnique({
        where: { id: sessionId },
        select: { status: true },
      });
      if (session?.status === "CANCELLED") {
        console.log(`[${tag}] @${username} session cancelled — stopping`);
        break;
      }

      // Scroll to next video — both Reels and TikTok FYP use swipe/arrow down
      await page.keyboard.press("ArrowDown");
      await recordAction("SCROLL");
      actionsPerformed++;

      // Dismiss any popups that appeared during scrolling
      await dismissPopups(page, platform, tag, username);

      // Watch video
      const viewDuration = 28_000 + Math.floor(Math.random() * 5_000);
      await sleep(viewDuration);

      // Interactions
      if (platform === "INSTAGRAM") {
        await performInstagramInteractions(page, sessionId, recordAction, customComments);
      } else {
        await performTikTokInteractions(page, sessionId, recordAction, customComments);
      }

      // Delay before next scroll
      const delay = gaussianDelay(MIN_DELAY_MS, MAX_DELAY_MS);
      await sleep(delay);
    }

    await prisma.engagementSession.update({
      where: { id: sessionId },
      data: { status: "COMPLETED", endedAt: new Date() },
    });

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
    console.log(`[${tag}] @${username} warmup complete — ${elapsed}s, ${actionsPerformed} actions`);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error(`[${tag}] @${username} warmup failed:`, message);

    await prisma.engagementSession.update({
      where: { id: sessionId },
      data: { status: "FAILED", endedAt: new Date(), error: message },
    });
  } finally {
    if (screenshotInterval) clearInterval(screenshotInterval);
  }

  return { actionsPerformed };
}

// ─── Instagram interactions ──────────────────────────────────────────────────

async function performInstagramInteractions(
  page: Page,
  sessionId: string,
  recordAction: (action: EngagementActionType, detail?: string) => Promise<void>,
  customComments?: readonly string[]
): Promise<void> {
  try {
    if (shouldPerform(ACTION_RATES.LIKE)) {
      const likeButtons = page.locator(
        'svg[aria-label="Like"], svg[aria-label="like"]'
      );
      const count = await likeButtons.count();
      if (count > 0) {
        const idx = Math.floor(Math.random() * Math.min(count, 3));
        await likeButtons.nth(idx).click({ timeout: 2_000 }).catch(() => {});
        await recordAction("LIKE");
        await sleep(500 + Math.random() * 1_000);
      }
    }

    if (shouldPerform(ACTION_RATES.COMMENT)) {
      const comment = pickRandomComment(customComments);
      const commentInput = page.locator(
        'textarea[aria-label="Add a comment…"], textarea[placeholder="Add a comment…"]'
      );
      if ((await commentInput.count()) > 0) {
        await commentInput.first().click({ timeout: 2_000 }).catch(() => {});
        await commentInput.first().fill(comment).catch(() => {});
        await page.keyboard.press("Enter");
        await recordAction("COMMENT", comment);
        await sleep(1_000 + Math.random() * 2_000);
      }
    }

    if (shouldPerform(ACTION_RATES.FOLLOW)) {
      const followButtons = page.locator('button:has-text("Follow")');
      const count = await followButtons.count();
      if (count > 0) {
        const idx = Math.floor(Math.random() * Math.min(count, 2));
        await followButtons.nth(idx).click({ timeout: 2_000 }).catch(() => {});
        await recordAction("FOLLOW");
        await sleep(1_000 + Math.random() * 1_500);
      }
    }

    if (shouldPerform(ACTION_RATES.COPY_LINK)) {
      await recordAction("COPY_LINK");
    }
    if (shouldPerform(ACTION_RATES.RESHARE)) {
      await recordAction("RESHARE");
    }
  } catch {
    // Non-fatal
  }
}

// ─── TikTok interactions ─────────────────────────────────────────────────────

async function performTikTokInteractions(
  page: Page,
  sessionId: string,
  recordAction: (action: EngagementActionType, detail?: string) => Promise<void>,
  customComments?: readonly string[]
): Promise<void> {
  try {
    if (shouldPerform(ACTION_RATES.LIKE)) {
      const likeButton = page.locator(
        '[data-e2e="like-icon"], [data-e2e="browse-like-icon"]'
      );
      if ((await likeButton.count()) > 0) {
        await likeButton.first().click({ timeout: 2_000 }).catch(() => {});
        await recordAction("LIKE");
        await sleep(500 + Math.random() * 1_000);
      }
    }

    if (shouldPerform(ACTION_RATES.COMMENT)) {
      const comment = pickRandomComment(customComments);
      const commentInput = page.locator(
        '[data-e2e="comment-input"], [contenteditable="true"]'
      );
      if ((await commentInput.count()) > 0) {
        await commentInput.first().click({ timeout: 2_000 }).catch(() => {});
        await commentInput.first().fill(comment).catch(() => {});
        await page.keyboard.press("Enter");
        await recordAction("COMMENT", comment);
        await sleep(1_000 + Math.random() * 2_000);
      }
    }

    if (shouldPerform(ACTION_RATES.FOLLOW)) {
      const followButton = page.locator(
        '[data-e2e="browse-follow"], button:has-text("Follow")'
      );
      if ((await followButton.count()) > 0) {
        await followButton.first().click({ timeout: 2_000 }).catch(() => {});
        await recordAction("FOLLOW");
        await sleep(1_000 + Math.random() * 1_500);
      }
    }

    if (shouldPerform(ACTION_RATES.COPY_LINK)) {
      await recordAction("COPY_LINK");
    }
    if (shouldPerform(ACTION_RATES.RESHARE)) {
      await recordAction("RESHARE");
    }
  } catch {
    // Non-fatal
  }
}
