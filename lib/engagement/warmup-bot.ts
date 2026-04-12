/**
 * Warmup Bot — lightweight Playwright engagement that accepts an existing
 * BrowserContext (shared-browser architecture).
 *
 * Session duration: 5 minutes default (WARMUP_DURATION_MS env override).
 *
 * Anti-detection layers baked in:
 *   - Humanized mouse/scroll/click (curved Bezier paths, off-center clicks,
 *     variable scroll distance with occasional over-scroll) — see humanize.ts
 *   - Per-same-type-action jitter (avoids "like, like, like" bursts that
 *     look machine-paced) — see ActionJitter
 *   - Per-account comment voice (different accounts emphasize different
 *     comment styles so the fleet doesn't share a comment fingerprint) —
 *     see comments.ts pickCommentForAccount
 *   - Gaussian watch duration centered on actual video length
 *   - Ad detection + skip (Sponsored label on IG; Sponsored/Ad/Promoted on TT)
 */
import type { BrowserContext, Page } from "playwright";
import { prisma } from "@/lib/prisma";
import { pickCommentForAccount } from "./comments";
import {
  ActionJitter,
  humanClick,
  humanScrollKey,
  humanScrollWheel,
  humanType,
} from "./humanize";
import type { EngagementActionType } from "@prisma/client";

// ─── Config ──────────────────────────────────────────────────────────────────

const WARMUP_DURATION_MS = parseInt(
  process.env.WARMUP_DURATION_MS ?? String(5 * 60 * 1000),
  10
);

const ACTION_RATES: Record<EngagementActionType, number> = {
  LIKE: 0.55,
  COPY_LINK: 0.15,
  FOLLOW: 0.10,
  RESHARE: 0.05,
  COMMENT: 0.05,
  SAVE: 0.08,
  SCROLL: 1.0,
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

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
  /** Optional custom per-campaign comments merged into the pool. */
  customComments?: readonly string[];
  /**
   * Account-level fingerprint seed — used to derive the account's comment
   * voice bias. Same seed → same voice → distinct per-account comment
   * pattern across the fleet.
   */
  fingerprintSeed?: string | null;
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
  const { sessionId, platform, username, context, customComments, fingerprintSeed } = options;
  const tag = platform === "INSTAGRAM" ? "ig-warmup" : "tt-warmup";
  const actionCounts: Record<string, number> = {};
  let actionsPerformed = 0;
  const jitter = new ActionJitter();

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

    // Dismiss popups (IG: "Save login info?", "Turn on notifications?", etc.)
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

      // Humanized scroll to next video
      try {
        if (platform === "INSTAGRAM") {
          // Base 900px ± 20%, with ~12% over-scroll-and-correct motion
          await humanScrollWheel(page, 900);
          await sleep(1100 + Math.random() * 400);
        } else {
          // TikTok desktop: ArrowDown (with occasional double-tap + correction)
          await humanScrollKey(page);
          await sleep(900 + Math.random() * 400);
          // Dismiss any notification toasts that appeared
          await page.evaluate(() => {
            document.querySelectorAll('[class*="NotificationList"], [class*="toast"], [class*="notification"]').forEach(el => {
              (el as HTMLElement).style.display = 'none';
            });
          }).catch(() => {});
        }
      } catch (scrollErr) {
        console.warn(`[${tag}] scroll failed:`, scrollErr instanceof Error ? scrollErr.message : scrollErr);
      }
      try { await recordAction("SCROLL"); } catch { /* DB write failed, non-fatal */ }
      actionsPerformed++;

      // Detect video duration, then interact WHILE watching (more natural)
      let viewDuration = 10_000 + Math.floor(Math.random() * 10_000);
      try {
        const videoDuration = await page.evaluate(() => {
          const videos = document.querySelectorAll("video");
          for (const v of videos) {
            if (!v.paused && v.duration && v.duration > 0 && v.duration < 300) {
              return Math.ceil(v.duration * 1000);
            }
          }
          for (const v of videos) {
            if (v.duration && v.duration > 0 && v.duration < 300) {
              return Math.ceil(v.duration * 1000);
            }
          }
          return 0;
        });
        if (videoDuration > 0) {
          viewDuration = videoDuration + 1_000 + Math.floor(Math.random() * 2_000);
        }
      } catch { /* use default */ }
      console.log(`[${tag}] [${ts()}] @${username} watching for ${(viewDuration / 1000).toFixed(0)}s`);

      // Interact partway through the video (like a real user)
      const interactAfter = 2_000 + Math.floor(Math.random() * Math.min(viewDuration - 3000, 5000));
      await sleep(interactAfter);

      try {
        if (platform === "INSTAGRAM") {
          await performInstagramInteractions(page, recordAction, jitter, fingerprintSeed, customComments);
        } else {
          await performTikTokInteractions(page, recordAction, jitter, fingerprintSeed, customComments);
        }
      } catch (interactionErr) {
        console.warn(`[${tag}] interaction error (non-fatal):`, interactionErr instanceof Error ? interactionErr.message : interactionErr);
      }

      // Wait for the rest of the video to finish
      const remaining = Math.max(0, viewDuration - interactAfter - 2000);
      if (remaining > 0) await sleep(remaining);

      // Brief pause before next scroll (1-3 seconds)
      await sleep(1_000 + Math.floor(Math.random() * 2_000));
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
  recordAction: (action: EngagementActionType, detail?: string) => Promise<void>,
  jitter: ActionJitter,
  fingerprintSeed: string | null | undefined,
  customComments?: readonly string[]
): Promise<void> {
  try {
    // Skip ads — check for "Sponsored" label on the current Reel
    const isAd = await page.evaluate(() => {
      const sponsored = document.querySelectorAll("span");
      for (const span of sponsored) {
        if (span.textContent?.trim() === "Sponsored" && span.offsetParent !== null) {
          return true;
        }
      }
      return false;
    }).catch(() => false);

    if (isAd) return; // Skip all interactions on ads

    // Like
    if (shouldPerform(ACTION_RATES.LIKE)) {
      await jitter.waitFor("LIKE"); // enforce min gap since last LIKE
      const clicked = await humanClick(page, '[aria-label="Like"]', { force: true });
      if (clicked) {
        await recordAction("LIKE");
        jitter.record("LIKE");
      }
    }

    // Comment
    if (shouldPerform(ACTION_RATES.COMMENT)) {
      await jitter.waitFor("COMMENT");
      const comment = pickCommentForAccount(fingerprintSeed, customComments);
      const opened = await humanClick(page, '[aria-label="Comment"]', { force: true });
      if (opened) {
        await sleep(1000 + Math.random() * 500);
        const inputSelector =
          'textarea, input[placeholder*="comment" i], [contenteditable="true"]';
        const focused = await humanClick(page, inputSelector);
        if (focused) {
          await sleep(200 + Math.random() * 200);
          await humanType(page, comment, { avgDelayMs: 140 });
          await sleep(300 + Math.random() * 300);
          // Post button
          const posted = await humanClick(page, 'button:has-text("Post"), [role="button"]:has-text("Post")');
          if (posted) {
            await recordAction("COMMENT", comment);
            jitter.record("COMMENT");
          }
          await sleep(800);
        }
        // Go back
        await humanClick(page, '[aria-label="Back"], [aria-label="Close"]', { timeout: 500 });
      }
    }

    // Share / Copy link
    if (shouldPerform(ACTION_RATES.COPY_LINK)) {
      await jitter.waitFor("COPY_LINK");
      const opened = await humanClick(page, '[aria-label="Share"], [aria-label="Send"]', { force: true });
      if (opened) {
        await sleep(1100 + Math.random() * 400);
        const copied = await humanClick(page, '[aria-label="Copy link"]', { force: true });
        if (copied) {
          await recordAction("COPY_LINK");
          jitter.record("COPY_LINK");
        } else {
          // Close share menu
          await humanClick(page, '[role="dialog"] [aria-label="Close"]', { timeout: 500 });
        }
      }
    }

    // Follow — only if text is exactly "Follow"
    if (shouldPerform(ACTION_RATES.FOLLOW)) {
      await jitter.waitFor("FOLLOW");
      try {
        const followBtn = page.locator('button:has-text("Follow")').first();
        if (await followBtn.isVisible({ timeout: 1_000 }).catch(() => false)) {
          const btnText = await followBtn.innerText().catch(() => "");
          if (btnText.trim() === "Follow") {
            const clicked = await humanClick(page, 'button:has-text("Follow")', { force: true });
            if (clicked) {
              await recordAction("FOLLOW");
              jitter.record("FOLLOW");
            }
          }
        }
      } catch { /* locator failed */ }
    }

    // Save — tap the bookmark icon
    if (shouldPerform(ACTION_RATES.SAVE)) {
      await jitter.waitFor("SAVE");
      const clicked = await humanClick(page, '[aria-label="Save"]', { force: true });
      if (clicked) {
        await recordAction("SAVE");
        jitter.record("SAVE");
      }
    }
  } catch {
    // Non-fatal
  }
}

// ─── TikTok interactions ─────────────────────────────────────────────────────

async function performTikTokInteractions(
  page: Page,
  recordAction: (action: EngagementActionType, detail?: string) => Promise<void>,
  jitter: ActionJitter,
  fingerprintSeed: string | null | undefined,
  customComments?: readonly string[]
): Promise<void> {
  try {
    // Skip ads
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

    // Like — use :nth-of-type indexing to target the current (last) video's icon
    if (shouldPerform(ACTION_RATES.LIKE)) {
      await jitter.waitFor("LIKE");
      try {
        const allLikes = page.locator('[data-e2e="like-icon"]');
        const count = await allLikes.count();
        if (count > 0) {
          // Click the last visible like icon (current video). humanClick works
          // on selectors — build an nth selector via JavaScript evaluate.
          const box = await allLikes.nth(count - 1).boundingBox().catch(() => null);
          if (box) {
            // Use direct mouse click on the computed box — humanClick's
            // selector path doesn't support nth() chains directly.
            await page.mouse.move(
              box.x + box.width * (0.3 + Math.random() * 0.4),
              box.y + box.height * (0.3 + Math.random() * 0.4)
            );
            await sleep(80 + Math.random() * 150);
            await page.mouse.click(
              box.x + box.width / 2,
              box.y + box.height / 2
            );
            await recordAction("LIKE");
            jitter.record("LIKE");
            await sleep(500);
          }
        }
      } catch { /* locator failed */ }
    }

    // Comment
    if (shouldPerform(ACTION_RATES.COMMENT)) {
      await jitter.waitFor("COMMENT");
      const comment = pickCommentForAccount(fingerprintSeed, customComments);
      try {
        const allComments = page.locator('[data-e2e="comment-icon"]');
        const count = await allComments.count();
        if (count > 0) {
          await allComments.nth(count - 1).click({ force: true, timeout: 2_000 }).catch(() => {});
          await sleep(1500 + Math.random() * 400);
          const focused = await humanClick(page, '[data-e2e="comment-input"]');
          if (focused) {
            await sleep(200 + Math.random() * 200);
            await humanType(page, comment, { avgDelayMs: 160 });
            await sleep(400 + Math.random() * 300);
            const posted = await humanClick(page, '[data-e2e="comment-post"]');
            if (posted) {
              await recordAction("COMMENT", comment);
              jitter.record("COMMENT");
            }
            await sleep(800);
          }
          await page.keyboard.press("Escape").catch(() => {});
          await sleep(300);
        }
      } catch { /* locator failed */ }
    }

    // Share / Copy link
    if (shouldPerform(ACTION_RATES.COPY_LINK)) {
      await jitter.waitFor("COPY_LINK");
      try {
        const allShares = page.locator('[data-e2e="share-icon"]');
        const count = await allShares.count();
        if (count > 0) {
          await allShares.nth(count - 1).click({ force: true, timeout: 2_000 }).catch(() => {});
          await sleep(1200 + Math.random() * 300);
          const copied = await humanClick(page, 'text=Copy link');
          if (copied) {
            await recordAction("COPY_LINK");
            jitter.record("COPY_LINK");
          }
          await page.keyboard.press("Escape").catch(() => {});
          await sleep(300);
        }
      } catch { /* locator failed */ }
    }

    // Follow
    if (shouldPerform(ACTION_RATES.FOLLOW)) {
      await jitter.waitFor("FOLLOW");
      try {
        const allFollows = page.locator('[data-e2e="follow-button"]');
        const count = await allFollows.count();
        if (count > 0) {
          const btn = allFollows.nth(count - 1);
          const btnText = await btn.innerText().catch(() => "");
          if (btnText.trim() === "Follow") {
            await btn.click({ force: true, timeout: 2_000 }).catch(() => {});
            await recordAction("FOLLOW");
            jitter.record("FOLLOW");
            await sleep(500);
          }
        }
      } catch { /* locator failed */ }
    }

    // Save
    if (shouldPerform(ACTION_RATES.SAVE)) {
      await jitter.waitFor("SAVE");
      try {
        const allSaves = page.locator('[data-e2e="undefined-icon"]');
        const count = await allSaves.count();
        if (count > 0) {
          await allSaves.nth(count - 1).click({ force: true, timeout: 2_000 }).catch(() => {});
          await recordAction("SAVE");
          jitter.record("SAVE");
          await sleep(500);
        }
      } catch { /* locator failed */ }
    }
  } catch {
    // Non-fatal
  }
}
