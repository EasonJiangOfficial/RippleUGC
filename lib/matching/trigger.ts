/**
 * Cross-platform matching trigger helpers.
 *
 * Matching only produces useful results when a campaign has BOTH an
 * Instagram and a TikTok account — that's when the same video posted to
 * both platforms can be grouped into a UnifiedVideo. So when an account
 * is attached to a campaign, we check whether that campaign now spans
 * both platforms and, if so, enqueue a match job.
 *
 * The match worker (worker/index.ts) runs user-wide — it takes only a
 * userId — so the enqueued job re-matches every campaign the user owns.
 * That's fine: matching is idempotent.
 */
import { prisma } from "@/lib/prisma";
import { matchQueue } from "@/lib/queue";

/**
 * If `campaignId` now has at least one active Instagram AND one active
 * TikTok account, enqueue a match job for the user. No-ops otherwise.
 * Never throws — matching is best-effort and must not block the caller.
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
        platform: { in: ["INSTAGRAM", "TIKTOK"] },
      },
      select: { platform: true },
    });

    const platforms = new Set(accounts.map((a) => a.platform));
    if (!platforms.has("INSTAGRAM") || !platforms.has("TIKTOK")) {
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
