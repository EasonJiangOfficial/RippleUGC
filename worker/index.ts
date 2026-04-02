/**
 * BullMQ worker — runs as a separate Node process alongside Next.js.
 * Start with: npm run worker
 *
 * Responsibilities:
 *  - Process "publish-post" jobs
 *  - Publish to each target account (Instagram / TikTok)
 *  - Update PostTarget and ScheduledPost statuses in DB
 *  - Run the daily token-refresh cron
 */
import "dotenv/config";
import { Worker, Job } from "bullmq";
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import { publishToInstagram } from "@/lib/posting/instagram";
import { publishToTikTok } from "@/lib/posting/tiktok";
import { decrypt } from "@/lib/encrypt";
import { refreshExpiringTokens } from "@/lib/token-refresh";
import { sendFailureEmail, sendTokenExpiryEmail } from "@/lib/notifications";
import type { PublishJobData, EngagementJobData, MatchJobData } from "@/lib/queue";
import { precondition } from "@/lib/guards";
import { generateHashes } from "@/lib/matching/hash";
import { matchByHash } from "@/lib/matching/match";
import { linkFromScheduledPosts } from "@/lib/matching/link-scheduled";
import { runInstagramEngagement } from "@/lib/engagement/instagram-bot";
import { runTikTokEngagement } from "@/lib/engagement/tiktok-bot";
import cron from "node-cron";

function getRedisConnection() {
  const url = process.env.REDIS_URL ?? "redis://localhost:6379";
  const parsed = new URL(url);
  return {
    host: parsed.hostname,
    port: Number(parsed.port) || 6379,
    password: parsed.password || undefined,
    tls: parsed.protocol === "rediss:" ? {} : undefined,
  };
}

// ─── Publish worker ──────────────────────────────────────────────────────────

const worker = new Worker<PublishJobData>(
  "publish-post",
  async (job: Job<PublishJobData>) => {
    const { scheduledPostId } = job.data;

    // 1. Load the scheduled post with its targets and video
    const post = await prisma.scheduledPost.findUnique({
      where: { id: scheduledPostId },
      include: {
        video: true,
        targets: { include: { connectedAccount: true } },
        user: { select: { email: true } },
      },
    });

    if (!post) throw new Error(`ScheduledPost ${scheduledPostId} not found`);

    precondition(post.status === 'SCHEDULED' || post.status === 'PUBLISHING' || post.status === 'CANCELLED' || post.status === 'PENDING_APPROVAL' || post.status === 'REJECTED',
      `Post ${scheduledPostId} has unexpected status: ${post.status}`);
    precondition(post.targets && post.targets.length > 0,
      `Post ${scheduledPostId} must have at least one target`);

    if (post.status === "CANCELLED") {
      console.log(`[worker] Post ${scheduledPostId} was cancelled — skipping`);
      return;
    }
    if (post.status === "PENDING_APPROVAL") {
      console.log(`[worker] Post ${scheduledPostId} pending approval — skipping`);
      return;
    }
    if (post.status === "REJECTED") {
      console.log(`[worker] Post ${scheduledPostId} was rejected — skipping`);
      return;
    }

    const log = async (level: "INFO" | "WARN" | "ERROR", message: string) => {
      console.log(`[worker] [${level}] ${message}`);
      await prisma.postLog.create({
        data: { scheduledPostId, level, message },
      });
    };

    await log("INFO", `Publishing started — ${post.targets.length} target(s)`);

    await prisma.scheduledPost.update({
      where: { id: scheduledPostId },
      data: { status: "PUBLISHING" },
    });

    // 2. Generate a 1-hour presigned download URL for the video
    await log("INFO", "Generating video download URL...");
    const videoUrl = await createSignedDownloadUrl(post.video.storagePath);
    await log("INFO", "Video URL ready");

    // Build final caption = description + hashtags (if any)
    const finalCaption = post.hashtags
      ? `${post.description}\n\n${post.hashtags}`
      : post.description;

    let anyFailed = false;

    // 3. Publish to each target account
    for (let i = 0; i < post.targets.length; i++) {
      const target = post.targets[i];
      if (target.status === "PUBLISHED") continue; // already done (retry scenario)

      const account = target.connectedAccount;
      const decryptedToken = decrypt(account.accessToken);
      const label = `${account.platform} @${account.username}`;

      await log("INFO", `[${i + 1}/${post.targets.length}] Publishing to ${label}...`);

      try {
        let platformPostId: string;

        if (account.platform === "INSTAGRAM") {
          const result = await publishToInstagram(
            account.platformUserId,
            decryptedToken,
            videoUrl,
            finalCaption
          );
          platformPostId = result.platformPostId;
        } else {
          const result = await publishToTikTok(
            decryptedToken,
            videoUrl,
            finalCaption
          );
          platformPostId = result.platformPostId;
        }

        await prisma.postTarget.update({
          where: { id: target.id },
          data: {
            status: "PUBLISHED",
            platformPostId,
            publishedAt: new Date(),
          },
        });

        await log("INFO", `[${i + 1}/${post.targets.length}] Published to ${label} — post ID: ${platformPostId}`);
      } catch (err: any) {
        anyFailed = true;
        const message = err instanceof Error ? err.message : "Unknown error";
        const apiResponse = err?.response?.data
          ? JSON.stringify(err.response.data)
          : "No response body";
        const httpStatus = err?.response?.status ?? "unknown";

        await prisma.postTarget.update({
          where: { id: target.id },
          data: { status: "FAILED" },
        });

        await log("ERROR", `[${i + 1}/${post.targets.length}] Failed ${label}: ${message} | HTTP ${httpStatus} | API: ${apiResponse}`);
      }
    }

    // 4. Update overall post status
    const finalStatus = anyFailed ? "FAILED" : "PUBLISHED";
    await prisma.scheduledPost.update({
      where: { id: scheduledPostId },
      data: { status: finalStatus },
    });

    await log(
      anyFailed ? "ERROR" : "INFO",
      anyFailed
        ? "Completed with errors — some targets failed"
        : `All ${post.targets.length} target(s) published successfully`
    );

    // Auto-link PlatformPosts from this multi-target publish
    if (finalStatus === "PUBLISHED" && post.targets.length >= 2) {
      await linkFromScheduledPosts(post.userId).catch((e) =>
        console.error("[worker] Failed to auto-link published posts:", e)
      );
    }

    // 5. Send failure email if any target failed
    if (anyFailed && post.user.email) {
      await sendFailureEmail(post.user.email, scheduledPostId).catch((e) =>
        console.error("[worker] Failed to send failure email:", e)
      );
    }
  },
  { connection: getRedisConnection(), concurrency: 5 }
);

worker.on("completed", (job) => {
  console.log(`[worker] Job ${job.id} completed`);
});

worker.on("failed", (job, err) => {
  console.error(
    `[worker] Job ${job?.id} failed (attempt ${job?.attemptsMade}):`,
    err.message
  );
});

// ─── Engagement worker ───────────────────────────────────────────────────────

const engagementWorker = new Worker<EngagementJobData>(
  "engagement-session",
  async (job: Job<EngagementJobData>) => {
    const { sessionId, connectedAccountId, platform, username } = job.data;
    console.log(
      `[engagement-worker] Starting ${platform} session ${sessionId} for @${username}`
    );

    // Fetch browser cookies for this account
    const account = await prisma.connectedAccount.findUnique({
      where: { id: connectedAccountId },
      select: { browserCookies: true, cookieExpiresAt: true },
    });

    let cookies: Array<{ name: string; value: string; domain: string; path: string }> | undefined;

    if (account?.browserCookies) {
      const isExpired = account.cookieExpiresAt && new Date() > account.cookieExpiresAt;
      if (isExpired) {
        console.warn(
          `[engagement-worker] Cookies for @${username} expired on ${account.cookieExpiresAt?.toISOString()} — running without auth`
        );
      } else {
        try {
          cookies = JSON.parse(decrypt(account.browserCookies));
          console.log(
            `[engagement-worker] Loaded ${cookies!.length} browser cookies for @${username}`
          );
        } catch (err) {
          console.error(`[engagement-worker] Failed to decrypt cookies for @${username}:`, err);
        }
      }
    } else {
      console.log(`[engagement-worker] No browser cookies linked for @${username} — skipping engagement session`);
      await prisma.engagementSession.update({
        where: { id: sessionId },
        data: { status: "SKIPPED" },
      });
      return;
    }

    if (!cookies) {
      console.log(`[engagement-worker] Cookies unavailable for @${username} (expired/decrypt failed) — skipping`);
      await prisma.engagementSession.update({
        where: { id: sessionId },
        data: { status: "SKIPPED" },
      });
      return;
    }

    if (platform === "INSTAGRAM") {
      await runInstagramEngagement({ sessionId, username, cookies });
    } else {
      await runTikTokEngagement({ sessionId, username, cookies });
    }
  },
  { connection: getRedisConnection(), concurrency: 2 }
);

engagementWorker.on("completed", (job) => {
  console.log(`[engagement-worker] Job ${job.id} completed`);
});

engagementWorker.on("failed", (job, err) => {
  console.error(
    `[engagement-worker] Job ${job?.id} failed:`,
    err.message
  );
});

// ─── Video matching worker ──────────────────────────────────────────────────

const matchWorker = new Worker<MatchJobData>(
  "match-videos",
  async (job: Job<MatchJobData>) => {
    const { userId, force } = job.data;
    console.log(`[match-worker] Starting match job for user ${userId}`);

    const hashResult = await generateHashes(userId, { force });
    console.log(`[match-worker] Hashed: ${hashResult.hashed}, failed: ${hashResult.failed}`);

    const matchResult = await matchByHash(userId);
    console.log(
      `[match-worker] Groups: ${matchResult.groupsCreated}, links: ${matchResult.linksCreated}, merges: ${matchResult.groupsMerged}`
    );

    const linkResult = await linkFromScheduledPosts(userId);
    console.log(
      `[match-worker] Scheduled post groups: ${linkResult.groupsCreated}, links: ${linkResult.linksCreated}`
    );
  },
  { connection: getRedisConnection(), concurrency: 3 }
);

matchWorker.on("completed", (job) => {
  console.log(`[match-worker] Job ${job.id} completed`);
});

matchWorker.on("failed", (job, err) => {
  console.error(`[match-worker] Job ${job?.id} failed:`, err.message);
});

// ─── Token refresh cron — runs daily at 02:00 ─────────────────────────────

cron.schedule("0 2 * * *", async () => {
  console.log("[cron] Running token refresh...");
  await refreshExpiringTokens().catch((e) =>
    console.error("[cron] Token refresh error:", e)
  );
});

// ─── Token expiry email alerts — runs daily at 09:00 ─────────────────────

cron.schedule("0 9 * * *", async () => {
  console.log("[cron] Checking for expiring tokens to send alerts...");
  try {
    const now = new Date();
    const sevenDaysFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    // Find accounts with tokens expiring within 7 days (or already expired)
    const expiringAccounts = await prisma.connectedAccount.findMany({
      where: {
        tokenExpiresAt: { lte: sevenDaysFromNow },
      },
      include: {
        user: { select: { email: true } },
      },
    });

    if (expiringAccounts.length === 0) return;

    // Group by user email
    const byUser = new Map<string, Array<{ platform: string; username: string; daysUntilExpiry: number }>>();
    for (const account of expiringAccounts) {
      if (!account.user.email) continue;
      const daysLeft = Math.max(
        0,
        Math.ceil((account.tokenExpiresAt!.getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
      );
      const list = byUser.get(account.user.email) ?? [];
      list.push({
        platform: account.platform,
        username: account.username,
        daysUntilExpiry: daysLeft,
      });
      byUser.set(account.user.email, list);
    }

    // Send one email per user
    for (const [email, accounts] of byUser) {
      await sendTokenExpiryEmail(email, accounts).catch((e) =>
        console.error(`[cron] Failed to send token expiry email to ${email}:`, e)
      );
      console.log(`[cron] Sent token expiry alert to ${email} for ${accounts.length} account(s)`);
    }
  } catch (err) {
    console.error("[cron] Token expiry alert error:", err);
  }
});

// ─── Approval timeout note ──────────────────────────────────────────────────
// Posts in PENDING_APPROVAL stay there until manually approved/rejected via
// Discord/Slack. If the scheduled time passes, the user must set a new time
// after approval. No auto-approve/reject behavior.

// ─── Inspiration cron — refreshes all public creators daily ─────────────────

cron.schedule("0 * * * *", async () => {
  // Runs every hour but only acts when the hour matches the configured refresh hour
  try {
    const { getSiteSettings } = await import("@/lib/site-settings");
    const settings = await getSiteSettings();

    if (!settings.inspirationAutoRefresh) return;

    const currentHour = new Date().getHours();
    if (currentHour !== settings.inspirationRefreshHour) return;

    console.log("[cron] Running daily public creator inspiration refresh...");

    const { refreshAllPublicCreators } = await import(
      "@/lib/scrape/refresh-public-creator"
    );
    const results = await refreshAllPublicCreators(
      settings.inspirationMaxScrapePerRun
    );

    const succeeded = results.filter((r) => !r.error).length;
    const failed = results.filter((r) => r.error).length;
    console.log(
      `[cron] Inspiration refresh done: ${succeeded} succeeded, ${failed} failed out of ${results.length}`
    );
  } catch (err) {
    console.error("[cron] Inspiration refresh error:", err);
  }
});

console.log("[worker] Started. Waiting for jobs...");
