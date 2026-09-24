/**
 * U03 — THE TRIAL / PLAN GATE: four holes, one file.
 *
 * 1. `canCreatePost` gated the trial's 5-post budget on posts that had already
 *    PUBLISHED, so 100 posts could be SCHEDULED before the first one settled.
 *    ⚠️ MOOT SINCE 2026-08-31 — see the DEFECT 1 block below. The owner
 *    deleted the post budget outright (*"theres no 5 posts and the trial is
 *    over, the person can use normal api posting, they have enough credits
 *    for 5 boosted posts"*), so there is no budget for a queued row to fill.
 *    The cases are inverted rather than dropped.
 * 2. That refusal sat inside `if (isTrialFunded(user))`, which is FALSE once
 *    the 7 days lapse — i.e. skipped for exactly the population that owes a
 *    decision. The client `TrialGate` redirected; the server did not. ⛳ THIS
 *    ONE IS THE LIVE DEFECT AND ITS FIX IS UNCHANGED: the wall is evaluated
 *    unconditionally, and since 2026-08-31 the clock is what fires it.
 * 3. `needsFreePlanUpgrade` keyed its coaching carve-out on `trialEndsAt !==
 *    null`, but BOTH live writers of a FREE row NULL that column — so a
 *    cancelled ex-customer and a caught trial-recycler were the only cohorts
 *    that never met the V2 upgrade wall.
 * 4. `syncPlanFromStripe`'s no-active-sub downgrade branch was guarded on
 *    `PRO || MAX`, which LITE never enters — so a cancelled LITE subscriber
 *    was never downgraded by the backstop either.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn(), updateMany: vi.fn() },
    scheduledPost: { count: vi.fn() },
    campaign: { count: vi.fn() },
    brandMembership: { count: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const mockSubscriptionsList = vi.fn();
vi.mock("@/lib/stripe", () => ({
  planForPriceId: vi.fn(),
  stripe: {
    subscriptions: { list: (...a: unknown[]) => mockSubscriptionsList(...a) },
  },
}));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn() }));
vi.mock("@/lib/campaign-archive", () => ({
  restoreCampaignsOnUpgrade: vi.fn(),
  healMisarchivedJoinedCampaigns: vi.fn(),
  ownActiveCampaignWhere: (userId: string) => ({ userId, archivedAt: null, masterCampaignId: null }),
  getActiveCampaignCount: (userId: string) => prismaMock.campaign.count({ where: { userId, archivedAt: null, masterCampaignId: null } }),
}));

import { canCreatePost, getPlanStatus, syncPlanFromStripe } from "@/lib/plan";
import { needsFreePlanUpgrade, TRIAL_FREE_POSTS } from "@/lib/trial-gate";
import { TRIAL_COUNTED_POST_STATUSES } from "@/lib/trial-posts";

const DAY = 24 * 60 * 60 * 1000;
const IN_SIX_DAYS = new Date(Date.now() + 6 * DAY);
const YESTERDAY = new Date(Date.now() - DAY);

/**
 * `canCreatePost` / `getPlanStatus` issue several `scheduledPost.count` calls.
 * They are told apart by their WHERE: the settled-trial count filters on the
 * PUBLISHED statuses, the in-flight count on the queued ones, and the daily
 * quota on `createdAt`.
 */
function mockPostCounts(opts: {
  published?: number;
  inFlight?: number;
  today?: number;
}) {
  prismaMock.scheduledPost.count.mockImplementation(
    async (args: { where?: { status?: { in?: string[] }; createdAt?: unknown } }) => {
      const statuses = args?.where?.status?.in;
      if (statuses) {
        return statuses.includes("PUBLISHED")
          ? (opts.published ?? 0)
          : (opts.inFlight ?? 0);
      }
      return opts.today ?? 0;
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  prismaMock.campaign.count.mockResolvedValue(0);
  prismaMock.brandMembership.count.mockResolvedValue(0);
  prismaMock.user.updateMany.mockResolvedValue({ count: 1 });
  mockPostCounts({});
});

// ═══════════════════════════════════════════════════════════════════════════
// DEFECT 1 — the publish-side cap: queued posts must fill the trial budget
// ═══════════════════════════════════════════════════════════════════════════
// ⚠️ INVERTED 2026-08-31, NOT DELETED. Every case here pinned the IN-FLIGHT
// half of a five-post budget. The owner deleted the budget itself, so the
// question "does a queued row fill a slot?" has no slot to fill — and the
// machinery that answered it (`countTrialPostBudgetUsed`, its advisory lock,
// its two `count` calls) is deleted with it. The cases stay, asserting that
// none of it refuses a post, because "a queued trial post blocks the next one"
// is the exact thing this file's own history would teach a reader to re-add.
describe("canCreatePost — the trial budget no longer refuses anything", () => {
  it("admits the 6th post when 5 are SCHEDULED and none has published", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: IN_SIX_DAYS,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    mockPostCounts({ published: 0, inFlight: TRIAL_FREE_POSTS, today: 5 });

    expect((await canCreatePost("u1")).allowed).toBe(true);
  });

  it("admits the 5th when 4 are queued and none has published", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: IN_SIX_DAYS,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    mockPostCounts({ published: 0, inFlight: TRIAL_FREE_POSTS - 1, today: 4 });

    expect((await canCreatePost("u1")).allowed).toBe(true);
  });

  it("⛔ asks Postgres for NO trial post count at all", async () => {
    // INVERTED from "asks Postgres for the queued statuses, and never counts a
    // FAILED row". The status sets it pinned live on in `getPlanStatus`'s
    // counter (see lib/__tests__/plan-trial-inflight-window.test.ts, which
    // took that coverage over). What must be true HERE is stronger and
    // cheaper: the admission path issues no trial meter read whatsoever, so
    // there is nothing left that could refuse on one.
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: IN_SIX_DAYS,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    mockPostCounts({ published: TRIAL_FREE_POSTS, inFlight: TRIAL_FREE_POSTS });

    await canCreatePost("u1");

    const trialCounts = prismaMock.scheduledPost.count.mock.calls
      .map((c) => c[0])
      .filter((a) => a?.where?.status?.in);
    expect(trialCounts, "canCreatePost still meters the trial post budget").toHaveLength(0);
    // The status set itself is still exported and still correct — it is the
    // COUNTER's set now, not a gate's.
    expect([...TRIAL_COUNTED_POST_STATUSES]).toEqual([
      "PUBLISHED",
      "PARTIALLY_PUBLISHED",
    ]);
  });

  it("⛔ takes NO advisory lock — the read it serialised is gone", async () => {
    // INVERTED from "serialises the read under a per-creator advisory lock".
    // The lock existed so two concurrent creates at 4 used could not both read
    // 4 and both pass. With no ceiling there is no race to lose, and holding a
    // transaction-scoped lock on every single-post create for a number nobody
    // acts on is pure contention. `trialPostBudgetLockKey` is deleted.
    const executeRaw = vi.fn().mockResolvedValue(1);
    (prismaMock as Record<string, unknown>).$transaction = vi.fn(
      async (fn: (t: unknown) => Promise<unknown>) =>
        fn({
          $executeRaw: executeRaw,
          scheduledPost: { count: vi.fn().mockResolvedValue(0) },
          user: {
            findUnique: vi.fn().mockResolvedValue({ creatorTrialGrantedAt: null }),
          },
        }),
    );
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: IN_SIX_DAYS,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });

    await canCreatePost("u1");

    expect(executeRaw).not.toHaveBeenCalled();
    delete (prismaMock as Record<string, unknown>).$transaction;
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// DEFECT 2 — the server-side decision wall for a LAPSED trial
// ═══════════════════════════════════════════════════════════════════════════
describe("canCreatePost — a lapsed, undecided trial is refused by the SERVER", () => {
  // ⚠️ THE FIXTURE HAS NOW BEEN WRITTEN THREE WAYS, AND THE FACT IT PROTECTS
  // HAS NEVER MOVED: the server refuses a lapsed, undecided trial with the
  // TRIAL reason, instead of quietly handing it 3 FREE posts a day.
  //   · originally: a past `trialEndsAt`.
  //   · 2026-08-15: five published videos, because the clock was deleted.
  //   · 2026-08-31: a past `trialEndsAt` again, and NOTHING published — which
  //     is the stronger fixture, because it can only pass on the clock.
  it("refuses with the trial reason instead of handing out 3 FREE posts a day", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: YESTERDAY,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    mockPostCounts({ published: 0, inFlight: 0, today: 0 });

    const result = await canCreatePost("u1");

    expect(result.allowed).toBe(false);
    expect(result.allowed === false && result.reason).toMatch(
      /free trial has ended\. Choose a plan/i,
    );
    // …and it names the DAYS, never a post budget the product no longer has.
    expect(result.allowed === false && result.reason).not.toMatch(/posted all/i);
    // NOT the daily-quota refusal — that one would come back the next morning.
    expect(result.allowed === false && result.reason).not.toMatch(
      /Daily post limit/i,
    );
  });

  it("never gates a real paying subscriber whose trial window lapsed", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: YESTERDAY,
      stripeSubscriptionId: "sub_live",
      trialDecisionMade: false,
    });
    mockPostCounts({ published: 500, inFlight: 500, today: 0 });

    expect((await canCreatePost("u1")).allowed).toBe(true);
  });

  it("never gates an account that already made its decision", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "LITE",
      trialEndsAt: YESTERDAY,
      stripeSubscriptionId: "sub_live",
      trialDecisionMade: true,
    });
    mockPostCounts({ published: 500, inFlight: 500, today: 0 });

    expect((await canCreatePost("u1")).allowed).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// DEFECT 3 — the FREE upgrade wall keys on the coaching COLUMN, not a date
// ═══════════════════════════════════════════════════════════════════════════
describe("needsFreePlanUpgrade — the only FREE creators exempt are coaches", () => {
  it("gates a cancelled ex-customer (deactivatePro NULLs trialEndsAt)", () => {
    expect(
      needsFreePlanUpgrade({ plan: "FREE", isCoachingAccount: false }),
    ).toBe(true);
  });

  it("gates a caught trial-recycler (trial-fingerprint NULLs it too)", () => {
    expect(
      needsFreePlanUpgrade({ plan: "FREE", isCoachingAccount: false }),
    ).toBe(true);
  });

  it("still exempts a coaching seat", () => {
    expect(
      needsFreePlanUpgrade({ plan: "FREE", isCoachingAccount: true }),
    ).toBe(false);
  });

  it("still leaves every sold tier and ADMIN alone", () => {
    for (const plan of ["LITE", "PRO", "MAX", "ADMIN"]) {
      expect(needsFreePlanUpgrade({ plan, isCoachingAccount: false })).toBe(
        false,
      );
    }
  });
});

describe("getPlanStatus().needsDecision — the wall reaches the client", () => {
  function freeRow(overrides: Record<string, unknown> = {}) {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "FREE",
      planExpiresAt: null,
      // Both live writers of a FREE row NULL this column.
      trialEndsAt: null,
      trialCampaignsUsed: 0,
      trialDecisionMade: true,
      stripeSubscriptionId: null,
      isCoachingAccount: false,
      managedByVa: null,
      ...overrides,
    });
  }

  it("walls off a cancelled ex-customer sitting on FREE with a NULL trialEndsAt", async () => {
    freeRow();

    const status = await getPlanStatus("u1");

    expect(status!.storedPlan).toBe("FREE");
    expect(status!.needsDecision).toBe(true);
  });

  it("lets a coaching account straight through", async () => {
    freeRow({ isCoachingAccount: true, trialDecisionMade: false });

    expect((await getPlanStatus("u1"))!.needsDecision).toBe(false);
  });

  it("reads isCoachingAccount out of the DB rather than assuming it", async () => {
    freeRow();
    await getPlanStatus("u1");
    expect(
      prismaMock.user.findUnique.mock.calls[0][0].select.isCoachingAccount,
    ).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// DEFECT 4 — the LITE downgrade backstop
// ═══════════════════════════════════════════════════════════════════════════
describe("syncPlanFromStripe — the no-active-sub backstop covers LITE", () => {
  const NO_SUBS = { data: [] };

  it("downgrades a cancelled LITE subscriber to FREE", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "LITE",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_dead",
      trialEndsAt: null,
    });
    mockSubscriptionsList.mockResolvedValue(NO_SUBS);

    const res = await syncPlanFromStripe("u1");

    expect(res).toEqual({ success: true });
    const write = prismaMock.user.updateMany.mock.calls.at(-1)?.[0];
    expect(write).toBeDefined();
    expect(write.data.plan).toBe("FREE");
    expect(write.data.stripeSubscriptionId).toBeNull();
    // Still optimistically locked on the sub id observed at read time.
    expect(write.where).toMatchObject({
      id: "u1",
      stripeSubscriptionId: "sub_dead",
    });
  });

  it("still downgrades PRO and MAX (the tiers that already worked)", async () => {
    for (const plan of ["PRO", "MAX"]) {
      vi.clearAllMocks();
      prismaMock.user.updateMany.mockResolvedValue({ count: 1 });
      prismaMock.user.findUnique.mockResolvedValue({
        plan,
        stripeCustomerId: "cus_1",
        stripeSubscriptionId: "sub_dead",
        trialEndsAt: null,
      });
      mockSubscriptionsList.mockResolvedValue(NO_SUBS);

      await syncPlanFromStripe("u1");

      expect(
        prismaMock.user.updateMany.mock.calls.at(-1)?.[0].data.plan,
      ).toBe("FREE");
    }
  });

  it("does not touch a FREE row that has nothing to downgrade to", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "FREE",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
      trialEndsAt: null,
    });
    mockSubscriptionsList.mockResolvedValue(NO_SUBS);

    await syncPlanFromStripe("u1");

    expect(prismaMock.user.updateMany).not.toHaveBeenCalled();
  });
});
