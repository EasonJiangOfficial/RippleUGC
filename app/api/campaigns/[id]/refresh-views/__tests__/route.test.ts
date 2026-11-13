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
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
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
  matchJobId: (id: string) => `match-user-${id}-${Math.floor(Date.now() / 60_000)}`,
  matchQueue: { add: (...a: unknown[]) => mocks.matchQueueAdd(...a) },
}));
vi.mock("@/lib/matching/link-scheduled", () => ({
  linkFromScheduledPosts: (...a: unknown[]) =>
    mocks.linkFromScheduledPosts(...a),
}));
vi.mock("@/lib/refresh-cap", () => ({
  claimDailyRefresh: (...a: unknown[]) => mocks.claimDailyRefresh(...a),
}));

import { POST, GET } from "@/app/api/campaigns/[id]/refresh-views/route";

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
      manualContext: expect.any(Object),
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

// ── GET /api/campaigns/[id]/refresh-views — impersonation tenant scope (F3) ──
//
// The GET returns a campaign's subscription-derived refresh allowance + usage +
// (implicitly) confirmation the campaign exists. The acting id is the
// impersonated member M, so a bare `{ id, userId: M }` match would hand a leader
// "viewing as" M that data for a campaign owned by ANOTHER brand M belongs to.
// Admit iff the campaign's owning org === the bound org (`scopeOrgId`); 404
// otherwise (never reveal a foreign id exists). No user/site-settings read on a
// denied request. Self-access is byte-identical.
const ORG_A = "brand-A";
const ORG_B = "brand-B";
const MEMBER = "member-M";

function getReq() {
  return new NextRequest(
    `http://localhost/api/campaigns/${CAMPAIGN_ID}/refresh-views`,
  );
}
function invokeGet() {
  return GET(getReq(), { params: Promise.resolve({ id: CAMPAIGN_ID }) });
}
function campaignRow(over: Record<string, unknown> = {}) {
  return {
    id: CAMPAIGN_ID,
    userId: MEMBER,
    brandId: null,
    masterCampaignId: null,
    ...over,
  };
}
function viewingAs(scopeOrgId: string) {
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: "leader-L",
    scopeOrgId,
    impersonating: true,
    error: null,
  });
}

describe("GET /api/campaigns/[id]/refresh-views — impersonation tenant scope (F3)", () => {
  it("404s a leader (bound to org A) viewing M for a FOREIGN brand-B campaign — no user/allowance read", async () => {
    viewingAs(ORG_A);
    mocks.prisma.campaign.findFirst.mockResolvedValue(campaignRow({ brandId: ORG_B }));

    const res = await invokeGet();
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Not found");
    // Denied BEFORE any subscription/allowance read.
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
    expect(mocks.getSiteSettings).not.toHaveBeenCalled();
  });

  it("404s (fail-closed) a plain personal campaign (brandId null, no master) under impersonation", async () => {
    viewingAs(ORG_A);
    mocks.prisma.campaign.findFirst.mockResolvedValue(
      campaignRow({ brandId: null, masterCampaignId: null }),
    );

    const res = await invokeGet();
    expect(res.status).toBe(404);
    // Brand View-as still denies personal campaigns. orgType is read so a
    // COMMUNITY bound org can admit them; no master resolution either way.
    expect(mocks.prisma.campaign.findUnique).not.toHaveBeenCalled();
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: ORG_A },
        select: { orgType: true },
      }),
    );
  });

  it("404s a standalone-master replica whose master belongs to a FOREIGN org", async () => {
    viewingAs(ORG_A);
    mocks.prisma.campaign.findFirst.mockResolvedValue(
      campaignRow({ brandId: null, masterCampaignId: "master-foreign" }),
    );
    mocks.prisma.campaign.findUnique.mockResolvedValue({ brandId: null, userId: ORG_B });

    const res = await invokeGet();
    expect(res.status).toBe(404);
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("200s for a brand campaign whose brand IS the bound org — allowance served", async () => {
    viewingAs(ORG_A);
    mocks.prisma.campaign.findFirst.mockResolvedValue(campaignRow({ brandId: ORG_A }));
    mocks.prisma.user.findUnique.mockResolvedValue({
      plan: "PRO",
      stripeSubscriptionId: "sub_1",
      trialEndsAt: null,
      trialDecisionMade: true,
      adminRole: "NONE",
      dashboardRefreshCount: 0,
      dashboardRefreshDate: null,
    });

    const res = await invokeGet();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.maxRefreshes).toBe(3);
    expect(body.refreshesRemaining).toBe(3);
    expect(mocks.prisma.user.findUnique).toHaveBeenCalled();
  });

  it("self-session (not impersonating) is byte-identical: a foreign brand-B campaign's allowance still serves", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });
    mocks.prisma.campaign.findFirst.mockResolvedValue(campaignRow({ brandId: ORG_B }));
    mocks.prisma.user.findUnique.mockResolvedValue({
      plan: "PRO",
      stripeSubscriptionId: "sub_1",
      trialEndsAt: null,
      trialDecisionMade: true,
      adminRole: "NONE",
      dashboardRefreshCount: 0,
      dashboardRefreshDate: null,
    });

    const res = await invokeGet();
    expect(res.status).toBe(200);
    // No tenant guard ran off-impersonation.
    expect(mocks.prisma.campaign.findUnique).not.toHaveBeenCalled();
  });
});

// ── Retired accounts are never swept by "Refresh Views" (2026-08-20) ────────
//
// This `include` was the ONE campaign account read that still had no
// `disconnectedAt: null` filter, so a row a cross-provider reconnect retired
// (lib/accounts/retire-superseded.ts) kept getting refreshed here: paid view
// and follower calls spent on a dead credential, and a "Syncing posts…" bar
// under a card that says "Needs Reconnect".
//
// The mock honours the include's `where` rather than returning a fixed list,
// so what is asserted is the query the route actually sends.
describe("POST /api/campaigns/[id]/refresh-views — retired accounts", () => {
  function campaignWith(accounts: Record<string, unknown>[]) {
    mocks.prisma.campaign.findFirst.mockImplementation(async (args: unknown) => {
      const include = (args as { include?: { connectedAccounts?: unknown } })
        .include?.connectedAccounts;
      const where =
        include && typeof include === "object"
          ? (include as { where?: Record<string, unknown> }).where
          : undefined;
      return {
        id: CAMPAIGN_ID,
        connectedAccounts: where
          ? accounts.filter((a) =>
              Object.entries(where).every(([k, v]) =>
                v === null ? a[k] == null : a[k] === v,
              ),
            )
          : accounts,
      };
    });
  }

  it("skips a retired account and still refreshes the live one", async () => {
    campaignWith([
      account("INSTAGRAM", {
        id: "acc-retired",
        provider: "POST_FOR_ME",
        disconnectedAt: new Date("2026-08-20"),
      }),
      account("INSTAGRAM", { id: "acc-live", provider: "OUTSTAND" }),
    ]);

    const res = await invoke();

    expect(res.status).toBe(200);
    expect(mocks.syncPostsForAccount).toHaveBeenCalledTimes(1);
    expect(
      (mocks.syncPostsForAccount.mock.calls[0][0] as { id: string }).id,
    ).toBe("acc-live");
    // No paid follower call on the dead row either.
    expect(mocks.syncFollowerCount).toHaveBeenCalledTimes(1);
    expect(await res.json()).toMatchObject({ synced: 1, syncErrors: [] });
  });

  it("reports a clean zero when every account in the campaign is retired", async () => {
    campaignWith([
      account("INSTAGRAM", { disconnectedAt: new Date("2026-08-20") }),
      account("TIKTOK", { disconnectedAt: new Date("2026-08-20") }),
    ]);

    const res = await invoke();

    // Nothing to sync is a 200 with zero — not an error, and not a sweep.
    expect(res.status).toBe(200);
    expect(mocks.syncPostsForAccount).not.toHaveBeenCalled();
    expect(await res.json()).toMatchObject({ synced: 0, syncErrors: [] });
  });
});
