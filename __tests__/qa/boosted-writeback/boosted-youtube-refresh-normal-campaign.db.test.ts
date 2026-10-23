/**
 * boosted-writeback-09 — THE BOOSTED YOUTUBE REFRESH SCANS AND MINTS FOR A
 * PARTNER HANDLE ON A CAMPAIGN THAT IS NO LONGER BOOSTED.
 *
 * `collectBoostedYouTubeAccounts` selects on provider PARTNER + campaign
 * attached and never on `Campaign.fulfilment` (worker/boosted-youtube-refresh.ts
 * :232-247). Un-boost, suspension and archive all leave the partner handles
 * attached (lib/plan/boosted-campaign-billing.ts:1011 is a no-op on a BOOSTED
 * row; suspendBoost :1639-1648 never detaches), so the handle keeps being
 * walked every six hours and keeps MINTING PlatformPost rows stamped with the
 * deal's pay snapshot (:499-527) — earnings rows for a deal nobody pays for.
 *
 * DB-BACKED: runs against the lane database through `scripts/qa/infra/qa.sh
 * vitest -c vitest.qa.config.ts` (env.sh supplies DATABASE_URL). The YouTube
 * client is mocked because the QA stub answers every YouTube list with
 * `items: []`.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/scrape/youtube-inspiration", () => ({
  YouTubeQuotaExceededError: class extends Error {},
  resolveYouTubeChannelByHandle: vi.fn(async () => ({
    status: "ok",
    channel: { channelId: "UCbwnormal", title: "bw", subscriberCount: null, uploadsPlaylistId: null, thumbnailUrl: null },
  })),
  fetchYouTubeCreatorVideos: vi.fn(async () => ({
    videos: [{ platformVideoId: "bwNORMAL001", caption: "c", thumbnailUrl: null, postUrl: "https://www.youtube.com/watch?v=bwNORMAL001", viewCount: 1234, likeCount: 5, commentCount: 1, postedAt: new Date() }],
    channel: null, skipped: null, unitsSpent: 3,
  })),
}));
vi.mock("@/lib/inspiration/thumbnail-mirror", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return { ...real, mirrorThumbnails: vi.fn(async (items: unknown[]) => items.map(() => real.NO_THUMBNAIL_MIRROR)) };
});

import { prisma } from "@/lib/prisma";
import { runBoostedYouTubeRefresh } from "@/worker/boosted-youtube-refresh";

const USER = "qa-user-creator-boosted-writeback";
const CAMP = "bw-test-normal-campaign";
const ACCT = "bw-test-partner-yt-on-normal";

describe("boosted-writeback-09: partner YouTube handle on a NORMAL (un-boosted) campaign", () => {
  beforeAll(async () => {
    await prisma.platformPost.deleteMany({ where: { connectedAccountId: ACCT } });
    await prisma.connectedAccount.deleteMany({ where: { id: ACCT } });
    await prisma.campaign.deleteMany({ where: { id: CAMP } });
    // The deal was boosted once, then un-boosted / suspended: fulfilment NORMAL, handle still attached.
    await prisma.campaign.create({ data: { id: CAMP, userId: USER, name: "was boosted, now NORMAL", fulfilment: "NORMAL" as never, boostedAt: null } });
    await prisma.connectedAccount.create({
      data: { id: ACCT, userId: USER, platform: "YOUTUBE", platformUserId: "partner:bw_left_behind", username: "bw_left_behind", accessToken: "", provider: "PARTNER" as never, providerAccountId: "partner:bw_left_behind", campaignId: CAMP },
    });
  });
  afterAll(async () => {
    await prisma.platformPost.deleteMany({ where: { connectedAccountId: ACCT } });
    await prisma.connectedAccount.deleteMany({ where: { id: ACCT } });
    await prisma.campaign.deleteMany({ where: { id: CAMP } });
    await prisma.$disconnect();
  });

  it("does not scan, and does not mint earnings rows for, a handle whose deal is NORMAL", async () => {
    const r = await runBoostedYouTubeRefresh();
    const minted = await prisma.platformPost.findMany({ where: { connectedAccountId: ACCT }, select: { platformPostId: true, viewCount: true } });
    // INVARIANT: a NORMAL campaign has no boosted view source and no boosted
    // earnings. The refresh still walks the handle and mints the row.
    expect(minted).toEqual([]);
    expect(r.postsDiscovered).toBe(0);
  }, 60_000);
});
