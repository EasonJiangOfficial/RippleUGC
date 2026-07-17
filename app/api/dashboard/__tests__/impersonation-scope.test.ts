/**
 * GET /api/dashboard — impersonation cross-tenant scope (VIEW-AS wave A / A1).
 *
 * Threat model: leader L runs org A (the org the "View as" session is BOUND to,
 * scopeOrgId). Member M ALSO belongs to brand B. L uses read-only "View as M".
 * Because the acting id is M, the dashboard's `where: { userId: M }` campaign
 * queries legitimately return EVERY M campaign — including M's brand-B rows and
 * their snapshot earnings. Both the TOTAL EARNINGS aggregate (revenueData →
 * accountScopes → platformPost earnings) AND the display campaign chips (with
 * their connected-account handles) must be scoped to campaigns OWNED by the
 * bound org — never every brand M happens to belong to.
 *
 * Non-impersonated self-access stays byte-identical (the filter is gated on
 * impersonating === true) — asserted here too.
 *
 * All Prisma is mocked; the pay math runs REAL code (lib/dashboard-earnings +
 * lib/pay-aggregate) so the asserted dollars are canonical. SIM-VS-LIVE: this
 * proves the FILTER logic + wiring, NOT the live Prisma projection or a real
 * impersonation cookie/session resolution.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  resolveActingUserId: vi.fn(),
  getSiteSettings: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn() },
    scheduledPost: { count: vi.fn(), findMany: vi.fn() },
    campaign: { findMany: vi.fn() },
    platformPost: {
      aggregate: vi.fn(),
      count: vi.fn(),
      groupBy: vi.fn(),
      findMany: vi.fn(),
    },
    unifiedVideo: { count: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: () => mocks.requireSession() }));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: (id: string) => mocks.resolveActingUserId(id),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: () => mocks.getSiteSettings(),
}));
vi.mock("@/lib/providers", () => ({ syncPostsForAccount: vi.fn() }));
vi.mock("@/lib/queue", () => ({ matchQueue: { add: vi.fn() } }));
vi.mock("@/lib/matching/hash", () => ({ generateHashes: vi.fn() }));
vi.mock("@/lib/matching/link-scheduled", () => ({
  linkFromScheduledPosts: vi.fn(),
}));
vi.mock("@/lib/storage", () => ({ getPublicUrl: (k: string) => `https://public/${k}` }));
vi.mock("@/lib/refresh-cap", () => ({ claimDailyRefresh: vi.fn() }));

import { GET } from "@/app/api/dashboard/route";

const LEADER = "leader-L";
const MEMBER = "member-M";
const ORG_A = "brand-A";
const ORG_B = "brand-B";

function req() {
  return new NextRequest("http://localhost/api/dashboard");
}

/** A revenueData campaign row (select WITH paymentPerVideo) + its account. */
function revenueCampaign(id: string, accountId: string) {
  return {
    id,
    name: `rev-${id}`,
    paymentPerVideo: null,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMode: "ADD",
    cpmMinViews: null,
    tierEvaluationMode: "PER_VIDEO",
    connectedAccounts: [{ id: accountId }],
  };
}

/**
 * A display-chips campaign row, shaped EXACTLY as the route's display select
 * projects it (id, name, color, brandId, connectedAccounts, _count) — the route
 * resolves tenancy via a separate id-set query, so masterCampaignId is NOT
 * selected here and must never appear on the wire.
 */
function displayCampaign(id: string, name: string, brandId: string | null) {
  return {
    id,
    name,
    color: "#6366f1",
    brandId,
    connectedAccounts: [
      { id: `${id}-a1`, platform: "TIKTOK", username: `u-${id}` },
    ],
    _count: { scheduledPosts: 0 },
  };
}

/** A snapshot post that pays exactly `dollars` (base pay, no bonus/CPM). */
function snapshotPost(connectedAccountId: string, dollars: number) {
  return {
    id: `pp-${connectedAccountId}`,
    viewCount: 5000,
    connectedAccountId,
    postedAt: new Date("2026-04-15T00:00:00Z"),
    excludeFromEarnings: false,
    paymentPerVideoSnapshot: new Prisma.Decimal(dollars),
    basePayMinViewsSnapshot: 0,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: "REPLACE",
    cpmRateSnapshot: null,
    cpmViewUnitSnapshot: 1000,
    cpmCapViewsSnapshot: null,
    cpmTiersSnapshot: null,
    cpmModeSnapshot: "ADD",
    cpmMinViewsSnapshot: null,
    tierEvaluationModeSnapshot: "PER_VIDEO",
    manualEarningsOverride: null,
    unifiedVideoLink: null,
  };
}

/**
 * Tenant rows for the canonical scope resolver (campaign.findMany where.id.in).
 * campA → org A (bound), campB → org B (foreign), campPersonal → no org.
 */
const TENANT_ROWS: Record<string, { id: string; userId: string; brandId: string | null; masterCampaignId: string | null }> = {
  campA: { id: "campA", userId: MEMBER, brandId: ORG_A, masterCampaignId: null },
  campB: { id: "campB", userId: MEMBER, brandId: ORG_B, masterCampaignId: null },
  campPersonal: { id: "campPersonal", userId: MEMBER, brandId: null, masterCampaignId: null },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: LEADER, error: null });
  mocks.getSiteSettings.mockResolvedValue({
    maxFreeRefreshes: 1,
    maxProRefreshes: 3,
    maxMaxRefreshes: 10,
    viewFreezeDays: 0,
  });
  mocks.prisma.user.findUnique.mockResolvedValue({
    plan: "FREE",
    adminRole: null,
    dashboardRefreshCount: 0,
    dashboardRefreshDate: null,
  });
  mocks.prisma.scheduledPost.count.mockResolvedValue(0);
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
  mocks.prisma.platformPost.aggregate.mockResolvedValue({
    _sum: { viewCount: 0, likeCount: 0, commentCount: 0 },
    _count: 0,
  });
  mocks.prisma.platformPost.count.mockResolvedValue(0);
  mocks.prisma.platformPost.groupBy.mockResolvedValue([]);
  mocks.prisma.unifiedVideo.count.mockResolvedValue(0);

  // Default: leader L is viewing-as member M, bound to org A.
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: LEADER,
    scopeOrgId: ORG_A,
    impersonating: true,
    error: null,
  });

  // Three campaign.findMany shapes: scope resolver (where.id.in), revenueData
  // (select paymentPerVideo), display chips (else).
  mocks.prisma.campaign.findMany.mockImplementation(
    (args: {
      where?: { id?: { in?: string[] } };
      select?: Record<string, unknown>;
    }) => {
      const inIds = args?.where?.id?.in;
      if (inIds) {
        return Promise.resolve(inIds.map((id) => TENANT_ROWS[id]).filter(Boolean));
      }
      if (args?.select && "paymentPerVideo" in args.select) {
        return Promise.resolve([
          revenueCampaign("campA", "acc-A"),
          revenueCampaign("campB", "acc-B"),
          revenueCampaign("campPersonal", "acc-P"),
        ]);
      }
      return Promise.resolve([
        displayCampaign("campA", "Brand A Program", ORG_A),
        displayCampaign("campB", "Brand B Program", ORG_B),
        displayCampaign("campPersonal", "M Solo", null),
      ]);
    },
  );

  // Earnings posts: each account pays a distinct amount so a leak is visible.
  // acc-A → $30 (org A, allowed); acc-B → $999 (org B, MUST be excluded);
  // acc-P → $7 (personal, excluded).
  mocks.prisma.platformPost.findMany.mockImplementation(
    (args: { where?: { connectedAccountId?: { in?: string[] } } }) => {
      const ids = args?.where?.connectedAccountId?.in ?? [];
      const rows: ReturnType<typeof snapshotPost>[] = [];
      if (ids.includes("acc-A")) rows.push(snapshotPost("acc-A", 30));
      if (ids.includes("acc-B")) rows.push(snapshotPost("acc-B", 999));
      if (ids.includes("acc-P")) rows.push(snapshotPost("acc-P", 7));
      return Promise.resolve(rows);
    },
  );
});

describe("GET /api/dashboard — impersonation tenant scope", () => {
  it("totalEarnings covers ONLY the bound org's campaigns — brand B's $999 and the personal $7 never count", async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();

    // Only campA (org A) survives → only its $30 post feeds the earnings.
    expect(body.totalEarnings).toBe(30);
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("999");
    expect(serialized).not.toContain("Brand B Program");
  });

  it("the display campaign chips include ONLY the bound org's campaign (zero B/personal leakage, brandId stripped)", async () => {
    const res = await GET(req());
    const body = await res.json();

    expect(body.campaigns.map((c: { id: string }) => c.id)).toEqual(["campA"]);
    for (const c of body.campaigns) {
      expect(c).not.toHaveProperty("brandId");
      expect(c).not.toHaveProperty("masterCampaignId");
    }
    // Brand B's connected-account handle must not appear anywhere.
    expect(JSON.stringify(body.campaigns)).not.toContain("u-campB");
  });

  it("returns EMPTY chips + $0 earnings when NONE of the member's campaigns belong to the bound org", async () => {
    // Rebind the session to an org that owns none of M's campaigns.
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: LEADER,
      scopeOrgId: "brand-UNRELATED",
      impersonating: true,
      error: null,
    });

    const res = await GET(req());
    const body = await res.json();
    expect(body.campaigns).toEqual([]);
    expect(body.totalEarnings).toBe(0);
  });

  it("does NOT scope when not impersonating — a normal creator sees ALL campaigns + FULL earnings (byte-identical)", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });

    const res = await GET(req());
    const body = await res.json();

    // All three chips present (org-root filter is a no-op here — none match).
    expect(body.campaigns.map((c: { id: string }) => c.id)).toEqual([
      "campA",
      "campB",
      "campPersonal",
    ]);
    // All three accounts' earnings counted: 30 + 999 + 7 = 1036.
    expect(body.totalEarnings).toBe(1036);
    // The scope resolver (where.id.in) never ran off-impersonation.
    const ranScopeResolver = mocks.prisma.campaign.findMany.mock.calls.some(
      ([args]) => args?.where?.id?.in,
    );
    expect(ranScopeResolver).toBe(false);
  });
});
