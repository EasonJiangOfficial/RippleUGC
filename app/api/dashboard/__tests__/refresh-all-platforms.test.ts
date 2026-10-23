/**
 * POST /api/dashboard — the user-facing "Refresh" must sync EVERY connected
 * platform, not just Instagram/TikTok.
 *
 * Bug history (the "YouTube shows 0 posts" report): the refresh loop was
 * filtered to INSTAGRAM || TIKTOK, so YouTube + Facebook accounts were never
 * re-synced after connect. With the daily auto-refresh cron disabled, this
 * (and the equally-filtered campaign refresh) left those platforms with no
 * recovery path at all: an initial sync that landed empty stayed empty.
 *
 * These tests pin:
 *   - All four platforms get a provider-routed sync on refresh.
 *   - Stale direct tokens are refreshed first (YouTube's expire in 1 hour).
 *   - One account failing does not stop the others.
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
    connectedAccount: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => mocks.requireSession(),
}));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: (id: string) => mocks.resolveActingUserId(id),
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
vi.mock("@/lib/matching/caption-match", () => ({ matchByCaption: vi.fn() }));
vi.mock("@/lib/matching/hash", () => ({ generateHashes: vi.fn() }));
vi.mock("@/lib/matching/link-scheduled", () => ({
  linkFromScheduledPosts: (...a: unknown[]) =>
    mocks.linkFromScheduledPosts(...a),
}));
vi.mock("@/lib/storage", () => ({
  getPublicUrl: (k: string) => `https://public/${k}`,
}));
vi.mock("@/lib/refresh-cap", () => ({
  claimDailyRefresh: (...a: unknown[]) => mocks.claimDailyRefresh(...a),
}));

import { POST } from "@/app/api/dashboard/route";

const USER_ID = "user-1";

function account(platform: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `acc-${platform.toLowerCase()}`,
    userId: USER_ID,
    platform,
    provider: "POST_FOR_ME",
    username: `${platform.toLowerCase()}_user`,
    tokenExpiresAt: null,
    disconnectedAt: null,
    ...overrides,
  };
}

function req() {
  return new NextRequest("http://localhost/api/dashboard", { method: "POST" });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  mocks.prisma.user.findUnique.mockResolvedValue({
    plan: "PRO",
    adminRole: "NONE",
    dashboardRefreshCount: 0,
    dashboardRefreshDate: null,
  });
  mocks.getSiteSettings.mockResolvedValue({
    maxFreeRefreshes: 0,
    maxProRefreshes: 3,
    maxMaxRefreshes: 10,
    viewFreezeDays: 30,
  });
  mocks.claimDailyRefresh.mockResolvedValue({ claimed: true, count: 1 });
  mocks.ensureFreshAccountToken.mockImplementation(async (a: unknown) => a);
  mocks.syncPostsForAccount.mockResolvedValue({ synced: 2, errors: 0 });
  mocks.syncFollowerCount.mockResolvedValue(null);
  mocks.linkFromScheduledPosts.mockResolvedValue(undefined);
  mocks.matchQueueAdd.mockResolvedValue(undefined);
});

describe("POST /api/dashboard — all platforms sync on refresh", () => {
  it("syncs IG, TikTok, YouTube AND Facebook accounts", async () => {
    const accounts = [
      account("INSTAGRAM"),
      account("TIKTOK"),
      account("YOUTUBE"),
      account("FACEBOOK"),
    ];
    mocks.prisma.connectedAccount.findMany.mockResolvedValue(accounts);

    const res = await POST(req());

    expect(res.status).toBe(200);
    expect(mocks.syncPostsForAccount).toHaveBeenCalledTimes(4);
    const syncedPlatforms = mocks.syncPostsForAccount.mock.calls.map(
      (c) => (c[0] as { platform: string }).platform,
    );
    expect(syncedPlatforms.sort()).toEqual([
      "FACEBOOK",
      "INSTAGRAM",
      "TIKTOK",
      "YOUTUBE",
    ]);
    expect(await res.json()).toMatchObject({ updated: 8 });
    // Follower counts (Audience tile) ride the same refresh, at the
    // user-facing interactive budget tier, for every account — the helper
    // itself decides which platforms have a source.
    expect(mocks.syncFollowerCount).toHaveBeenCalledTimes(4);
    for (const call of mocks.syncFollowerCount.mock.calls) {
      expect(call[1]).toEqual({ tier: "interactive" });
    }
  });

  it("refreshes a stale direct token before syncing that account", async () => {
    const stale = account("YOUTUBE", {
      provider: "YOUTUBE_DIRECT",
      tokenExpiresAt: new Date(Date.now() - 60_000),
    });
    const refreshed = { ...stale, accessToken: "enc:fresh" };
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([stale]);
    mocks.ensureFreshAccountToken.mockResolvedValue(refreshed);

    await POST(req());

    expect(mocks.ensureFreshAccountToken).toHaveBeenCalledWith(stale);
    expect(mocks.syncPostsForAccount).toHaveBeenCalledWith(refreshed, {
      viewFreezeDays: 30,
      manualContext: expect.any(Object),
    });
  });

  it("one failing account does not stop the rest of the refresh", async () => {
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      account("YOUTUBE"),
      account("INSTAGRAM"),
    ]);
    mocks.syncPostsForAccount
      .mockRejectedValueOnce(new Error("feed 500"))
      .mockResolvedValueOnce({ synced: 3, errors: 0 });

    const res = await POST(req());

    expect(res.status).toBe(200);
    expect(mocks.syncPostsForAccount).toHaveBeenCalledTimes(2);
    expect(await res.json()).toMatchObject({ updated: 3 });
    // The failed account never reaches its follower refresh; the healthy
    // one still does.
    expect(mocks.syncFollowerCount).toHaveBeenCalledTimes(1);
  });

  it("a failed token refresh skips only that account", async () => {
    const yt = account("YOUTUBE", { provider: "YOUTUBE_DIRECT" });
    const ig = account("INSTAGRAM");
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([yt, ig]);
    mocks.ensureFreshAccountToken
      .mockRejectedValueOnce(new Error("invalid_grant"))
      .mockImplementationOnce(async (a: unknown) => a);

    const res = await POST(req());

    expect(res.status).toBe(200);
    // Only the IG account reaches the sync.
    expect(mocks.syncPostsForAccount).toHaveBeenCalledTimes(1);
    expect(
      (mocks.syncPostsForAccount.mock.calls[0][0] as { platform: string })
        .platform,
    ).toBe("INSTAGRAM");
  });
});
