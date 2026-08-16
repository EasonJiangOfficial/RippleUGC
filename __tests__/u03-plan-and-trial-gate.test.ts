/**
 * U03 — THE TRIAL / PLAN GATE: four holes, one file.
 *
 * 1. `canCreatePost` gated the trial's 5-post budget on posts that had already
 *    PUBLISHED, so 100 posts could be SCHEDULED before the first one settled.
 * 2. That refusal sat inside `if (isTrialFunded(user))`, which is FALSE once
 *    the 7 days lapse — i.e. skipped for exactly the population that owes a
 *    decision. The client `TrialGate` redirected; the server did not.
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
  prismaMock.user.updateMany.mockResolvedValue({ count: 1 });
  mockPostCounts({});
});

// ═══════════════════════════════════════════════════════════════════════════
// DEFECT 1 — the publish-side cap: queued posts must fill the trial budget
// ═══════════════════════════════════════════════════════════════════════════
describe("canCreatePost — the trial budget counts the IN-FLIGHT commitment", () => {
  it("refuses the 6th post when 5 are SCHEDULED and none has published yet", async () => {
    // Day 1 of the trial. Nothing has settled, so `countTrialPostsPublished`
    // reads 0 — and the creator has already committed every one of their five
    // videos to the queue. Admitting a sixth is how one trial delivers 100.
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: IN_SIX_DAYS,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    mockPostCounts({ published: 0, inFlight: TRIAL_FREE_POSTS, today: 5 });

    const result = await canCreatePost("u1");

    expect(result.allowed).toBe(false);
    expect(result.allowed === false && result.reason).toMatch(
      /posted all 5 videos in your free trial/i,
    );
  });

  it("still admits the 5th when 4 are queued and none has published", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: IN_SIX_DAYS,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    mockPostCounts({ published: 0, inFlight: TRIAL_FREE_POSTS - 1, today: 4 });

    expect((await canCreatePost("u1")).allowed).toBe(true);
  });

  it("asks Postgres for the queued statuses, and never counts a FAILED row", async () => {
    // A FAILED / CANCELLED row frees its slot again — never charge a creator
    // for our failure.
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: IN_SIX_DAYS,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    mockPostCounts({ published: 0, inFlight: 0 });

    await canCreatePost("u1");

    const inFlightCall = prismaMock.scheduledPost.count.mock.calls
      .map((c) => c[0])
      .find(
        (a) =>
          a?.where?.status?.in &&
          !a.where.status.in.includes("PUBLISHED"),
      );
    expect(inFlightCall).toBeDefined();
    expect([...inFlightCall.where.status.in].sort()).toEqual([
      "PENDING_APPROVAL",
      "PUBLISHING",
      "SCHEDULED",
    ]);
    for (const freed of ["FAILED", "CANCELLED", "REJECTED"]) {
      expect(inFlightCall.where.status.in).not.toContain(freed);
    }
    // And the settled half is still the shared helper's status set.
    const settledCall = prismaMock.scheduledPost.count.mock.calls
      .map((c) => c[0])
      .find((a) => a?.where?.status?.in?.includes("PUBLISHED"));
    expect(settledCall.where.status).toEqual({
      in: [...TRIAL_COUNTED_POST_STATUSES],
    });
  });

  it("serialises the read under a per-creator advisory lock", async () => {
    // Two concurrent creates at 4 used both read 4 and both pass. The edit cap
    // one file over (lib/editor/trial-subsidy.ts) already takes this lock for
    // exactly the analogous budget.
    const executeRaw = vi.fn().mockResolvedValue(1);
    const tx = {
      $executeRaw: executeRaw,
      scheduledPost: { count: vi.fn().mockResolvedValue(0) },
      // The trial WINDOW (`User.creatorTrialGrantedAt`, lib/trial-posts.ts) is
      // read on the SAME client as the count, so the two see one snapshot —
      // which is the whole point of taking the lock. The double has to provide
      // it or the locked read cannot run at all.
      user: {
        findUnique: vi.fn().mockResolvedValue({ creatorTrialGrantedAt: null }),
      },
    };
    (prismaMock as Record<string, unknown>).$transaction = vi.fn(
      async (fn: (t: unknown) => Promise<unknown>) => fn(tx),
    );
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: IN_SIX_DAYS,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });

    await canCreatePost("u1");

    expect(executeRaw).toHaveBeenCalled();
    const sql = JSON.stringify(executeRaw.mock.calls[0][0]);
    expect(sql).toContain("pg_advisory_xact_lock");
    expect(sql).toContain("trial-post-budget:u1");
    delete (prismaMock as Record<string, unknown>).$transaction;
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// DEFECT 2 — the server-side decision wall for a LAPSED trial
// ═══════════════════════════════════════════════════════════════════════════
describe("canCreatePost — a lapsed, undecided trial is refused by the SERVER", () => {
  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was gated purely by a past
  // `trialEndsAt` making `isTrialFunded` false, which is what let the old
  // guard fall through to `PLAN_LIMITS.free.postsPerDay = 3` for the
  // lapsed-trial cohort. Owner ruling: the trial ends on 5 posted videos, not
  // a date, so `isTrialFunded`/`needsTrialDecision` no longer read `now` at
  // all. The fact this test protects — the server refuses with the trial
  // reason instead of quietly handing out 3 free posts a day — still holds;
  // the fixture now finishes the trial the way it actually ends: all 5
  // videos published, which `canCreatePost` genuinely observes via
  // `countTrialPostBudgetUsed`.
  it("refuses with the trial reason instead of handing out 3 FREE posts a day", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: YESTERDAY,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    mockPostCounts({ published: TRIAL_FREE_POSTS, inFlight: 0, today: 0 });

    const result = await canCreatePost("u1");

    expect(result.allowed).toBe(false);
    expect(result.allowed === false && result.reason).toMatch(
      /posted all 5 videos in your free trial\. Choose a plan/i,
    );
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
