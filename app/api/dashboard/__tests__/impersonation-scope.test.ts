/**
 * GET /api/dashboard — impersonation cross-tenant scope (P1-GATE2 F1).
 *
 * Threat model: leader L runs org A (the org the "View as" session is BOUND to,
 * scopeOrgId). Member M ALSO belongs to brand B (and has a personal campaign,
 * plus a dangling-master replica). L uses read-only "View as M". Because the
 * acting id is M, EVERY `where: { userId: M }` dashboard query legitimately
 * returns M's cross-org rows. Wave B scoped only the earnings total + the display
 * chips; F1 scopes EVERY aggregate — scheduled/published/failed counts, recent
 * posts (names + handles), the engagement aggregate, per-platform views, and the
 * unique-video count — to campaigns + accounts OWNED by the bound org.
 *
 * Non-impersonated self-access stays byte-identical (all scoping is gated on
 * impersonating === true), asserted here too.
 *
 * All Prisma is mocked; the pay math runs REAL code (lib/dashboard-earnings +
 * lib/pay-aggregate). SIM-VS-LIVE: this proves the FILTER logic + query wiring,
 * NOT the live Prisma projection or a real impersonation cookie/session.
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

/** A display-chips campaign row, shaped as the route's display select projects. */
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
 * Tenant rows for the canonical scope resolver. campA → org A (bound), campB →
 * org B (foreign), campPersonal → no org, campDangling → brandId null + a master
 * that no longer resolves (fails closed).
 */
const TENANT_ROWS: Record<
  string,
  { id: string; userId: string; brandId: string | null; masterCampaignId: string | null }
> = {
  campA: { id: "campA", userId: MEMBER, brandId: ORG_A, masterCampaignId: null },
  campB: { id: "campB", userId: MEMBER, brandId: ORG_B, masterCampaignId: null },
  campPersonal: { id: "campPersonal", userId: MEMBER, brandId: null, masterCampaignId: null },
  campDangling: { id: "campDangling", userId: MEMBER, brandId: null, masterCampaignId: "gone" },
};

/** Per-account engagement so a cross-org leak is numerically visible. */
const ACCT_METRICS: Record<string, { v: number; l: number; c: number; platform: string }> = {
  "acc-A": { v: 100, l: 10, c: 1, platform: "TIKTOK" },
  "acc-B": { v: 9000, l: 900, c: 90, platform: "INSTAGRAM" },
  "acc-P": { v: 70, l: 7, c: 0, platform: "YOUTUBE" },
};

/** Each account's CURRENT campaign tenant (acc-A→campA→org A, acc-B→campB→org B,
 *  acc-P→campPersonal→no org) — read by the r4 relation predicate at query time. */
const ACCT_CAMPAIGN: Record<string, { brandId: string | null; masterCampaignId: string | null }> = {
  "acc-A": { brandId: ORG_A, masterCampaignId: null },
  "acc-B": { brandId: ORG_B, masterCampaignId: null },
  "acc-P": { brandId: null, masterCampaignId: null },
};

/**
 * Faithful stand-in for Prisma's relation filter on the r4 account-scope predicate
 * `{ userId, campaign: { OR: [{ brandId }, { brandId: null, masterCampaignId: { in } }] } }`,
 * evaluated against an account's CURRENT campaign tenant. Absent → account passes.
 */
function passesAccountScope(
  connectedAccountWhere:
    | { campaign?: { OR?: Array<{ brandId?: string | null; masterCampaignId?: { in?: string[] } }> } }
    | undefined,
  accountCampaign: { brandId: string | null; masterCampaignId: string | null } | null,
): boolean {
  const campWhere = connectedAccountWhere?.campaign;
  if (!campWhere) return true;
  return (campWhere.OR ?? []).some((b) => {
    if (b.masterCampaignId?.in !== undefined) {
      return (
        accountCampaign?.brandId == null &&
        b.masterCampaignId.in.includes(accountCampaign?.masterCampaignId as string)
      );
    }
    return accountCampaign != null && accountCampaign.brandId === b.brandId;
  });
}

/**
 * Resolve which account ids an aggregate `where` targets. r4: scope is now a
 * RELATION predicate on `connectedAccount.campaign` (read atomically), so evaluate
 * each account's CURRENT campaign against it. No predicate → all accounts.
 */
function targetedAccountIds(where: unknown): string[] {
  const caWhere = (where as {
    connectedAccount?: Parameters<typeof passesAccountScope>[0];
  })?.connectedAccount;
  return Object.keys(ACCT_METRICS).filter((id) =>
    passesAccountScope(caWhere, ACCT_CAMPAIGN[id]),
  );
}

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

  // Default: leader L is viewing-as member M, bound to org A.
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: LEADER,
    scopeOrgId: ORG_A,
    impersonating: true,
    error: null,
  });

  // scheduledPost.count is filter-aware: 5 scoped SCHEDULED, but 50 unscoped —
  // the response value proves whether the campaignId filter was applied.
  mocks.prisma.scheduledPost.count.mockImplementation(
    (args: { where?: { campaignId?: { in?: string[] } } }) => {
      const scoped = Array.isArray(args?.where?.campaignId?.in);
      return Promise.resolve(scoped ? 5 : 50);
    },
  );

  // recentPosts: return an org-A post ONLY when the scoped campaignId filter is
  // present; a foreign campB post when unscoped, so a leak surfaces by name.
  mocks.prisma.scheduledPost.findMany.mockImplementation(
    (args: { where?: { campaignId?: { in?: string[] } } }) => {
      const ids = args?.where?.campaignId?.in;
      const rows = [
        { id: "sp-A", campaignId: "campA", campaign: { id: "campA", name: "Brand A Program", color: "#111" }, video: null, targets: [] },
        { id: "sp-B", campaignId: "campB", campaign: { id: "campB", name: "Brand B Program", color: "#222" }, video: null, targets: [] },
      ];
      return Promise.resolve(ids ? rows.filter((r) => ids.includes(r.campaignId)) : rows);
    },
  );

  mocks.prisma.platformPost.aggregate.mockImplementation((args: { where?: unknown }) => {
    const ids = targetedAccountIds(args?.where);
    let v = 0, l = 0, c = 0, n = 0;
    for (const id of ids) {
      const m = ACCT_METRICS[id];
      if (!m) continue;
      v += m.v; l += m.l; c += m.c; n += 1;
    }
    return Promise.resolve({ _sum: { viewCount: v, likeCount: l, commentCount: c }, _count: n });
  });

  // Unique videos: the ungrouped lane is a findMany over the identity columns
  // (a row count would read one post synced under two providers as two videos
  // — lib/platform-post-identity.ts), so it yields ONE distinct post per
  // in-scope account. Grouped unifiedVideo.count = 0. Off-scope: all 3.
  mocks.prisma.platformPost.count.mockResolvedValue(0);
  mocks.prisma.unifiedVideo.count.mockResolvedValue(0);

  mocks.prisma.platformPost.groupBy.mockImplementation((args: { where?: unknown }) => {
    const ids = targetedAccountIds(args?.where);
    return Promise.resolve(
      ids
        .filter((id) => ACCT_METRICS[id])
        .map((id) => ({ platform: ACCT_METRICS[id].platform, _sum: { viewCount: ACCT_METRICS[id].v } })),
    );
  });

  // campaign.findMany — shapes distinguished by select FIRST, then where.id.in:
  //   select.paymentPerVideo   → revenueData (now ALSO scoped where.id.in, F3)
  //   select.connectedAccounts → display chips (now ALSO scoped where.id.in, F3)
  //   where.id.in (tenant sel) → master resolution (standalone-master owner)
  //   else                     → F1 pre-scope (all of M's tenant rows)
  // Revenue + chips are checked before the bare `where.id.in` branch because F3
  // added a query-time campaign-id predicate to BOTH — the mock must honor it
  // (filter by inIds) exactly as Postgres would, not treat it as master lookup.
  mocks.prisma.campaign.findMany.mockImplementation(
    (args: { where?: { id?: { in?: string[] } }; select?: Record<string, unknown> }) => {
      const inIds = args?.where?.id?.in;
      const sel = args?.select ?? {};
      if ("paymentPerVideo" in sel) {
        const all = [
          revenueCampaign("campA", "acc-A"),
          revenueCampaign("campB", "acc-B"),
          revenueCampaign("campPersonal", "acc-P"),
        ];
        return Promise.resolve(inIds ? all.filter((c) => inIds.includes(c.id)) : all);
      }
      if ("connectedAccounts" in sel) {
        const all = [
          displayCampaign("campA", "Brand A Program", ORG_A),
          displayCampaign("campB", "Brand B Program", ORG_B),
          displayCampaign("campPersonal", "M Solo", null),
        ];
        return Promise.resolve(inIds ? all.filter((c) => inIds.includes(c.id)) : all);
      }
      if (inIds) {
        return Promise.resolve(inIds.map((id) => TENANT_ROWS[id]).filter(Boolean));
      }
      // F1 pre-scope: ALL of M's campaigns with tenant columns.
      return Promise.resolve(Object.values(TENANT_ROWS));
    },
  );

  // Pre-scope connected accounts: acc-A→campA, acc-B→campB, acc-P→campPersonal.
  // F3 binds this query at the DB boundary (where.campaignId.in) — the mock
  // honors that predicate so scopedAccountIdSet reflects the query, not a
  // post-filter (a leak here would silently widen the account scope).
  mocks.prisma.connectedAccount.findMany.mockImplementation(
    (args: { where?: { campaignId?: { in?: string[] } } }) => {
      const all = [
        { id: "acc-A", campaignId: "campA" },
        { id: "acc-B", campaignId: "campB" },
        { id: "acc-P", campaignId: "campPersonal" },
      ];
      const inIds = args?.where?.campaignId?.in;
      return Promise.resolve(
        inIds ? all.filter((a) => inIds.includes(a.campaignId)) : all,
      );
    },
  );

  // Earnings posts: acc-A → $30 (allowed); acc-B → $999; acc-P → $7 (excluded).
  // The SAME mock also serves the ungrouped unique-video lane, told apart by
  // its select shape.
  mocks.prisma.platformPost.findMany.mockImplementation(
    (args: {
      select?: Record<string, unknown>;
      where?: { connectedAccountId?: { in?: string[] } };
    }) => {
      if (!args?.select?.excludeFromEarnings) {
        return Promise.resolve(
          targetedAccountIds(args?.where).map((id) => ({
            platform: "INSTAGRAM",
            platformPostId: `pp-${id}`,
          })),
        );
      }
      const ids = args?.where?.connectedAccountId?.in ?? [];
      const rows: ReturnType<typeof snapshotPost>[] = [];
      if (ids.includes("acc-A")) rows.push(snapshotPost("acc-A", 30));
      if (ids.includes("acc-B")) rows.push(snapshotPost("acc-B", 999));
      if (ids.includes("acc-P")) rows.push(snapshotPost("acc-P", 7));
      return Promise.resolve(rows);
    },
  );
});

describe("GET /api/dashboard — impersonation tenant scope (F1)", () => {
  it("EVERY aggregate is bounded to the bound org — counts, engagement, views, unique videos, earnings", async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();

    // Counts carry the scoped value (5), never the unscoped 50.
    expect(body.scheduledCount).toBe(5);
    expect(body.publishedToday).toBe(5);
    expect(body.publishedThisWeek).toBe(5);
    expect(body.failedTotal).toBe(5);

    // Engagement aggregate: ONLY acc-A (org A). acc-B's 9000 views never count.
    expect(body.totalViews).toBe(100);
    expect(body.totalLikes).toBe(10);
    expect(body.totalComments).toBe(1);

    // Per-platform views: only TIKTOK (acc-A). IG (acc-B) + YT (acc-P) excluded.
    expect(body.tiktokViews).toBe(100);
    expect(body.instagramViews).toBe(0);
    expect(body.youtubeViews).toBe(0);

    // Unique videos: 1 in-scope account (acc-A) → 0 grouped + 1 ungrouped.
    expect(body.totalPosted).toBe(1);
    expect(body.platformPostCount).toBe(1);

    // Earnings: only campA/acc-A's $30. B's $999 + personal $7 excluded.
    expect(body.totalEarnings).toBe(30);

    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("999");
    expect(serialized).not.toContain("9000");
    expect(serialized).not.toContain("Brand B Program");
  });

  it("recent posts are drawn only from in-scope campaigns (no foreign names/handles), scoped BEFORE take:10", async () => {
    const res = await GET(req());
    const body = await res.json();

    expect(body.recentPosts.map((p: { id: string }) => p.id)).toEqual(["sp-A"]);
    // The recent-posts query carried the campaignId filter (scoped pre-limit).
    const findManyArgs = mocks.prisma.scheduledPost.findMany.mock.calls[0][0];
    expect(findManyArgs.where.campaignId).toEqual({ in: ["campA"] });
    expect(findManyArgs.take).toBe(10);
  });

  it("the display campaign chips include ONLY the bound org's campaign (brandId stripped)", async () => {
    const res = await GET(req());
    const body = await res.json();

    expect(body.campaigns.map((c: { id: string }) => c.id)).toEqual(["campA"]);
    for (const c of body.campaigns) {
      expect(c).not.toHaveProperty("brandId");
      expect(c).not.toHaveProperty("masterCampaignId");
    }
    expect(JSON.stringify(body.campaigns)).not.toContain("u-campB");
  });

  it("every count/engagement query carried the tenant filter under impersonation", async () => {
    await GET(req());
    for (const [args] of mocks.prisma.scheduledPost.count.mock.calls) {
      expect(args.where.campaignId).toEqual({ in: ["campA"] });
    }
    // r4: the engagement aggregates now scope via a `connectedAccount.campaign`
    // RELATION predicate (read atomically), not a materialized `connectedAccount.id`
    // set. Prove it resolves to exactly the bound org's account (acc-A).
    for (const [args] of mocks.prisma.platformPost.aggregate.mock.calls) {
      expect(args.where.connectedAccount.campaign).toBeTruthy();
      expect(targetedAccountIds(args.where)).toEqual(["acc-A"]);
    }
    for (const [args] of mocks.prisma.platformPost.groupBy.mock.calls) {
      expect(args.where.connectedAccount.campaign).toBeTruthy();
      expect(targetedAccountIds(args.where)).toEqual(["acc-A"]);
    }
  });

  it("returns EMPTY chips + all-zero aggregates when NONE of the member's campaigns belong to the bound org", async () => {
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
    expect(body.totalViews).toBe(0);
    expect(body.totalPosted).toBe(0);
    // Empty scoped id set → `{ in: [] }` matches nothing.
    const countArgs = mocks.prisma.scheduledPost.count.mock.calls[0][0];
    expect(countArgs.where.campaignId).toEqual({ in: [] });
  });

  it("does NOT scope when not impersonating — a normal creator sees ALL data (byte-identical)", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });

    const res = await GET(req());
    const body = await res.json();

    // All three chips present (org-root filter is a no-op — none match).
    expect(body.campaigns.map((c: { id: string }) => c.id)).toEqual([
      "campA",
      "campB",
      "campPersonal",
    ]);
    // Full superset: unscoped counts (50), full engagement (all 3 accounts),
    // full earnings 30 + 999 + 7 = 1036.
    expect(body.scheduledCount).toBe(50);
    expect(body.totalViews).toBe(9170);
    expect(body.totalEarnings).toBe(1036);

    // NONE of the pre-scope / scope machinery ran off-impersonation.
    expect(mocks.prisma.connectedAccount.findMany).not.toHaveBeenCalled();
    const ranScopeResolver = mocks.prisma.campaign.findMany.mock.calls.some(
      ([args]) => args?.where?.id?.in,
    );
    expect(ranScopeResolver).toBe(false);
    // No count/aggregate query carried a scoping filter.
    for (const [args] of mocks.prisma.scheduledPost.count.mock.calls) {
      expect(args.where.campaignId).toBeUndefined();
    }
    for (const [args] of mocks.prisma.platformPost.aggregate.mock.calls) {
      // No account scope predicate off-impersonation (byte-identical self-session).
      expect(args.where.connectedAccount.campaign).toBeUndefined();
    }
  });

  it("binds the campaign-card, revenue, and account queries to the allowed id set at the Prisma where boundary (F3 query-time tenant binding)", async () => {
    await GET(req());

    type CampaignFindManyArgs = {
      where?: { userId?: string; id?: unknown };
      select?: Record<string, unknown>;
    };
    const campaignCalls = mocks.prisma.campaign.findMany.mock.calls.map(
      (call) => call[0] as CampaignFindManyArgs,
    );

    // Campaign-card query (select.connectedAccounts) carries where.id.in = allowed set.
    const cardArgs = campaignCalls.find(
      (a) => a?.select && "connectedAccounts" in a.select,
    );
    expect(cardArgs).toBeTruthy();
    expect(cardArgs!.where!.userId).toBe(MEMBER);
    expect(cardArgs!.where!.id).toEqual({ in: ["campA"] });

    // Revenue query (select.paymentPerVideo) carries where.id.in = allowed set.
    const revArgs = campaignCalls.find(
      (a) => a?.select && "paymentPerVideo" in a.select,
    );
    expect(revArgs).toBeTruthy();
    expect(revArgs!.where!.userId).toBe(MEMBER);
    expect(revArgs!.where!.id).toEqual({ in: ["campA"] });

    // r4: the per-account engagement scope is now a RELATION predicate on
    // `connectedAccount.campaign` embedded on each aggregate read (no separate
    // materialized account-id query — connectedAccount.findMany is no longer called
    // for scope resolution), so the account→campaign JOIN is atomic. Prove the
    // predicate resolves to exactly the bound org's account.
    expect(mocks.prisma.connectedAccount.findMany).not.toHaveBeenCalled();
    const aggArgs = mocks.prisma.platformPost.aggregate.mock.calls[0][0] as {
      where: { connectedAccount: { userId: string; campaign?: unknown } };
    };
    expect(aggArgs.where.connectedAccount.userId).toBe(MEMBER);
    expect(aggArgs.where.connectedAccount.campaign).toBeTruthy();
    expect(targetedAccountIds(aggArgs.where)).toEqual(["acc-A"]);
  });

  it("strips a recent-post target whose connected account was reassigned to another org (F2)", async () => {
    // An in-scope org-A post (campA) whose target points at acc-B — an account
    // that now lives on org B's campaign after a reassignment (PATCH
    // /api/accounts/[id]). The parent still passes the campaignId filter, but the
    // target's foreign connectedAccountId / platform / handle must NOT serialize.
    mocks.prisma.scheduledPost.findMany.mockImplementation(
      (args: {
        where?: { campaignId?: { in?: string[] } };
        include?: { targets?: { where?: { connectedAccount?: Parameters<typeof passesAccountScope>[0] } } };
      }) => {
        const ids = args?.where?.campaignId?.in;
        // r4: the recent-posts targets are filtered at the DB `where` boundary by
        // the account→campaign relation predicate — acc-B's CURRENT campaign (campB,
        // org B) fails it, so the reassigned target never loads. predicate absent
        // (regression) → passesAccountScope true → foreign survives → RED.
        const caWhere = args?.include?.targets?.where?.connectedAccount;
        const rawTargets = [
          {
            id: "t-reassigned",
            connectedAccountId: "acc-B",
            connectedAccount: {
              platform: "INSTAGRAM",
              username: "foreign-b-handle",
            },
          },
        ];
        const targets = rawTargets.filter((t) =>
          passesAccountScope(caWhere, ACCT_CAMPAIGN[t.connectedAccountId]),
        );
        const post = {
          id: "sp-A",
          campaignId: "campA",
          campaign: { id: "campA", name: "Brand A Program", color: "#111" },
          video: null,
          targets,
        };
        return Promise.resolve(ids && ids.includes("campA") ? [post] : []);
      },
    );

    const res = await GET(req());
    const body = await res.json();

    // The in-scope parent survives, but its foreign target is stripped.
    expect(body.recentPosts.map((p: { id: string }) => p.id)).toEqual(["sp-A"]);
    expect(body.recentPosts[0].targets).toEqual([]);
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("foreign-b-handle");
    expect(serialized).not.toContain("acc-B");
  });

  it("community View-as returns the creator's personal campaign (not zeros)", async () => {
    mocks.prisma.user.findUnique.mockImplementation(
      (args: { select?: Record<string, unknown> }) => {
        if (args?.select && "orgType" in args.select) {
          return Promise.resolve({ orgType: "COMMUNITY" });
        }
        return Promise.resolve({
          plan: "FREE",
          adminRole: null,
          dashboardRefreshCount: 0,
          dashboardRefreshDate: null,
        });
      },
    );

    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.campaigns.map((c: { id: string }) => c.id)).toEqual([
      "campA",
      "campPersonal",
    ]);
    expect(JSON.stringify(body.campaigns)).not.toContain("Brand B Program");

    const countArgs = mocks.prisma.scheduledPost.count.mock.calls[0][0];
    const inIds = countArgs.where.campaignId?.in ?? countArgs.where.OR?.[0]?.campaignId?.in;
    expect(inIds).toEqual(expect.arrayContaining(["campA", "campPersonal"]));
    expect(inIds).not.toContain("campB");
  });
});

/**
 * DISCLOSURE, not silent subtraction (owner, 2026-08-24).
 *
 * The tenant guard legitimately withholds another organisation's campaigns, so
 * an impersonated "Earnings" tile is genuinely smaller than the creator's own.
 * What is NOT acceptable is reporting the smaller number as if it were the
 * whole truth: *"Earnings $850"* where the creator sees $7,805 is the figure a
 * human reads before approving a payout. The payload therefore states how many
 * campaigns were withheld, and the client renders it.
 */
describe("GET /api/dashboard — hiddenCampaignCount discloses what the scope withheld", () => {
  it("counts the campaigns withheld from the totals under View-as", async () => {
    const body = await (await GET(req())).json();

    // M owns four campaigns and the bound org controls exactly one (campA).
    // campB (another org), campDangling (unresolvable master) and campPersonal
    // (personal rows are admitted only under a COMMUNITY-typed bound org, and
    // this harness's default org row carries no orgType, so brand rules apply)
    // are all withheld — and the payload SAYS SO instead of just shrinking.
    expect(body.hiddenCampaignCount).toBe(3);
  });

  it("shrinks as the bound org controls more: a COMMUNITY scope also admits the personal campaign", async () => {
    // Same four campaigns, one more admitted, so one fewer disclosed. This
    // pins that the number tracks the ACTUAL scope rather than a constant.
    mocks.prisma.user.findUnique.mockImplementation(
      (args: { select?: Record<string, unknown> }) =>
        Promise.resolve(
          args?.select && "orgType" in args.select
            ? { orgType: "COMMUNITY" }
            : {
                plan: "FREE",
                adminRole: null,
                dashboardRefreshCount: 0,
                dashboardRefreshDate: null,
              },
        ),
    );

    const body = await (await GET(req())).json();

    expect(body.hiddenCampaignCount).toBe(2);
  });

  it("is 0 for a normal self-session — nothing is withheld, so nothing is claimed", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });

    const body = await (await GET(req())).json();

    expect(body.hiddenCampaignCount).toBe(0);
  });
});

/**
 * The scope's campaignless answer must reach the client, because the two scopes
 * withhold DIFFERENT things and the disclosure has to name the right one
 * (owner, 2026-08-24: *"For BrandView they can only see the brand metrics of
 * the creator but for a community they should be able to see everything"*).
 * `hiddenCampaignCount` alone cannot carry it: a brand also hides the creator's
 * CAMPAIGNLESS posts, which belong to no campaign and so are counted nowhere.
 */
describe("GET /api/dashboard — scopeAdmitsPersonalRows tells the client WHICH scope it is in", () => {
  it("is false under a BRAND-typed bound org", async () => {
    const body = await (await GET(req())).json();

    // The harness's default org row carries no orgType, so brand rules apply.
    expect(body.scopeAdmitsPersonalRows).toBe(false);
  });

  it("is true under a COMMUNITY-typed bound org", async () => {
    mocks.prisma.user.findUnique.mockImplementation(
      (args: { select?: Record<string, unknown> }) =>
        Promise.resolve(
          args?.select && "orgType" in args.select
            ? { orgType: "COMMUNITY" }
            : {
                plan: "FREE",
                adminRole: null,
                dashboardRefreshCount: 0,
                dashboardRefreshDate: null,
              },
        ),
    );

    const body = await (await GET(req())).json();

    expect(body.scopeAdmitsPersonalRows).toBe(true);
  });

  it("is absent for a normal self-session — no scope, so no claim either way", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });

    const body = await (await GET(req())).json();

    expect(body.scopeAdmitsPersonalRows).toBeUndefined();
  });
});
