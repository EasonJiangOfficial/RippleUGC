/**
 * Cross-platform matching trigger.
 *
 * Matching produces useful results when a campaign has accounts on 2+
 * platforms — that's when the same video posted to several platforms can
 * be grouped into one UnifiedVideo (Instagram + TikTok + YouTube). So when
 * an account is attached to a campaign, we check whether the campaign now
 * spans 2+ platforms and, if so, enqueue a match job.
 *
 * The match worker (worker/index.ts) runs user-wide — it takes only a
 * userId — so the enqueued job re-matches every campaign the user owns.
 * That's fine: matching is idempotent.
 */
import { prisma } from "@/lib/prisma";
import { matchQueue } from "@/lib/queue";
import type { Platform } from "@prisma/client";

/** Platforms the cross-platform matcher groups across. */
const MATCHABLE_PLATFORMS: Platform[] = ["INSTAGRAM", "TIKTOK", "YOUTUBE"];

/**
 * If `campaignId` now has active accounts on 2 or more distinct platforms
 * (any mix of Instagram / TikTok / YouTube), enqueue a match job for the
 * user. No-ops with fewer than 2 platforms. Never throws — matching is
 * best-effort and must not block the caller.
 */
export async function triggerMatchIfCampaignCrossPlatform(
  userId: string,
  campaignId: string,
): Promise<void> {
  try {
    const accounts = await prisma.connectedAccount.findMany({
      where: {
        campaignId,
        disconnectedAt: null,
        platform: { in: MATCHABLE_PLATFORMS },
      },
      select: { platform: true },
    });

    // One account per platform per campaign is enforced elsewhere, so the
    // distinct-platform count equals the account count — but count
    // distinct platforms explicitly so the matcher is only triggered when
    // a genuine cross-platform pairing is possible.
    const platforms = new Set(accounts.map((a) => a.platform));
    if (platforms.size < 2) {
      return;
    }

    await matchQueue.add(
      "match-after-attach",
      { userId },
      { jobId: `match-attach-${userId}-${Date.now()}` },
    );
  } catch (err) {
    console.error(
      `[match-trigger] failed for campaign ${campaignId}:`,
      err instanceof Error ? err.message : err,
    );
  }
}
