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
  LIKE: 0.60,
  COPY_LINK: 0.15,
  FOLLOW: 0.10,
  RESHARE: 0.05,
  COMMENT: 0.05,
  SAVE: 0.08,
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
        : ["Not now", "Not Now", "Decline", "Close", "Maybe later", "Got it", "Return to TikTok"];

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

      // Scroll to next video
      try {
        if (platform === "INSTAGRAM") {
          const reelNum = (actionCounts["SCROLL"] ?? 0) + 1;
          // Instagram Reels uses a custom scroll container (not window scroll)
          await page.evaluate(() => {
            // Find the Reels scroll container — large scrollHeight, overflow scroll
            const all = document.querySelectorAll("div");
            let scrollEl: HTMLElement | null = null;
            for (const el of all) {
              const htmlEl = el as HTMLElement;
              if (htmlEl.scrollHeight > htmlEl.clientHeight * 2 && htmlEl.clientHeight > 500) {
                const style = window.getComputedStyle(htmlEl);
                if (style.overflowY === "scroll" || style.overflow.includes("scroll")) {
                  scrollEl = htmlEl;
                  break;
                }
              }
            }
            if (scrollEl) {
              // Scroll by exactly one viewport height from current position
              scrollEl.scrollBy({ top: scrollEl.clientHeight, behavior: "smooth" });
            } else {
              window.scrollBy({ top: window.innerHeight, behavior: "smooth" });
            }
          });
          await sleep(1000);
        } else {
          // TikTok desktop: ArrowDown advances to next video
          await page.keyboard.press("ArrowDown");
          await sleep(1000);
          // Dismiss any notification toasts that appeared
          await page.evaluate(() => {
            // TikTok notification toasts block the screen — click them away
            document.querySelectorAll('[class*="NotificationList"], [class*="toast"], [class*="notification"]').forEach(el => {
              (el as HTMLElement).style.display = 'none';
            });
          }).catch(() => {});
        }
      } catch (scrollErr) {
        console.warn(`[${tag}] scroll failed:`, scrollErr instanceof Error ? scrollErr.message : scrollErr);
      }
      await recordAction("SCROLL");
      actionsPerformed++;

      // Watch video — 15-45 seconds (realistic, avoids bot detection)
      const viewDuration = 15_000 + Math.floor(Math.random() * 30_000);
      await sleep(viewDuration);

      // Random mouse movement to look human
      try {
        const mx = 100 + Math.floor(Math.random() * 300);
        const my = 200 + Math.floor(Math.random() * 400);
        await page.mouse.move(mx, my, { steps: 5 + Math.floor(Math.random() * 10) });
      } catch { /* ignore */ }
      await sleep(500 + Math.random() * 1500);

      // Only do ONE interaction per video (more human-like, avoids bot detection)
      try {
        if (platform === "INSTAGRAM") {
          await performInstagramInteractions(page, sessionId, recordAction, customComments);
        } else {
          await performTikTokInteractions(page, sessionId, recordAction, customComments);
        }
      } catch (interactionErr) {
        console.warn(`[${tag}] interaction error (non-fatal):`, interactionErr instanceof Error ? interactionErr.message : interactionErr);
      }

      // Human-like delay before next scroll (3-8 seconds)
      const delay = 3_000 + Math.floor(Math.random() * 5_000);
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
    // Skip ads — check for "Sponsored" label on the current Reel
    const isAd = await page.evaluate(() => {
      const body = document.body.textContent ?? "";
      // Instagram marks ads with "Sponsored" text near the username
      const sponsored = document.querySelectorAll("span");
      for (const span of sponsored) {
        if (span.textContent?.trim() === "Sponsored" && span.offsetParent !== null) {
          return true;
        }
      }
      return false;
    }).catch(() => false);

    if (isAd) return; // Skip all interactions on ads

    // Like — force:true bypasses Instagram's video overlay intercepting clicks
    if (shouldPerform(ACTION_RATES.LIKE)) {
      await sleep(1_000 + Math.random() * 1_500);
      const likeBtn = page.locator('[aria-label="Like"]').first();
      if (await likeBtn.isVisible({ timeout: 1_000 }).catch(() => false)) {
        await likeBtn.click({ force: true, timeout: 2_000 }).catch(() => {});
        await recordAction("LIKE");
        await sleep(500 + Math.random() * 500);
      }
    }

    // Comment
    if (shouldPerform(ACTION_RATES.COMMENT)) {
      await sleep(500 + Math.random() * 500);
      const comment = pickRandomComment(customComments);
      const commentIcon = page.locator('[aria-label="Comment"]').first();
      if (await commentIcon.isVisible({ timeout: 1_000 }).catch(() => false)) {
        await commentIcon.click({ force: true, timeout: 2_000 }).catch(() => {});
        await sleep(1200);
        const commentInput = page.locator(
          'textarea, input[placeholder*="comment" i], [contenteditable="true"]'
        ).first();
        if (await commentInput.isVisible({ timeout: 2_000 }).catch(() => false)) {
          await commentInput.click({ force: true }).catch(() => {});
          await sleep(300);
          await page.keyboard.type(comment, { delay: 40 });
          await sleep(300);
          const postBtn = page.getByText("Post", { exact: true }).first();
          if (await postBtn.isVisible({ timeout: 1_000 }).catch(() => false)) {
            await postBtn.click({ force: true }).catch(() => {});
            await recordAction("COMMENT", comment);
          }
          await sleep(800);
        }
        // Go back
        const backBtn = page.locator('[aria-label="Back"], [aria-label="Close"]').first();
        if (await backBtn.isVisible({ timeout: 500 }).catch(() => false)) {
          await backBtn.click({ force: true }).catch(() => {});
          await sleep(300);
        }
      }
    }

    // Share / Copy link
    if (shouldPerform(ACTION_RATES.COPY_LINK)) {
      await sleep(500 + Math.random() * 500);
      const shareBtn = page.locator('[aria-label="Share"], [aria-label="Send"]').first();
      if (await shareBtn.isVisible({ timeout: 1_000 }).catch(() => false)) {
        await shareBtn.click({ force: true, timeout: 2_000 }).catch(() => {});
        await sleep(1200);
        const copyLink = page.locator('[aria-label="Copy link"]').first();
        if (await copyLink.isVisible({ timeout: 1_500 }).catch(() => false)) {
          await copyLink.click({ force: true }).catch(() => {});
          await recordAction("COPY_LINK");
          await sleep(500);
        } else {
          // Close share menu
          const shareClose = page.locator('[role="dialog"] [aria-label="Close"]').first();
          if (await shareClose.isVisible({ timeout: 500 }).catch(() => false)) {
            await shareClose.click({ force: true }).catch(() => {});
          }
          await sleep(300);
        }
      }
    }

    // Follow — only if text is exactly "Follow"
    if (shouldPerform(ACTION_RATES.FOLLOW)) {
      await sleep(500 + Math.random() * 500);
      const followBtn = page.locator('button:has-text("Follow")').first();
      if (await followBtn.isVisible({ timeout: 1_000 }).catch(() => false)) {
        const btnText = await followBtn.innerText().catch(() => "");
        if (btnText.trim() === "Follow") {
          await followBtn.click({ force: true, timeout: 2_000 }).catch(() => {});
          await recordAction("FOLLOW");
          await sleep(500);
        }
      }
    }

    // Save — tap the bookmark icon
    if (shouldPerform(ACTION_RATES.SAVE)) {
      await sleep(500 + Math.random() * 500);
      const saveBtn = page.locator('[aria-label="Save"]').first();
      if (await saveBtn.isVisible({ timeout: 1_000 }).catch(() => false)) {
        await saveBtn.click({ force: true, timeout: 2_000 }).catch(() => {});
        await recordAction("SAVE");
        await sleep(500);
      }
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
    // Target the ACTIVE video container — TikTok desktop loads multiple videos
    // but only the active one has data-e2e="video-slide-active" or is in the viewport
    const activeVideo = page.locator('[data-e2e="recommend-list-item-container"]:nth-child(1), [data-e2e="feed-video"]').last();

    // Skip ads — check for "Sponsored" or "Ad" text on the current video
    const isAd = await page.evaluate(() => {
      const active = document.querySelector('[data-e2e="feed-video"]');
      if (!active) return false;
      const text = active.textContent ?? "";
      return text.includes("Sponsored") || text.includes("Ad ·") || text.includes("Promoted");
    }).catch(() => false);

    if (isAd) {
      console.log("[tt-warmup] Skipping ad");
      return;
    }

    // Like — use .last() to target the current (bottom-most visible) video's icon
    if (shouldPerform(ACTION_RATES.LIKE)) {
      await sleep(500 + Math.random() * 500);
      const allLikes = page.locator('[data-e2e="like-icon"]');
      const count = await allLikes.count();
      if (count > 0) {
        // Click the last visible like icon (current video)
        await allLikes.nth(count - 1).click({ force: true, timeout: 2_000 }).catch(() => {});
        await recordAction("LIKE");
        await sleep(500);
      }
    }

    // Comment
    if (shouldPerform(ACTION_RATES.COMMENT)) {
      await sleep(500 + Math.random() * 500);
      const comment = pickRandomComment(customComments);
      const allComments = page.locator('[data-e2e="comment-icon"]');
      const count = await allComments.count();
      if (count > 0) {
        await allComments.nth(count - 1).click({ force: true, timeout: 2_000 }).catch(() => {});
        await sleep(1500);
        const commentInput = page.locator('[data-e2e="comment-input"]').first();
        if (await commentInput.isVisible({ timeout: 2_000 }).catch(() => false)) {
          await commentInput.click({ force: true }).catch(() => {});
          await sleep(300);
          await page.keyboard.type(comment, { delay: 50 });
          await sleep(500);
          const postBtn = page.locator('[data-e2e="comment-post"]').first();
          if (await postBtn.isVisible({ timeout: 1_000 }).catch(() => false)) {
            await postBtn.click({ force: true }).catch(() => {});
            await recordAction("COMMENT", comment);
          }
          await sleep(800);
        }
        await page.keyboard.press("Escape");
        await sleep(300);
      }
    }

    // Share / Copy link
    if (shouldPerform(ACTION_RATES.COPY_LINK)) {
      await sleep(500 + Math.random() * 500);
      const allShares = page.locator('[data-e2e="share-icon"]');
      const count = await allShares.count();
      if (count > 0) {
        await allShares.nth(count - 1).click({ force: true, timeout: 2_000 }).catch(() => {});
        await sleep(1200);
        const copyLink = page.getByText("Copy link").first();
        if (await copyLink.isVisible({ timeout: 1_000 }).catch(() => false)) {
          await copyLink.click({ force: true }).catch(() => {});
          await recordAction("COPY_LINK");
          await sleep(500);
        }
        await page.keyboard.press("Escape");
        await sleep(300);
      }
    }

    // Follow
    if (shouldPerform(ACTION_RATES.FOLLOW)) {
      await sleep(500 + Math.random() * 500);
      const allFollows = page.locator('[data-e2e="follow-button"]');
      const count = await allFollows.count();
      if (count > 0) {
        const btn = allFollows.nth(count - 1);
        const btnText = await btn.innerText().catch(() => "");
        if (btnText.trim() === "Follow") {
          await btn.click({ force: true, timeout: 2_000 }).catch(() => {});
          await recordAction("FOLLOW");
          await sleep(500);
        }
      }
    }

    // Save
    if (shouldPerform(ACTION_RATES.SAVE)) {
      await sleep(500 + Math.random() * 500);
      const allSaves = page.locator('[data-e2e="undefined-icon"]');
      const count = await allSaves.count();
      if (count > 0) {
        await allSaves.nth(count - 1).click({ force: true, timeout: 2_000 }).catch(() => {});
        await recordAction("SAVE");
        await sleep(500);
      }
    }
  } catch {
    // Non-fatal
  }
}
