/**
 * lib/admin/costs-per-user.ts — the per-user cost dashboard aggregator.
 * Prisma is mocked (bulk groupBy/findMany calls, no N+1); `effectivePlan` and
 * `monthlyRevenueForSubscription` run for REAL so tier/margin math is
 * genuinely exercised, not stubbed away.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    postTarget: { findMany: vi.fn() },
    usageMonthly: { groupBy: vi.fn(), findMany: vi.fn() },
    scheduledPost: { groupBy: vi.fn() },
    video: { groupBy: vi.fn() },
    user: { findMany: vi.fn() },
    brandMembership: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import {
  getCostsPerUser,
  isValidMonthParam,
  monthParamToDate,
} from "@/lib/admin/costs-per-user";

const CURRENT_MONTH = (() => {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
})();

function resetAllMocks() {
  mocks.prisma.postTarget.findMany.mockReset().mockResolvedValue([]);
  mocks.prisma.usageMonthly.groupBy.mockReset().mockResolvedValue([]);
  mocks.prisma.usageMonthly.findMany.mockReset().mockResolvedValue([]);
  mocks.prisma.scheduledPost.groupBy.mockReset().mockResolvedValue([]);
  mocks.prisma.video.groupBy.mockReset().mockResolvedValue([]);
  mocks.prisma.user.findMany.mockReset().mockResolvedValue([]);
  mocks.prisma.brandMembership.findMany.mockReset().mockResolvedValue([]);
}

/** A BrandMembership row shaped as the aggregator selects it. */
function membership(creatorId: string, brandName: string, orgType: "COMMUNITY" | "BRAND" = "COMMUNITY") {
  return { creatorId, brand: { brandName, name: null, email: `${brandName}@org.test`, orgType } };
}

beforeEach(() => {
  resetAllMocks();
});

// ─── isValidMonthParam / monthParamToDate ──────────────────────────────────

describe("isValidMonthParam", () => {
  it("accepts a well-formed YYYY-MM", () => {
    expect(isValidMonthParam("2026-07")).toBe(true);
    expect(isValidMonthParam("2026-01")).toBe(true);
    expect(isValidMonthParam("2026-12")).toBe(true);
  });

  it("rejects month 00 and month 13 (out-of-range)", () => {
    expect(isValidMonthParam("2026-00")).toBe(false);
    expect(isValidMonthParam("2026-13")).toBe(false);
  });

  it("rejects malformed separators/lengths", () => {
    expect(isValidMonthParam("2026/07")).toBe(false);
    expect(isValidMonthParam("2026-7")).toBe(false);
    expect(isValidMonthParam("26-07")).toBe(false);
    expect(isValidMonthParam("2026-07-01")).toBe(false);
  });

  it("rejects garbage / injection-shaped input without throwing", () => {
    expect(isValidMonthParam("")).toBe(false);
    expect(isValidMonthParam("'; DROP TABLE users; --")).toBe(false);
    expect(isValidMonthParam("2026-07\n")).toBe(false);
  });

  it("rejects a sentinel out-of-bounds year", () => {
    expect(isValidMonthParam("0000-01")).toBe(false);
    expect(isValidMonthParam("9999-12")).toBe(false);
  });
});

describe("monthParamToDate", () => {
  it("converts a validated month to first-of-month UTC", () => {
    expect(monthParamToDate("2026-07").toISOString()).toBe("2026-07-01T00:00:00.000Z");
  });
});

// ─── getCostsPerUser ────────────────────────────────────────────────────────

const CANDIDATE_SELECT_FIELDS = {
  trialEndsAt: null,
  stripeSubscriptionId: null,
  stripePriceId: null,
  trialDecisionMade: true,
};

describe("getCostsPerUser", () => {
  it("an unknown/empty month (no candidates anywhere) returns an EMPTY row set, not a 500/throw", async () => {
    const result = await getCostsPerUser({ month: "2019-01", page: 1, limit: 20 });
    expect(result.rows).toEqual([]);
    expect(result.totalUsers).toBe(0);
    expect(result.totalsCents).toBe(0);
    expect(result.unallocatedCents).toBe(5000);
    expect(result.byCategory).toEqual({ usageCents: 0, storageCents: 0, pfmCents: 0 });
  });

  it("a REAL PRO subscriber (sub_ id, no active trial) with zero usage/posts/storage IS included (revenue-only row)", async () => {
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      {
        id: "u-paying", name: "Payer", email: "payer@x.com", plan: "PRO",
        trialEndsAt: null, stripeSubscriptionId: "sub_real", stripePriceId: null,
        trialDecisionMade: true, role: "CREATOR", adminRole: "USER",
      },
    ]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].userId).toBe("u-paying");
    // ⚠️ INVERTED (owner, 2026-08-08), NOT DELETED. This used to assert 12900 —
    // the V2 PRO list price — for a row with no price id and no recorded
    // amount. V2 pricing is not live, so this row is a pre-V2 LEGACY
    // subscriber and books the legacy plan price instead.
    expect(result.rows[0].currentMrrCents).toBe(4900);
    expect(result.rows[0].currentMrrCents).not.toBe(12900);
    expect(result.rows[0].mrrBasis).toBe("subscription");
    expect(result.rows[0].estCostCents).toBe(0);
    // MARGIN FOLLOWS THE CORRECTED REVENUE — margin = mrr - estCost.
    expect(result.rows[0].marginCents).toBe(4900);
    // ...and it is a KNOWN price, so it no longer reads as an estimate.
    expect(result.rows[0].mrrQuality).toBe("legacy-price");
  });

  // ═══ GRANDFATHERED SUBSCRIBERS (owner report, 2026-08) ═════════════════════
  // The reported defect: admin showed legacy creators as plan MAX / $349.00
  // revenue against a ~$345 cost, i.e. a few dollars of margin. They are on a
  // retired early-bird price, so both the revenue AND the margin were wrong.
  // Spec P4 ("No migration of existing users") makes this permanent, not
  // transitional — these rows never move onto a current price.
  describe("legacy/grandfathered pricing", () => {
    function legacyMaxUser(over: Record<string, unknown> = {}) {
      return {
        id: "u-legacy", name: "Legacy Max", email: "legacy@x.com", plan: "MAX",
        trialEndsAt: null, stripeSubscriptionId: "sub_real",
        // A RETIRED price id: non-null, and matches none of the six current ids.
        stripePriceId: "price_retired_earlybird_max",
        stripePriceAmountCents: null, stripePriceInterval: null,
        trialDecisionMade: true, role: "CREATOR", adminRole: "USER",
        ...over,
      };
    }

    // ⚠️ INVERTED (owner directive, 2026-08-08) — NOT DELETED.
    // Round 1 asserted 34900 + "list-price-estimate": the right LABEL on the
    // wrong NUMBER. The V2 list prices are not live, so a retired-price MAX row
    // is a legacy subscriber at the owner-set $49, and both the revenue AND the
    // margin it feeds move with it. The provenance claim survives, inverted:
    // the figure must NOT read as a list-price estimate any more.
    it("with NO recorded amount, a retired price id is priced at the LEGACY plan price, not at V2 list", async () => {
      mocks.prisma.user.findMany.mockResolvedValueOnce([legacyMaxUser()]);
      const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
      expect(result.rows[0].currentMrrCents).toBe(4900);
      // The absurd margin from the owner's screenshot: $349 revenue against a
      // ~$345 cost. That number must never come back.
      expect(result.rows[0].currentMrrCents).not.toBe(34900);
      expect(result.rows[0].mrrQuality).toBe("legacy-price");
      expect(result.rows[0].mrrQuality).not.toBe("list-price-estimate");
      expect(result.rows[0].mrrBasis).toBe("subscription");
    });

    it("with the REAL billed amount recorded, revenue AND margin follow what they actually pay", async () => {
      mocks.prisma.user.findMany.mockResolvedValueOnce([
        legacyMaxUser({ stripePriceAmountCents: 4900, stripePriceInterval: "month" }),
      ]);
      const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
      // $49/mo, NOT the $349 MAX list price.
      expect(result.rows[0].currentMrrCents).toBe(4900);
      expect(result.rows[0].mrrQuality).toBe("billed-exact");
      // MARGIN FOLLOWS. A corrected revenue with a stale margin is still wrong:
      // margin = mrr - estCost, and estCost is 0 here, so it must be 4900.
      expect(result.rows[0].marginCents).toBe(4900);
      expect(result.rows[0].marginCents).not.toBe(34900);
    });

    // ⚠️ INVERTED (owner directive, 2026-08-08) — NOT DELETED. The retired-price
    // row is no longer an ESTIMATE, so `estimatedRevenueCount` must stop
    // counting it; the aggregate still has to disclose that the row's revenue
    // is a cohort default and not its own billed amount, which is what
    // `legacyPricedCount` now carries. Dropping the disclosure entirely would
    // be the regression this test exists to prevent.
    it("the TIER AVERAGE discloses how many rows are legacy-priced vs genuinely estimated", async () => {
      mocks.prisma.user.findMany.mockResolvedValueOnce([
        legacyMaxUser(),
        legacyMaxUser({
          id: "u-known", email: "known@x.com",
          stripePriceAmountCents: 4900, stripePriceInterval: "month",
        }),
      ]);
      const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
      expect(result.tierAverages.MAX.count).toBe(2);
      // Neither row is a GUESS any more: one is legacy-priced, one is billed.
      expect(result.tierAverages.MAX.estimatedRevenueCount).toBe(0);
      expect(result.tierAverages.MAX.legacyPricedCount).toBe(1);
    });


    it("a row with NO revenue is never labelled an estimate (nothing to qualify)", async () => {
      mocks.prisma.scheduledPost.groupBy.mockResolvedValueOnce([
        { userId: "u-granted", _count: { _all: 1 } },
      ]);
      mocks.prisma.user.findMany.mockResolvedValueOnce([
        legacyMaxUser({ id: "u-granted", email: "granted@x.com", stripeSubscriptionId: null }),
      ]);
      const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
      expect(result.rows[0].currentMrrCents).toBe(0);
      expect(result.rows[0].mrrQuality).toBe("unavailable");
    });

    it("SELECTS the amount columns — a missing select would silently re-introduce the bug", async () => {
      // The regression is invisible in output: if the query stops selecting
      // these, every row reads `undefined` and falls back to list price with an
      // "estimate" badge that looks plausible. Pin the SELECT itself.
      mocks.prisma.user.findMany.mockResolvedValueOnce([legacyMaxUser()]);
      await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
      const select = mocks.prisma.user.findMany.mock.calls[0][0].select;
      expect(select.stripePriceAmountCents).toBe(true);
      expect(select.stripePriceInterval).toBe(true);
      // createdAt is the "subscriber since" evidence. It is inert TODAY (V2
      // pricing is not live, so every Pro/Max row is legacy regardless) and
      // becomes load-bearing the moment V2_LIST_PRICING_LIVE_AT is set — which
      // is exactly when a silently-dropped select would be hardest to notice.
      expect(select.createdAt).toBe(true);
    });
  });

  it("S1: a PRO user WITHOUT a real Stripe sub (plan-granted, null sub) shows $0 MRR labeled 'granted', tier still displayed — never phantom revenue", async () => {
    // A revenue-only row still needs SOMETHING to keep it in the table; a
    // granted PRO with a post this month survives the zero-everything filter.
    mocks.prisma.scheduledPost.groupBy.mockResolvedValueOnce([{ userId: "u-granted", _count: { _all: 1 } }]);
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      {
        id: "u-granted", name: "Granted", email: "granted@x.com", plan: "PRO",
        trialEndsAt: null, stripeSubscriptionId: null, stripePriceId: null,
        trialDecisionMade: true, role: "CREATOR", adminRole: "USER",
      },
    ]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    expect(result.rows[0].currentTier).toBe("PRO"); // tier shown
    expect(result.rows[0].currentMrrCents).toBe(0); // but NOT counted as revenue
    expect(result.rows[0].mrrBasis).toBe("granted");
  });

  it("S1: an admin-override sentinel sub (non-'sub_') is a grant, not revenue → $0 MRR labeled 'granted'", async () => {
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      {
        id: "u-override", name: "Comp", email: "comp@x.com", plan: "MAX",
        trialEndsAt: null, stripeSubscriptionId: "admin-override", stripePriceId: null,
        trialDecisionMade: true, role: "CREATOR", adminRole: "USER",
      },
    ]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    expect(result.rows[0].currentTier).toBe("MAX");
    expect(result.rows[0].currentMrrCents).toBe(0);
    expect(result.rows[0].mrrBasis).toBe("granted");
  });

  it("S1: an ACTIVE-trial MAX user (no real sub) shows $0 MRR labeled 'trial' — the phantom-$99 bug is gone", async () => {
    const future = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      {
        id: "u-trial", name: "Trialer", email: "trial@x.com", plan: "MAX",
        trialEndsAt: future, stripeSubscriptionId: null, stripePriceId: null,
        trialDecisionMade: false, role: "CREATOR", adminRole: "USER",
      },
    ]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    expect(result.rows[0].currentTier).toBe("MAX"); // active trial resolves to MAX
    expect(result.rows[0].currentMrrCents).toBe(0); // ...but books ZERO revenue
    expect(result.rows[0].mrrBasis).toBe("trial");
    expect(result.rows[0].marginCents).toBe(0);
  });

  it("S1: a STRIPE-NATIVE active trial (real sub_ id AND active trial) shows $0 MRR labeled 'trial', NOT 'granted'", async () => {
    // Regression for the codex re-gate finding: a Stripe-native trial already
    // carries a "sub_" id, so hasRealSub is true — but the trial is still active,
    // so it is not yet revenue (admin MRR excludes active trials via
    // trialEndsAt > now). The label must be "trial", not "granted": guarding the
    // trial branch on !hasRealSub mislabeled these users.
    const future = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      {
        id: "u-strial", name: "StripeTrialer", email: "strial@x.com", plan: "MAX",
        trialEndsAt: future, stripeSubscriptionId: "sub_trialing", stripePriceId: null,
        trialDecisionMade: false, role: "CREATOR", adminRole: "USER",
      },
    ]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    expect(result.rows[0].currentTier).toBe("MAX");
    expect(result.rows[0].currentMrrCents).toBe(0); // active trial → not yet revenue
    expect(result.rows[0].mrrBasis).toBe("trial");
  });

  it("S1: a real MAX subscriber whose trial ALSO ended is counted (real sub wins over the expired trial window)", async () => {
    const past = new Date(Date.now() - 24 * 60 * 60 * 1000);
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      {
        id: "u-max", name: "Max Sub", email: "max@x.com", plan: "MAX",
        trialEndsAt: past, stripeSubscriptionId: "sub_maxreal", stripePriceId: null,
        trialDecisionMade: true, role: "CREATOR", adminRole: "USER",
      },
    ]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    // $49 LEGACY plan price, not the $349 V2 list price (owner, 2026-08-08):
    // no recorded amount and no current price id ⇒ pre-V2 subscriber. The claim
    // this test makes is about INCLUSION ("is counted"), which is unchanged.
    expect(result.rows[0].currentMrrCents).toBe(4900);
    expect(result.rows[0].mrrBasis).toBe("subscription");
  });

  it("S1 parity: a canceled-but-paid-through sub (real sub_, plan MAX, trial ended) is counted EXACTLY as the admin MRR query counts it", async () => {
    // The admin MRR query (app/api/admin/route.ts) counts revenue when:
    //   plan ∈ {PRO,MAX} AND stripeSubscriptionId LIKE 'sub_%' AND (trialEndsAt IS NULL OR <= now)
    // A cancel-at-period-end sub still satisfies all three (planExpiresAt is set
    // but never consulted), so the dashboard MUST also count it. ONE shared
    // fixture, asserted against BOTH the admin predicate and the aggregator.
    const now = Date.now();
    const shared = {
      id: "u-cxl", name: "Cancelled", email: "cxl@x.com", plan: "MAX",
      trialEndsAt: null as Date | null, stripeSubscriptionId: "sub_cxl", stripePriceId: null,
      trialDecisionMade: true, role: "CREATOR", adminRole: "USER",
      // planExpiresAt in the future — canceled but paid through. Not read by
      // either the admin query or the aggregator; present to make the case real.
      planExpiresAt: new Date(now + 10 * 24 * 60 * 60 * 1000),
    };
    // Admin-query predicate, replicated exactly (plan ∈ {PRO,MAX} AND sub_ AND
    // not in an active trial):
    const plan: string = shared.plan;
    const adminCountsAsRevenue =
      (plan === "PRO" || plan === "MAX") &&
      shared.stripeSubscriptionId.startsWith("sub_") &&
      (shared.trialEndsAt === null || shared.trialEndsAt.getTime() <= now);
    expect(adminCountsAsRevenue).toBe(true);

    mocks.prisma.user.findMany.mockResolvedValueOnce([shared]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    // Counted, just like admin — at the LEGACY plan price, because the shared
    // fixture has no recorded amount and no current price id.
    expect(result.rows[0].currentMrrCents).toBe(4900);
    expect(result.rows[0].mrrBasis).toBe("subscription");
  });

  it("a FREE user with zero usage/posts/storage/revenue is DROPPED entirely (not padded into the table)", async () => {
    // Free user surfaces only via usage/posts/storage candidate sources —
    // none present here, and candidatePayingUsers excludes FREE (no paid
    // plan tier, no stripeSubscriptionId) — so this user never becomes a
    // candidate at all. Assert the empty result.
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    expect(result.rows).toEqual([]);
  });

  it("a FREE user who DID post this month is included via the posts candidate source with 0 revenue/cost", async () => {
    mocks.prisma.scheduledPost.groupBy.mockResolvedValueOnce([
      { userId: "u-free-poster", _count: { _all: 3 } },
    ]);
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      { id: "u-free-poster", name: "Free Poster", email: "free@x.com", plan: "FREE", ...CANDIDATE_SELECT_FIELDS },
    ]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].posts).toEqual({ qty: 3, quality: "derived-retained-data" });
    expect(result.rows[0].currentMrrCents).toBe(0);
  });

  it("cross-user isolation: user A's usage/posts/storage never leak into user B's row", async () => {
    mocks.prisma.scheduledPost.groupBy.mockResolvedValueOnce([
      { userId: "u-a", _count: { _all: 5 } },
      { userId: "u-b", _count: { _all: 9 } },
    ]);
    mocks.prisma.usageMonthly.groupBy.mockResolvedValueOnce([{ userId: "u-a" }]);
    mocks.prisma.usageMonthly.findMany.mockResolvedValueOnce([
      { userId: "u-a", provider: "openai", operation: "chat", model: "gpt-4o-mini", unit: "input_token", quantity: BigInt(1000) },
    ]);
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      { id: "u-a", name: "A", email: "a@x.com", plan: "FREE", ...CANDIDATE_SELECT_FIELDS },
      { id: "u-b", name: "B", email: "b@x.com", plan: "FREE", ...CANDIDATE_SELECT_FIELDS },
    ]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    const rowA = result.rows.find((r) => r.userId === "u-a")!;
    const rowB = result.rows.find((r) => r.userId === "u-b")!;
    expect(rowA.usage).toHaveLength(1);
    expect(rowA.posts.qty).toBe(5);
    expect(rowB.usage).toHaveLength(0); // B never sees A's usage rows
    expect(rowB.posts.qty).toBe(9);
  });

  it("BigInt quantity/bytes are serialized as decimal STRINGS on the row, never raw bigint (JSON.stringify safety)", async () => {
    mocks.prisma.usageMonthly.groupBy.mockResolvedValueOnce([{ userId: "u-a" }]);
    const huge = BigInt("9007199254740993");
    mocks.prisma.usageMonthly.findMany.mockResolvedValueOnce([
      { userId: "u-a", provider: "openai", operation: "chat", model: "gpt-4o-mini", unit: "input_token", quantity: huge },
    ]);
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      { id: "u-a", name: "A", email: "a@x.com", plan: "FREE", ...CANDIDATE_SELECT_FIELDS },
    ]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    expect(typeof result.rows[0].usage[0].quantity).toBe("string");
    expect(result.rows[0].usage[0].quantity).toBe("9007199254740993");
    // The whole payload must survive JSON.stringify without throwing.
    expect(() => JSON.stringify(result)).not.toThrow();
  });

  it("storage is populated ONLY for the current month (live snapshot), 'unavailable' quality for a past month", async () => {
    mocks.prisma.video.groupBy.mockResolvedValueOnce([
      { userId: "u-a", _sum: { sizeBytes: BigInt(5_000_000) } },
    ]);
    mocks.prisma.scheduledPost.groupBy.mockResolvedValueOnce([{ userId: "u-a", _count: { _all: 1 } }]);
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      { id: "u-a", name: "A", email: "a@x.com", plan: "FREE", ...CANDIDATE_SELECT_FIELDS },
    ]);
    const currentResult = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    expect(currentResult.rows[0].storage.quality).toBe("snapshot-estimate");
    expect(currentResult.rows[0].storage.bytes).toBe("5000000");

    resetAllMocks();
    mocks.prisma.scheduledPost.groupBy.mockResolvedValueOnce([{ userId: "u-a", _count: { _all: 1 } }]);
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      { id: "u-a", name: "A", email: "a@x.com", plan: "FREE", ...CANDIDATE_SELECT_FIELDS },
    ]);
    const pastResult = await getCostsPerUser({ month: "2026-01", page: 1, limit: 20 });
    expect(pastResult.rows[0].storage.quality).toBe("unavailable");
    expect(pastResult.rows[0].storage.bytes).toBe("0");
    // video.groupBy must NOT even be queried for a past month (no wasted query).
    expect(mocks.prisma.video.groupBy).not.toHaveBeenCalled();
  });

  it("PFM allocation is joined per-user and folds into estCostCents/marginCents", async () => {
    mocks.prisma.postTarget.findMany.mockResolvedValueOnce([
      { scheduledPost: { userId: "u-a" } },
      { scheduledPost: { userId: "u-a" } },
      { scheduledPost: { userId: "u-b" } },
    ]);
    mocks.prisma.scheduledPost.groupBy.mockResolvedValueOnce([
      { userId: "u-a", _count: { _all: 2 } },
      { userId: "u-b", _count: { _all: 1 } },
    ]);
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      { id: "u-a", name: "A", email: "a@x.com", plan: "FREE", ...CANDIDATE_SELECT_FIELDS },
      { id: "u-b", name: "B", email: "b@x.com", plan: "FREE", ...CANDIDATE_SELECT_FIELDS },
    ]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    // 2:1 split of 5000 -> 3333/1667 (largest remainder).
    const rowA = result.rows.find((r) => r.userId === "u-a")!;
    const rowB = result.rows.find((r) => r.userId === "u-b")!;
    expect(rowA.estCostCents + rowB.estCostCents).toBe(5000);
    expect(result.byCategory.pfmCents).toBe(5000);
    expect(result.unallocatedCents).toBe(0);
    expect(rowA.marginCents).toBe(rowA.currentMrrCents - rowA.estCostCents);
  });

  it("PFM invariant: a target owned ONLY by an excluded admin-role owner (no surviving row) folds its $50 share back into unallocatedCents (byCategory.pfmCents + unallocatedCents === 5000)", async () => {
    // Reproduces the confirmed defect: countPfmAcceptedTargetsByUser is not
    // creator-scoped, so allocatePfmFlatFee hands the whole $50 to u-admin, but
    // u-admin is never a reported candidate (adminRole ADMIN is filtered out of
    // candidatePayingUsers AND it has no usage/posts/storage to surface it via
    // fetchUserIdentities). Before the fix the share vanished:
    // byCategory.pfmCents === 0 AND unallocatedCents === 0 (sum 0, not 5000).
    mocks.prisma.postTarget.findMany.mockResolvedValueOnce([
      { scheduledPost: { userId: "u-admin" } },
    ]);
    // No scheduledPost / usage / storage / paying candidate anywhere → no rows.
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    expect(result.rows).toEqual([]);
    expect(result.byCategory.pfmCents).toBe(0);
    expect(result.unallocatedCents).toBe(5000);
    expect(result.byCategory.pfmCents + result.unallocatedCents).toBe(5000);
  });

  it("PFM invariant: a mix of one surviving creator + one excluded owner keeps Σ pfmCents + unallocatedCents === 5000 (excluded owner's 2500 folded back, surviving creator keeps only its own 2500)", async () => {
    // u-a (a real creator, surfaced via a post this month) and u-admin (excluded)
    // each own exactly one PFM target → 2500/2500 even split. Only u-a's 2500
    // may appear in byCategory.pfmCents; u-admin's 2500 folds into unallocated.
    mocks.prisma.postTarget.findMany.mockResolvedValueOnce([
      { scheduledPost: { userId: "u-a" } },
      { scheduledPost: { userId: "u-admin" } },
    ]);
    mocks.prisma.scheduledPost.groupBy.mockResolvedValueOnce([
      { userId: "u-a", _count: { _all: 1 } },
    ]);
    // 1st user.findMany = candidatePayingUsers (none), 2nd = fetchUserIdentities([u-a]).
    mocks.prisma.user.findMany
      .mockReset()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: "u-a", name: "A", email: "a@x.com", plan: "FREE", ...CANDIDATE_SELECT_FIELDS },
      ])
      .mockResolvedValue([]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].userId).toBe("u-a");
    expect(result.rows[0].estCostCents).toBe(2500); // only its OWN share
    expect(result.byCategory.pfmCents).toBe(2500);
    expect(result.unallocatedCents).toBe(2500); // u-admin's share folded back
    expect(result.byCategory.pfmCents + result.unallocatedCents).toBe(5000);
  });

  it("S4: an estimated usage quantity (estimatedQty=true) is labeled 'metered-estimate', an exact one stays 'metered'", async () => {
    mocks.prisma.usageMonthly.groupBy.mockResolvedValueOnce([{ userId: "u-a" }]);
    mocks.prisma.usageMonthly.findMany.mockResolvedValueOnce([
      { userId: "u-a", provider: "groq", operation: "chat", model: "llama-3.3-70b-versatile", unit: "input_token", quantity: BigInt(500), estimatedQty: true },
      { userId: "u-a", provider: "openai", operation: "chat", model: "gpt-4o-mini", unit: "output_token", quantity: BigInt(200), estimatedQty: false },
    ]);
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      { id: "u-a", name: "A", email: "a@x.com", plan: "FREE", ...CANDIDATE_SELECT_FIELDS },
    ]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    const usage = result.rows[0].usage;
    const groqEntry = usage.find((u) => u.provider === "groq")!;
    const openaiEntry = usage.find((u) => u.provider === "openai")!;
    expect(groqEntry.quality).toBe("metered-estimate");
    expect(openaiEntry.quality).toBe("metered");
  });

  it("S5: a PFM-ONLY creator (owns a PFM target this month, but no post/usage/storage this month) gets their OWN row with their $50 allocation — not folded into unallocated", async () => {
    // The PFM target's ScheduledPost was created in an EARLIER month, so this
    // creator never surfaces via usersWithPosts. Before the fix they were absent
    // from the candidate union and their whole $50 folded into unallocatedCents.
    mocks.prisma.postTarget.findMany.mockResolvedValueOnce([
      { scheduledPost: { userId: "u-pfmonly" } },
    ]);
    mocks.prisma.scheduledPost.groupBy.mockResolvedValueOnce([]); // no posts THIS month
    // 1st user.findMany = candidatePayingUsers (none); 2nd = fetchUserIdentities([u-pfmonly]).
    mocks.prisma.user.findMany
      .mockReset()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: "u-pfmonly", name: "PFM Only", email: "pfm@x.com", plan: "FREE", ...CANDIDATE_SELECT_FIELDS },
      ])
      .mockResolvedValue([]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].userId).toBe("u-pfmonly");
    expect(result.rows[0].estCostCents).toBe(5000); // whole flat fee, only owner
    expect(result.byCategory.pfmCents).toBe(5000);
    expect(result.unallocatedCents).toBe(0);
    expect(result.byCategory.pfmCents + result.unallocatedCents).toBe(5000);
  });

  it("S5: fetchUserIdentities is queried WITH the PFM owner id in its `in` set (owner is added to the candidate union)", async () => {
    mocks.prisma.postTarget.findMany.mockResolvedValueOnce([
      { scheduledPost: { userId: "u-pfmonly" } },
    ]);
    mocks.prisma.user.findMany
      .mockReset()
      .mockResolvedValueOnce([]) // candidatePayingUsers
      .mockResolvedValueOnce([]) // fetchUserIdentities (return nothing — just inspect the call)
      .mockResolvedValue([]);
    await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    const identityCall = mocks.prisma.user.findMany.mock.calls[1]?.[0];
    expect(identityCall?.where?.id?.in).toContain("u-pfmonly");
  });

  it("zero-PFM-target month: whole $50 is unallocated, no row gets a PFM component", async () => {
    mocks.prisma.scheduledPost.groupBy.mockResolvedValueOnce([{ userId: "u-a", _count: { _all: 1 } }]);
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      { id: "u-a", name: "A", email: "a@x.com", plan: "FREE", ...CANDIDATE_SELECT_FIELDS },
    ]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    expect(result.rows[0].estCostCents).toBe(0);
    expect(result.unallocatedCents).toBe(5000);
    expect(result.byCategory.pfmCents).toBe(0);
  });

  it("trial classification: an ACTIVE trial with plan=MAX resolves currentTier via the REAL effectivePlan (not the raw column)", async () => {
    const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      {
        id: "u-trial",
        name: "Trialer",
        email: "trial@x.com",
        plan: "MAX",
        trialEndsAt: future,
        stripeSubscriptionId: null,
        stripePriceId: null,
        trialDecisionMade: false,
        role: "CREATOR",
        adminRole: "USER",
      },
    ]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    expect(result.rows[0].currentTier).toBe("MAX"); // active trial -> MAX
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "trial classification: a
  // LAPSED, undecided trial with plan=MAX resolves to FREE (never keeps free
  // MAX access)", which asserted that a past `trialEndsAt` alone drops the
  // admin tool's tier column to FREE. Owner ruling: the trial ends on 5
  // posted videos, not a date. `getCostsPerUser` calls `effectivePlan` with an
  // inline 4-field object it builds itself (no post count reaches it here), so
  // a past date now resolves NOTHING — the tier column stays MAX. The original
  // protection ("never keeps free MAX access") survives via `mrrBasis`, not
  // `currentTier`: the row is explicitly labeled "granted" ($0 MRR, not real
  // revenue) rather than silently booked as a paying MAX subscriber.
  it("trial classification: a LAPSED, undecided trial with plan=MAX keeps MAX as its tier, but books $0 MRR labeled 'granted' (never phantom revenue)", async () => {
    // A lapsed trial with zero revenue/usage/storage also has zero posts
    // would be dropped entirely ("zero-usage users included only when they
    // have revenue") — give it a post this month so the row survives and the
    // tier/revenue resolution is actually observable.
    const past = new Date(Date.now() - 24 * 60 * 60 * 1000);
    mocks.prisma.scheduledPost.groupBy.mockResolvedValueOnce([{ userId: "u-lapsed", _count: { _all: 1 } }]);
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      {
        id: "u-lapsed",
        name: "Lapsed",
        email: "lapsed@x.com",
        plan: "MAX",
        trialEndsAt: past,
        stripeSubscriptionId: null,
        stripePriceId: null,
        trialDecisionMade: false,
        role: "CREATOR",
        adminRole: "USER",
      },
    ]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    expect(result.rows[0].currentTier).toBe("MAX");
    expect(result.rows[0].currentMrrCents).toBe(0);
    expect(result.rows[0].mrrBasis).toBe("granted");
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "a lapsed trial with NO
  // revenue/posts/storage/usage is dropped entirely (not padded as a $0
  // row)", which asserted a past `trialEndsAt` alone demotes this MAX row to
  // FREE, making it a zero-activity FREE user the "nothing to show" filter
  // drops. Owner ruling: the trial ends on 5 posted videos, not a date — with
  // no post count reaching `effectivePlan` here, the tier stays MAX, which
  // trips `paidTierShown` and `showAsTierRow` (mrrBasis "granted"), so the row
  // is now KEPT instead of dropped — the admin tool must show a $0
  // "granted"-MAX user, not silently hide them, exactly as it already does for
  // an operator comp.
  it("a MAX row with a past trialEndsAt and no revenue/posts/storage/usage is KEPT as a $0 'granted' row, not dropped", async () => {
    const past = new Date(Date.now() - 24 * 60 * 60 * 1000);
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      {
        id: "u-lapsed-empty",
        name: "Lapsed Empty",
        email: "lapsed-empty@x.com",
        plan: "MAX",
        trialEndsAt: past,
        stripeSubscriptionId: null,
        stripePriceId: null,
        trialDecisionMade: false,
        role: "CREATOR",
        adminRole: "USER",
      },
    ]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].currentTier).toBe("MAX");
    expect(result.rows[0].currentMrrCents).toBe(0);
    expect(result.rows[0].mrrBasis).toBe("granted");
  });

  it("pagination: totals (totalUsers, byCategory, totalsCents, unallocatedCents) are computed over the FULL result set, not just the returned page", async () => {
    mocks.prisma.scheduledPost.groupBy.mockResolvedValueOnce(
      Array.from({ length: 5 }, (_, i) => ({ userId: `u-${i}`, _count: { _all: 1 } })),
    );
    mocks.prisma.user.findMany.mockResolvedValueOnce(
      Array.from({ length: 5 }, (_, i) => ({
        id: `u-${i}`, name: `User ${i}`, email: `u${i}@x.com`, plan: "FREE", ...CANDIDATE_SELECT_FIELDS,
      })),
    );
    const page1 = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 2 });
    expect(page1.rows).toHaveLength(2);
    expect(page1.totalUsers).toBe(5); // full-set count, not page size
  });

  it("page 2 returns the NEXT slice, not a repeat of page 1 (sorted stably)", async () => {
    mocks.prisma.scheduledPost.groupBy.mockResolvedValueOnce(
      Array.from({ length: 3 }, (_, i) => ({ userId: `u-${i}`, _count: { _all: 1 } })),
    );
    mocks.prisma.user.findMany.mockResolvedValueOnce(
      Array.from({ length: 3 }, (_, i) => ({
        id: `u-${i}`, name: `User ${i}`, email: `u${i}@x.com`, plan: "FREE", ...CANDIDATE_SELECT_FIELDS,
      })),
    );
    const page1 = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 2 });
    resetAllMocks();
    mocks.prisma.scheduledPost.groupBy.mockResolvedValueOnce(
      Array.from({ length: 3 }, (_, i) => ({ userId: `u-${i}`, _count: { _all: 1 } })),
    );
    mocks.prisma.user.findMany.mockResolvedValueOnce(
      Array.from({ length: 3 }, (_, i) => ({
        id: `u-${i}`, name: `User ${i}`, email: `u${i}@x.com`, plan: "FREE", ...CANDIDATE_SELECT_FIELDS,
      })),
    );
    const page2 = await getCostsPerUser({ month: CURRENT_MONTH, page: 2, limit: 2 });
    expect(page2.rows).toHaveLength(1);
    const page1Ids = page1.rows.map((r) => r.userId);
    const page2Ids = page2.rows.map((r) => r.userId);
    expect(page1Ids).not.toEqual(expect.arrayContaining(page2Ids));
  });

  it("rows are sorted by estCostCents DESC", async () => {
    mocks.prisma.postTarget.findMany.mockResolvedValueOnce([
      { scheduledPost: { userId: "u-big" } },
    ]);
    mocks.prisma.scheduledPost.groupBy.mockResolvedValueOnce([
      { userId: "u-big", _count: { _all: 1 } },
      { userId: "u-small", _count: { _all: 1 } },
    ]);
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      { id: "u-big", name: "Big", email: "big@x.com", plan: "FREE", ...CANDIDATE_SELECT_FIELDS },
      { id: "u-small", name: "Small", email: "small@x.com", plan: "FREE", ...CANDIDATE_SELECT_FIELDS },
    ]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    expect(result.rows[0].userId).toBe("u-big"); // got the whole $50 PFM allocation
    expect(result.rows[0].estCostCents).toBeGreaterThan(result.rows[1].estCostCents);
  });

  it("coverageStartsAt is echoed on every response regardless of month", async () => {
    const result = await getCostsPerUser({ month: "2020-01", page: 1, limit: 20 });
    expect(result.coverageStartsAt).toBe("2026-07-17");
  });

  it("admin/brand users are excluded from candidatePayingUsers (creator-class only, v1 scope)", async () => {
    // candidatePayingUsers itself filters role: CREATOR, adminRole: not ADMIN
    // — assert the query shape sent to prisma enforces that filter.
    await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    const call = mocks.prisma.user.findMany.mock.calls[0]?.[0];
    expect(call?.where?.role).toBe("CREATOR");
    expect(call?.where?.adminRole).toEqual({ not: "ADMIN" });
  });
});

// ─── sorting / filtering / org affiliation ──────────────────────────────────

/**
 * Three creators with DISTINCT costs, via the PFM flat-fee allocation
 * (proportional to each owner's accepted-target count): u-a 3/6 of $50,
 * u-b 2/6, u-c 1/6. Cost desc is therefore always [u-a, u-b, u-c].
 */
function seedThreeCreatorsWithDistinctCosts() {
  mocks.prisma.postTarget.findMany.mockResolvedValueOnce([
    { scheduledPost: { userId: "u-a" } },
    { scheduledPost: { userId: "u-a" } },
    { scheduledPost: { userId: "u-a" } },
    { scheduledPost: { userId: "u-b" } },
    { scheduledPost: { userId: "u-b" } },
    { scheduledPost: { userId: "u-c" } },
  ]);
  mocks.prisma.scheduledPost.groupBy.mockResolvedValueOnce([
    { userId: "u-a", _count: { _all: 1 } },
    { userId: "u-b", _count: { _all: 1 } },
    { userId: "u-c", _count: { _all: 1 } },
  ]);
  mocks.prisma.user.findMany.mockResolvedValueOnce(
    ["u-a", "u-b", "u-c"].map((id) => ({
      id, name: `User ${id}`, email: `${id}@x.com`, plan: "FREE", ...CANDIDATE_SELECT_FIELDS,
    })),
  );
}

describe("getCostsPerUser — server-side sorting", () => {
  it("SORTS BEFORE THE CAP: page 1 of an ASC sort is the cheapest user overall, not the cheapest of the default page", async () => {
    // The whole point of server-side sorting. With limit:1, a "slice then
    // sort" implementation would return u-a (the top of the DEFAULT cost-desc
    // order); only sorting the FULL set first can return u-c.
    seedThreeCreatorsWithDistinctCosts();
    const result = await getCostsPerUser({
      month: CURRENT_MONTH, page: 1, limit: 1, sortKey: "cost", sortDir: "asc",
    });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].userId).toBe("u-c");
    expect(result.totalUsers).toBe(3); // the cap never shrinks the count
  });

  it("descending cost still puts the biggest spender on page 1", async () => {
    seedThreeCreatorsWithDistinctCosts();
    const result = await getCostsPerUser({
      month: CURRENT_MONTH, page: 1, limit: 1, sortKey: "cost", sortDir: "desc",
    });
    expect(result.rows[0].userId).toBe("u-a");
  });

  it("defaults to cost DESC when no sort is supplied (unchanged historical behaviour)", async () => {
    seedThreeCreatorsWithDistinctCosts();
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    expect(result.rows.map((r) => r.userId)).toEqual(["u-a", "u-b", "u-c"]);
  });

  it("sorts by community across the FULL set, with the unaffiliated creator last (NULLS LAST)", async () => {
    seedThreeCreatorsWithDistinctCosts();
    mocks.prisma.brandMembership.findMany.mockResolvedValueOnce([
      membership("u-a", "Zenith Guild"),
      membership("u-b", "Apex Creators"),
      // u-c belongs to nothing.
    ]);
    const result = await getCostsPerUser({
      month: CURRENT_MONTH, page: 1, limit: 20, sortKey: "community", sortDir: "asc",
    });
    expect(result.rows.map((r) => r.userId)).toEqual(["u-b", "u-a", "u-c"]);
  });
});

describe("getCostsPerUser — org affiliation", () => {
  it("splits memberships into communities and brands by the org's orgType", async () => {
    seedThreeCreatorsWithDistinctCosts();
    mocks.prisma.brandMembership.findMany.mockResolvedValueOnce([
      membership("u-a", "Creator Collective", "COMMUNITY"),
      membership("u-a", "Lumen Skincare", "BRAND"),
    ]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    const rowA = result.rows.find((r) => r.userId === "u-a")!;
    expect(rowA.communities).toEqual(["Creator Collective"]);
    expect(rowA.brands).toEqual(["Lumen Skincare"]);
  });

  it("a creator on no roster gets empty lists, never undefined", async () => {
    seedThreeCreatorsWithDistinctCosts();
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    expect(result.rows[0].communities).toEqual([]);
    expect(result.rows[0].brands).toEqual([]);
  });

  it("multiple orgs of one kind come back sorted A→Z, so the primary is deterministic", async () => {
    seedThreeCreatorsWithDistinctCosts();
    mocks.prisma.brandMembership.findMany.mockResolvedValueOnce([
      membership("u-a", "Zenith Guild"),
      membership("u-a", "Apex Creators"),
    ]);
    const result = await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    expect(result.rows[0].communities).toEqual(["Apex Creators", "Zenith Guild"]);
  });

  it("the filter menus list every org in the UNFILTERED set, even while a filter is applied", async () => {
    seedThreeCreatorsWithDistinctCosts();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      membership("u-a", "Zenith Guild", "COMMUNITY"),
      membership("u-b", "Apex Creators", "COMMUNITY"),
      membership("u-b", "Lumen Skincare", "BRAND"),
    ]);
    const result = await getCostsPerUser({
      month: CURRENT_MONTH, page: 1, limit: 20, community: "Zenith Guild",
    });
    expect(result.orgs.communities).toEqual(["Apex Creators", "Zenith Guild"]);
    expect(result.orgs.brands).toEqual(["Lumen Skincare"]);
  });
});

describe("getCostsPerUser — community / brand filtering", () => {
  it("FILTERS BEFORE THE CAP: a match outside the default first page is still found", async () => {
    // u-c is LAST in the default cost-desc order. With limit:1, a "slice then
    // filter" implementation would return nothing.
    seedThreeCreatorsWithDistinctCosts();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      membership("u-c", "Apex Creators"),
    ]);
    const result = await getCostsPerUser({
      month: CURRENT_MONTH, page: 1, limit: 1, community: "Apex Creators",
    });
    expect(result.rows.map((r) => r.userId)).toEqual(["u-c"]);
    expect(result.totalUsers).toBe(1); // the SELECTION size, not the whole table
  });

  it("the selection subtotal sums every matching user's cost and MRR, not just the page", async () => {
    seedThreeCreatorsWithDistinctCosts();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      membership("u-a", "Apex Creators"),
      membership("u-b", "Apex Creators"),
    ]);
    const filtered = await getCostsPerUser({
      month: CURRENT_MONTH, page: 1, limit: 1, community: "Apex Creators",
    });
    expect(filtered.rows).toHaveLength(1); // one row on the page…
    expect(filtered.totalUsers).toBe(2);
    // …but the subtotal covers BOTH members: 3/6 + 2/6 of the $50 PFM fee.
    expect(filtered.selectionCostCents).toBe(2500 + 1667);
  });

  it("brand and community filters intersect", async () => {
    seedThreeCreatorsWithDistinctCosts();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      membership("u-a", "Apex Creators", "COMMUNITY"),
      membership("u-a", "Lumen Skincare", "BRAND"),
      membership("u-b", "Apex Creators", "COMMUNITY"),
    ]);
    const result = await getCostsPerUser({
      month: CURRENT_MONTH, page: 1, limit: 20,
      community: "Apex Creators", brand: "Lumen Skincare",
    });
    expect(result.rows.map((r) => r.userId)).toEqual(["u-a"]);
  });

  it("an unknown org name yields an empty table, never the unfiltered set", async () => {
    seedThreeCreatorsWithDistinctCosts();
    const result = await getCostsPerUser({
      month: CURRENT_MONTH, page: 1, limit: 20, community: "Nope",
    });
    expect(result.rows).toEqual([]);
    expect(result.totalUsers).toBe(0);
    expect(result.selectionCostCents).toBe(0);
  });

  it("PLATFORM-WIDE rollups (byCategory, unallocatedCents) do NOT shrink when a filter is applied", async () => {
    // The PFM $50 flat-fee line describes the whole platform; narrowing the
    // table to one org must not make it look like the fee got cheaper.
    seedThreeCreatorsWithDistinctCosts();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      membership("u-c", "Apex Creators"),
    ]);
    const result = await getCostsPerUser({
      month: CURRENT_MONTH, page: 1, limit: 20, community: "Apex Creators",
    });
    expect(result.byCategory.pfmCents + result.unallocatedCents).toBe(5000);
    expect(result.selectionCostCents).toBeLessThan(result.totalsCents);
  });

  it("a community filter includes zero-activity roster members, not just users with cost activity", async () => {
    // The 35-student bug: activity-only union + in-memory org filter dropped
    // every member who posted/used/paid nothing in the selected month.
    seedThreeCreatorsWithDistinctCosts();
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      {
        id: "u-quiet",
        name: "Quiet Student",
        email: "quiet@x.com",
        plan: "FREE",
        ...CANDIDATE_SELECT_FIELDS,
        lastActiveDate: null,
      },
    ]);
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      membership("u-a", "Apex Creators"),
      membership("u-quiet", "Apex Creators"),
    ]);
    const result = await getCostsPerUser({
      month: CURRENT_MONTH, page: 1, limit: 20, community: "Apex Creators",
    });
    expect(result.rows.map((r) => r.userId).sort()).toEqual(["u-a", "u-quiet"]);
    expect(result.totalUsers).toBe(2);
    const quiet = result.rows.find((r) => r.userId === "u-quiet")!;
    expect(quiet.communities).toEqual(["Apex Creators"]);
    expect(quiet.estCostCents).toBe(0);
    expect(quiet.currentMrrCents).toBe(0);
    expect(quiet.posts.qty).toBe(0);
  });

  it("paginates the full roster honestly when it is larger than the page", async () => {
    seedThreeCreatorsWithDistinctCosts();
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      {
        id: "u-quiet",
        name: "Quiet Student",
        email: "quiet@x.com",
        plan: "FREE",
        ...CANDIDATE_SELECT_FIELDS,
        lastActiveDate: null,
      },
    ]);
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      membership("u-a", "Apex Creators"),
      membership("u-quiet", "Apex Creators"),
    ]);
    const page1 = await getCostsPerUser({
      month: CURRENT_MONTH, page: 1, limit: 1, community: "Apex Creators",
    });
    expect(page1.rows).toHaveLength(1);
    expect(page1.totalUsers).toBe(2);
    expect(page1.limit).toBe(1);
  });
});
