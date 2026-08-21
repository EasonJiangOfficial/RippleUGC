/**
 * Tests for GET /api/campaigns/[id] — the tokenExpired computation for
 * connectedAccounts (PR #782 round-1 fix, LOW finding).
 *
 * Before this fix, POST_FOR_ME accounts always reported `tokenExpired: false`
 * regardless of `needsReauthAt` — so a flagged-dead PFM account showed no
 * Reconnect affordance on the campaign detail page even though the accounts
 * list page (app/api/accounts/route.ts) correctly showed it. This mirrors
 * that route's `needsReauthAt != null` computation for PFM and leaves
 * direct-provider (non-PFM) tokenExpiresAt-based logic untouched.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
    // Whole-campaign "Scheduled" stat count (the tile no longer derives it
    // from the paginated scheduledPosts slice). Resolves 0 by default.
    // `findMany` (2026-08-02): the post LIST is no longer a relation include —
    // it is two capped legs (actionable rows first, finished rows with the
    // leftover budget) run after the tenant guard. See
    // lib/campaigns/scheduled-post-window.ts. Empty here; the window itself is
    // covered by scheduled-post-window.test.ts.
    scheduledPost: {
      count: vi.fn().mockResolvedValue(0),
      findMany: vi.fn().mockResolvedValue([]),
    },
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: (...args: unknown[]) => mocks.resolveActingUserId(...args),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/storage", () => ({
  getPublicUrl: (k: string) => `https://public/${k}`,
}));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/campaign-delete", () => ({
  dissolveCampaign: vi.fn(),
  CampaignDeleteBlockedError: class extends Error {},
}));

import { GET } from "@/app/api/campaigns/[id]/route";

const USER_ID = "user-1";
const CAMPAIGN_ID = "camp-1";

function params() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID }) };
}

function baseCampaign(overrides: Record<string, unknown> = {}) {
  return {
    id: CAMPAIGN_ID,
    userId: USER_ID,
    logo: null,
    masterCampaignId: null,
    brand: null,
    connectedAccounts: [],
    scheduledPosts: [],
    _count: { scheduledPosts: 0, connectedAccounts: 0 },
    paymentPerVideo: null,
    cpmRate: null,
    ...overrides,
  };
}

function pfmAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: "acct-1",
    platform: "TIKTOK",
    username: "creator",
    platformUserId: "tt-1",
    provider: "POST_FOR_ME",
    tokenExpiresAt: null,
    needsReauthAt: null,
    cookieLinkedAt: null,
    cookieExpiresAt: null,
    autoWarmup: false,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveActingUserId.mockResolvedValue({ actingUserId: USER_ID, error: null });
});

describe("GET /api/campaigns/[id] — tokenExpired for PFM accounts", () => {
  it("reports tokenExpired true when the PFM account is flagged (needsReauthAt set)", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(
      baseCampaign({
        connectedAccounts: [
          pfmAccount({ needsReauthAt: new Date("2026-07-01T00:00:00Z") }),
        ],
      }),
    );

    const res = await GET(new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.connectedAccounts).toHaveLength(1);
    expect(body.connectedAccounts[0].tokenExpired).toBe(true);
    expect(body.connectedAccounts[0].tokenExpiresInDays).toBeNull();
  });

  it("reports tokenExpired false when the PFM account is unflagged (needsReauthAt null)", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(
      baseCampaign({
        connectedAccounts: [pfmAccount({ needsReauthAt: null })],
      }),
    );

    const res = await GET(new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`), params());
    const body = await res.json();
    expect(body.connectedAccounts[0].tokenExpired).toBe(false);
  });

  it("never leaks the raw needsReauthAt timestamp in the response", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(
      baseCampaign({
        connectedAccounts: [
          pfmAccount({ needsReauthAt: new Date("2026-07-01T00:00:00Z") }),
        ],
      }),
    );

    const res = await GET(new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`), params());
    const body = await res.json();
    expect(body.connectedAccounts[0]).not.toHaveProperty("needsReauthAt");
  });

  it("leaves direct-provider (non-PFM) tokenExpired logic on tokenExpiresAt unchanged", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(
      baseCampaign({
        connectedAccounts: [
          {
            id: "acct-2",
            platform: "INSTAGRAM",
            username: "creator2",
            platformUserId: "ig-1",
            provider: "INSTAGRAM",
            // Direct provider: needsReauthAt is set (shouldn't matter — only
            // PFM rows read it), but tokenExpiresAt is in the future.
            tokenExpiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24 * 30),
            needsReauthAt: new Date("2026-01-01T00:00:00Z"),
            cookieLinkedAt: null,
            cookieExpiresAt: null,
            autoWarmup: false,
            createdAt: new Date("2026-01-01T00:00:00Z"),
          },
        ],
      }),
    );

    const res = await GET(new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`), params());
    const body = await res.json();
    // Direct provider ignores needsReauthAt entirely — tokenExpiresAt in the
    // future means not expired.
    expect(body.connectedAccounts[0].tokenExpired).toBe(false);
  });

  it("returns 404 when the campaign doesn't belong to the acting user", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(null);

    const res = await GET(new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`), params());
    expect(res.status).toBe(404);
  });
});

describe("GET /api/campaigns/[id] — excludes soft-disconnected accounts", () => {
  // NOTE: prisma is mocked, so this proves the route REQUESTS the
  // `disconnectedAt: null` filter (query shape). That Prisma actually applies a
  // top-level relation `where`/filtered `_count` is well-established Prisma
  // behavior; only a real DB (not this mock) exercises the effect end to end.
  it("scopes both the connectedAccounts include and its _count to live rows", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(baseCampaign());

    await GET(
      new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`),
      params(),
    );

    const arg = mocks.prisma.campaign.findFirst.mock.calls[0][0];
    // The list must exclude soft-disconnected rows so a disconnected account
    // can't read as "connected" on the campaign/wizard views.
    expect(arg.include.connectedAccounts.where).toEqual({ disconnectedAt: null });
    // The count badge must match the filtered list.
    expect(arg.include._count.select.connectedAccounts).toEqual({
      where: { disconnectedAt: null },
    });
  });
});

/**
 * RETIRED PROVIDERS (2026-08-20). The campaign DETAIL page is the third
 * consumer of `isAccountTokenExpired` and the one that draws the "Needs
 * Reconnect" badge and the Reconnect button next to each account. The other
 * two consumers (app/api/accounts/route.ts, GET /api/campaigns) got a retired
 * -provider test with the change; this one did not, so nothing proved the
 * badge actually lights up for the four creators still on OUTSTAND.
 *
 * An OUTSTAND row is dead BY DEFINITION, not because a failure was observed,
 * so unlike a live-aggregator row it must flag with `needsReauthAt` still
 * null — which is exactly the state all ten production rows are in.
 */
function outstandAccount(overrides: Record<string, unknown> = {}) {
  return pfmAccount({ id: "acct-outstand", provider: "OUTSTAND", ...overrides });
}

describe("GET /api/campaigns/[id] — a retired provider is dead by definition", () => {
  async function tokenExpiredById(accounts: unknown[]) {
    mocks.prisma.campaign.findFirst.mockResolvedValue(
      baseCampaign({ connectedAccounts: accounts }),
    );
    const res = await GET(
      new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`),
      params(),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    return Object.fromEntries(
      body.connectedAccounts.map((a: { id: string; tokenExpired: boolean }) => [
        a.id,
        a.tokenExpired,
      ]),
    ) as Record<string, boolean>;
  }

  it("flags an OUTSTAND account with NO observed failure", async () => {
    const byId = await tokenExpiredById([
      outstandAccount({ needsReauthAt: null }),
    ]);
    expect(byId["acct-outstand"]).toBe(true);
  });

  it("flags it however healthy its timestamp columns look", async () => {
    const byId = await tokenExpiredById([
      outstandAccount({
        needsReauthAt: null,
        tokenExpiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24 * 365),
      }),
    ]);
    expect(byId["acct-outstand"]).toBe(true);
  });

  it("does NOT drag a healthy live-aggregator row in the same campaign down with it", async () => {
    // The 503-row guard, at the surface a creator actually looks at: every
    // creator on POST_FOR_ME would otherwise get a Reconnect button they
    // cannot act on.
    const byId = await tokenExpiredById([
      outstandAccount({ needsReauthAt: null }),
      pfmAccount({ id: "acct-pfm", needsReauthAt: null }),
    ]);
    expect(byId["acct-outstand"]).toBe(true);
    expect(byId["acct-pfm"]).toBe(false);
  });
});
