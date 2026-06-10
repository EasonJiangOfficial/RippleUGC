/**
 * POST /api/campaigns/[id]/refresh-views — the campaign "Refresh Views"
 * button must sync EVERY connected platform, not just Instagram/TikTok.
 *
 * Bug history (the "YouTube shows 0 posts" report): the sync loop filtered to
 * INSTAGRAM || TIKTOK, so a campaign's YouTube + Facebook accounts were never
 * refreshed or backfilled here. It also hard-skipped any direct account with
 * an expired token — fatal for direct YouTube, whose tokens expire after one
 * hour — instead of refreshing the token first.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  resolveActingUserId: vi.fn(),
  getSiteSettings: vi.fn(),
  claimDailyRefresh: vi.fn(),
  syncPostsForAccount: vi.fn(),
  syncFollowerCount: vi.fn(),
  ensureFreshAccountToken: vi.fn(),
  linkFromScheduledPosts: vi.fn(),
  matchQueueAdd: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn() },
    campaign: { findFirst: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => mocks.requireSession(),
}));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: () => mocks.getSiteSettings(),
}));
vi.mock("@/lib/providers", () => ({
  syncPostsForAccount: (...a: unknown[]) => mocks.syncPostsForAccount(...a),
}));
vi.mock("@/lib/sync/follower-sync", () => ({
  syncFollowerCount: (...a: unknown[]) => mocks.syncFollowerCount(...a),
}));
vi.mock("@/lib/token-refresh", () => ({
  ensureFreshAccountToken: (...a: unknown[]) =>
    mocks.ensureFreshAccountToken(...a),
}));
vi.mock("@/lib/queue", () => ({
  matchQueue: { add: (...a: unknown[]) => mocks.matchQueueAdd(...a) },
}));
vi.mock("@/lib/matching/link-scheduled", () => ({
  linkFromScheduledPosts: (...a: unknown[]) =>
    mocks.linkFromScheduledPosts(...a),
}));
vi.mock("@/lib/refresh-cap", () => ({
  claimDailyRefresh: (...a: unknown[]) => mocks.claimDailyRefresh(...a),
}));

import { POST } from "@/app/api/campaigns/[id]/refresh-views/route";

const CAMPAIGN_ID = "camp-1";

function account(platform: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `acc-${platform.toLowerCase()}`,
    userId: "u1",
    platform,
    provider: "POST_FOR_ME",
    username: `${platform.toLowerCase()}_user`,
    tokenExpiresAt: null,
    disconnectedAt: null,
    ...overrides,
  };
}

async function invoke() {
  const req = new NextRequest(
    `http://localhost/api/campaigns/${CAMPAIGN_ID}/refresh-views`,
    { method: "POST" },
  );
  return POST(req, { params: Promise.resolve({ id: CAMPAIGN_ID }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: "u1", error: null });
  mocks.prisma.user.findUnique.mockResolvedValue({
    plan: "PRO",
    adminRole: "NONE",
    dashboardRefreshCount: 0,
    dashboardRefreshDate: null,
  });
  mocks.getSiteSettings.mockResolvedValue({
    maxProRefreshes: 3,
    maxMaxRefreshes: 10,
    viewFreezeDays: 30,
  });
  mocks.claimDailyRefresh.mockResolvedValue({ claimed: true, count: 1 });
  mocks.ensureFreshAccountToken.mockImplementation(async (a: unknown) => a);
  mocks.syncPostsForAccount.mockResolvedValue({ synced: 1, errors: 0 });
  mocks.syncFollowerCount.mockResolvedValue(null);
  mocks.linkFromScheduledPosts.mockResolvedValue(undefined);
  mocks.matchQueueAdd.mockResolvedValue(undefined);
});

describe("POST /api/campaigns/[id]/refresh-views — platform coverage", () => {
  it("syncs IG, TikTok, YouTube AND Facebook accounts in the campaign", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      id: CAMPAIGN_ID,
      connectedAccounts: [
        account("INSTAGRAM"),
        account("TIKTOK"),
        account("YOUTUBE"),
        account("FACEBOOK"),
      ],
    });

    const res = await invoke();

    expect(res.status).toBe(200);
    expect(mocks.syncPostsForAccount).toHaveBeenCalledTimes(4);
    const platforms = mocks.syncPostsForAccount.mock.calls.map(
      (c) => (c[0] as { platform: string }).platform,
    );
    expect(platforms.sort()).toEqual([
      "FACEBOOK",
      "INSTAGRAM",
      "TIKTOK",
      "YOUTUBE",
    ]);
    expect(await res.json()).toMatchObject({ synced: 4, syncErrors: [] });
    // Follower counts (Audience tile) ride the same refresh, at the
    // user-facing interactive budget tier.
    expect(mocks.syncFollowerCount).toHaveBeenCalledTimes(4);
    for (const call of mocks.syncFollowerCount.mock.calls) {
      expect(call[1]).toEqual({ tier: "interactive" });
    }
  });

  it("refreshes a stale direct YouTube token instead of skipping the account", async () => {
    const stale = account("YOUTUBE", {
      provider: "YOUTUBE_DIRECT",
      tokenExpiresAt: new Date(Date.now() - 60_000),
    });
    const refreshed = { ...stale, accessToken: "enc:fresh" };
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      id: CAMPAIGN_ID,
      connectedAccounts: [stale],
    });
    mocks.ensureFreshAccountToken.mockResolvedValue(refreshed);

    const res = await invoke();

    expect(res.status).toBe(200);
    expect(mocks.syncPostsForAccount).toHaveBeenCalledWith(refreshed, {
      viewFreezeDays: 30,
    });
    expect(await res.json()).toMatchObject({ synced: 1, syncErrors: [] });
  });

  it("reports a reconnect error (with the right platform label) when the refresh fails", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      id: CAMPAIGN_ID,
      connectedAccounts: [
        account("YOUTUBE", { provider: "YOUTUBE_DIRECT", username: "mychannel" }),
        account("INSTAGRAM"),
      ],
    });
    mocks.ensureFreshAccountToken
      .mockRejectedValueOnce(new Error("invalid_grant"))
      .mockImplementationOnce(async (a: unknown) => a);

    const res = await invoke();
    const body = (await res.json()) as { synced: number; syncErrors: string[] };

    // YouTube skipped with a clear, platform-correct message; IG still synced.
    expect(body.syncErrors).toEqual([
      "YouTube @mychannel: Token expired, please reconnect the account",
    ]);
    expect(body.synced).toBe(1);
    expect(mocks.syncPostsForAccount).toHaveBeenCalledTimes(1);
    // The token-expired account never reaches its follower refresh either.
    expect(mocks.syncFollowerCount).toHaveBeenCalledTimes(1);
  });
});
