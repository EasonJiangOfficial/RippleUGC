import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, requireSessionMock } = vi.hoisted(() => ({
  prismaMock: {
    user: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    scheduledPost: {
      count: vi.fn(),
    },
    campaign: {
      count: vi.fn(),
    },
    connectedAccount: {
      updateMany: vi.fn(),
    },
  },
  requireSessionMock: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));
vi.mock("@/lib/stripe", () => ({
  stripe: {},
  planForPriceId: vi.fn(),
}));

import {
  PLAN_LIMITS,
  canCreateCampaign,
  canCreatePost,
  requireMaxUser,
} from "@/lib/plan";

describe("PLAN_LIMITS", () => {
  it("exposes the backend limits for every plan", () => {
    expect(PLAN_LIMITS.FREE).toEqual({
      campaigns: 1,
      postsPerDay: 3,
      // Refresh is a paid feature — enforced at 0 for FREE in both refresh
      // routes; the marketed number mirrors that (see plan-features.ts).
      refreshesPerDay: 0,
    });
    // ⬅️ 2026-08-08 pricing ladder for `postsPerDay` (owner: "for pro do 60 and
    // for max do 100"); `refreshesPerDay` is UNCHANGED.
    //
    // ⬅️ `campaigns` 2026-09-02: PRO went Infinity → 5 (owner: *"limit the pro
    // UGC deals to Just Five total, boosted or normal"*). MAX stays unlimited —
    // he did not ask, so it did not move.
    expect(PLAN_LIMITS.PRO).toEqual({
      campaigns: 5,
      postsPerDay: 60,
      refreshesPerDay: 3,
    });
    expect(PLAN_LIMITS.MAX).toEqual({
      campaigns: Infinity,
      postsPerDay: 100,
      refreshesPerDay: 5,
    });
  });

  /**
   * ⬅️ REPLACES the `warmupsPerDay` assertions that used to ride along in the
   * three `toEqual`s above (FREE 0 / PRO 10 / MAX 25 / ADMIN Infinity).
   *
   * The field was dropped from `PlanLimit` on 2026-08-08 — the in-app warmup
   * product it capped is gone, and after `canCreateWarmupSession` was deleted it
   * had ZERO readers. `toEqual` is EXACT, so those three assertions would have
   * failed on the extra key had it been left behind; they are still doing their
   * job, just over a three-field shape.
   *
   * This is the INVERSION, not a deletion: it asserts the field is ABSENT. A
   * silent re-add — the exact thing that leaves a marketed limit nothing
   * enforces — now fails here by name instead of being absorbed by whichever
   * `toEqual` happened to be updated.
   */
  it("⬅️ INVERTED — `warmupsPerDay` is GONE from every row, not merely 0", () => {
    for (const plan of ["FREE", "LITE", "PRO", "MAX", "ADMIN"] as const) {
      expect(PLAN_LIMITS[plan]).not.toHaveProperty("warmupsPerDay");
    }
    // Anti-vacuity: the rows themselves still exist and still carry the three
    // fields that remain, so the assertion above cannot pass by the table
    // having been emptied.
    expect(Object.keys(PLAN_LIMITS.MAX).sort()).toEqual([
      "campaigns",
      "postsPerDay",
      "refreshesPerDay",
    ]);
  });
});

describe("canCreatePost", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("counts one ScheduledPost row per post, not PostTarget rows", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "PRO",
      trialEndsAt: null,
    });
    prismaMock.scheduledPost.count.mockResolvedValue(9);

    await expect(canCreatePost("u1")).resolves.toEqual({ allowed: true });
    expect(prismaMock.scheduledPost.count).toHaveBeenCalledWith({
      where: {
        userId: "u1",
        videoId: { not: null },
        createdAt: { gte: expect.any(Date), lt: expect.any(Date) },
      },
    });
  });

  it("blocks MAX exactly at the daily post cap", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: null,
    });
    // ⬅️ 100 since 2026-08-08 (owner: "for max do 100").
    prismaMock.scheduledPost.count.mockResolvedValue(100);

    const result = await canCreatePost("u1");
    expect(result.allowed).toBe(false);
  });

  it("treats an active trial as MAX", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: new Date(Date.now() + 60_000),
    });
    // ⚠️ TWO DIFFERENT COUNTS SHARE THIS MOCK (2026-08-13). `canCreatePost`
    // now asks `scheduledPost.count` twice for a trialing user: today's created
    // posts (the DAILY limit, no `status` filter) and the trial's PUBLISHED
    // posts (`countTrialPostsPublished`, which filters on `status`). A flat
    // `mockResolvedValue(29)` answered 29 to both and tripped the trial's
    // 5-post budget, which is not what this test is about.
    prismaMock.scheduledPost.count.mockImplementation(
      async (args: { where?: { status?: unknown } }) =>
        args?.where?.status ? 0 : 29,
    );

    await expect(canCreatePost("u1")).resolves.toEqual({ allowed: true });
  });

  // ⚠️ INVERTED 2026-08-31 (later), NOT DELETED. It read "refuses a trialing
  // creator who has already POSTED their five", and its comment called that
  // guard "the only thing between a trialing account and unlimited free
  // posting". The owner's answer is that unlimited API posting is what a
  // trialing account gets: *"theres no 5 posts and the trial is over, the
  // person can use normal api posting, they have enough credits for 5 boosted
  // posts"*. Posting on the API rail is covered by the posting partnership on
  // every plan, so it costs Ripple nothing to leave open. What still refuses —
  // the LAPSED trial — is asserted in the same case, so the backstop is proven
  // rather than assumed.
  it("admits a trialing creator who has POSTED their five; refuses a LAPSED one", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() + 60_000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    prismaMock.scheduledPost.count.mockImplementation(
      async (args: { where?: { status?: unknown } }) =>
        args?.where?.status ? 5 : 0,
    );

    expect((await canCreatePost("u1")).allowed).toBe(true);

    // Nothing published, but the seven days are gone.
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() - 60_000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    prismaMock.scheduledPost.count.mockImplementation(async () => 0);

    const lapsed = await canCreatePost("u1");
    expect(lapsed.allowed).toBe(false);
    // Narrowed by the assertion above — `reason` only exists on the refusal arm.
    expect(lapsed.allowed === false && lapsed.reason).toMatch(/free trial/i);
  });

  it("still allows a trialing creator at FOUR published posts", async () => {
    // Non-vacuity for the guard above: it must fire at the budget, not before.
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() + 60_000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    // ⚠️ THREE counts share this mock since the in-flight half landed: settled
    // (filters on PUBLISHED), queued (SCHEDULED/PENDING_APPROVAL/PUBLISHING),
    // and today's created rows (no status filter). 4 settled + 0 queued = 4.
    prismaMock.scheduledPost.count.mockImplementation(
      async (args: { where?: { status?: { in?: string[] } } }) => {
        const statuses = args?.where?.status?.in;
        if (!statuses) return 0;
        return statuses.includes("PUBLISHED") ? 4 : 0;
      },
    );

    expect((await canCreatePost("u1")).allowed).toBe(true);
  });

  it("does NOT apply the trial budget to a PAYING subscriber", async () => {
    // `isTrialFunded` is false for any truthy subscription id, so a converted
    // customer carrying a future `trialEndsAt` is never budget-gated.
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() + 60_000),
      stripeSubscriptionId: "sub_live",
      trialDecisionMade: true,
    });
    prismaMock.scheduledPost.count.mockImplementation(
      async (args: { where?: { status?: unknown } }) =>
        args?.where?.status ? 500 : 0,
    );

    expect((await canCreatePost("u1")).allowed).toBe(true);
  });
});

describe("canCreateCampaign", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("⬅️ INVERTED 2026-08-08 — MAX has NO campaign cap, so nothing blocks", async () => {
    // Was "blocks MAX exactly at the campaign cap" with a cap of 10. Normal
    // campaigns are API posting only and cost Ripple $0, so every SOLD tier is
    // uncapped now. INVERTED rather than deleted: if a sold tier ever regains a
    // finite cap, a paying customer starts getting refused at a number nobody
    // decided, and this is what catches it.
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: null,
    });
    prismaMock.campaign.count.mockResolvedValue(500);

    const result = await canCreateCampaign("u1");
    expect(result.allowed).toBe(true);
    // …and it did not even need to COUNT: the Infinity short-circuit returns
    // before the query, which is what keeps an unlimited tier off a hot path.
    expect(prismaMock.campaign.count).not.toHaveBeenCalled();
  });

  it("still blocks FREE at its cap of 1", async () => {
    // The other half of the inversion. FREE is the lapsed-trial terminal state,
    // not a purchasable tier, and it must stay capped or a lapsed account can
    // spin up campaigns indefinitely.
    //
    // ⬅️ THE TITLE LOST "the ONLY capped tier left" ON 2026-09-02. It was true
    // from 2026-08-08 to that date; LITE (3) and PRO (5) are capped again. See
    // lib/__tests__/deal-cap-lite-pro.test.ts for those two.
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: null,
    });
    prismaMock.campaign.count.mockResolvedValue(1);

    const result = await canCreateCampaign("u1");
    expect(result.allowed).toBe(false);
  });
});

describe("requireMaxUser", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireSessionMock.mockResolvedValue({ userId: "u1", error: null });
  });

  it("blocks paid PRO users from Max-only features", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "PRO",
      trialEndsAt: null,
    });

    const result = await requireMaxUser();
    expect(result.userId).toBeNull();
    expect(result.error?.status).toBe(403);
  });

  // ── INVERTED TWICE, back to the original. ───────────────────────────────
  // Originally "allows active trial users as MAX". 2026-08-14 blocked it: the
  // trial was "5 videos with auto-posting, auto-warmup and auto-editing", not
  // the feature set. Owner, 2026-08-31, verbatim: *"Trial gets max feature
  // set"* — `requirePlanAccess` no longer carries a trial denial at all, so an
  // active trial passes every tier gate its effective MAX admits.
  it("allows a trial-funded user (effective MAX, no subscription) — owner, 2026-08-31 (was: blocked)", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() + 60_000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });

    const result = await requireMaxUser();
    expect(result.userId).toBe("u1");
    expect(result.error).toBeNull();
  });

  it("still allows a paying subscriber even with a stray future trialEndsAt", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() + 60_000),
      stripeSubscriptionId: "sub_live123",
      trialDecisionMade: true,
    });

    const result = await requireMaxUser();
    expect(result.userId).toBe("u1");
    expect(result.error).toBeNull();
  });
});
