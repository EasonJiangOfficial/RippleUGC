/**
 * The TRIAL POST BUDGET as the app sees it (lib/plan.ts).
 *
 * Two halves of one feature, both wired through lib/plan.ts:
 *
 *   1. `incrementPostUsage` is the ONLY writer of `User.trialPostsUsed`. Before
 *      this it was a documented no-op, which would have made the usage trigger in
 *      lib/trial-gate.ts permanently inert — the gate would read a counter nobody
 *      ever moved. Both live call sites (POST /api/posts, the Drive batch import)
 *      already call it exactly once per created post.
 *   2. `getPlanStatus().trial` must report used / limit / remaining in the SAME
 *      unit, so the decide page can say "you have used your 5". `postsLimit` used
 *      to be the plan's DAILY cap next to a LIFETIME counter.
 *
 * ⚠️ `@/lib/trial-gate` is deliberately NOT mocked here — the point is that the
 * real gate fires through the real status object.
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
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/stripe", () => ({ stripe: {}, planForPriceId: vi.fn() }));

import { getPlanStatus, incrementPostUsage } from "@/lib/plan";
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";

const IN_SIX_DAYS = new Date(Date.now() + 6 * 24 * 60 * 60 * 1000);
const YESTERDAY = new Date(Date.now() - 24 * 60 * 60 * 1000);

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.scheduledPost.count.mockResolvedValue(0);
  prismaMock.campaign.count.mockResolvedValue(0);
  prismaMock.user.updateMany.mockResolvedValue({ count: 1 });
});

/** A trialing creator exactly as registration creates them: MAX, no Stripe. */
function mockTrialingUser(overrides: Record<string, unknown> = {}) {
  prismaMock.user.findUnique.mockResolvedValue({
    plan: "MAX",
    planExpiresAt: null,
    trialEndsAt: IN_SIX_DAYS,
    trialPostsUsed: 0,
    trialCampaignsUsed: 0,
    trialDecisionMade: false,
    stripeSubscriptionId: null,
    managedByVa: null,
    ...overrides,
  });
}

describe("incrementPostUsage — the counter the trial gate reads", () => {
  it("increments trialPostsUsed by one", async () => {
    await incrementPostUsage("u1");

    expect(prismaMock.user.updateMany).toHaveBeenCalledTimes(1);
    const args = prismaMock.user.updateMany.mock.calls[0][0];
    expect(args.data).toEqual({ trialPostsUsed: { increment: 1 } });
    expect(args.where.id).toBe("u1");
  });

  it("counts ONLY posts made during an undecided trial", async () => {
    // Otherwise the counter accumulates over a paying subscriber's whole
    // lifetime and instantly gates them if they are later handed a fresh trial
    // (lib/plan/creator-trial-grant.ts).
    await incrementPostUsage("u1");

    const where = prismaMock.user.updateMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      trialEndsAt: { not: null },
      trialDecisionMade: false,
      stripeSubscriptionId: null,
    });
  });

  it("uses updateMany, so a missing/ineligible row is a no-op not a throw", async () => {
    // The post is already committed when this runs — a P2025 here would 500 a
    // successful post.
    prismaMock.user.updateMany.mockResolvedValue({ count: 0 });
    await expect(incrementPostUsage("gone")).resolves.toBeUndefined();
  });
});

describe("getPlanStatus().trial — used / limit / remaining agree", () => {
  it("reports the TRIAL budget as the cap, not the plan's daily post cap", async () => {
    mockTrialingUser({ trialPostsUsed: 2 });

    const status = await getPlanStatus("u1");

    expect(status?.trial.postsLimit).toBe(TRIAL_FREE_POSTS);
    expect(status?.trial.postsUsed).toBe(2);
    expect(status?.trial.postsRemaining).toBe(TRIAL_FREE_POSTS - 2);
    // The old value — the MAX plan's posts/day — must not be what a client reads.
    expect(status?.trial.postsLimit).not.toBe(status?.limits.postsPerDay);
  });

  it("floors remaining at 0 when the counter overshoots the cap", async () => {
    mockTrialingUser({ trialPostsUsed: TRIAL_FREE_POSTS + 3 });

    const status = await getPlanStatus("u1");

    expect(status?.trial.postsRemaining).toBe(0);
  });
});

describe("getPlanStatus().needsDecision — the usage trigger reaches the client gate", () => {
  it("is false with days left and 4 of 5 videos used", async () => {
    mockTrialingUser({ trialPostsUsed: TRIAL_FREE_POSTS - 1 });

    expect((await getPlanStatus("u1"))?.needsDecision).toBe(false);
  });

  it("is TRUE once the 5 videos are used, even with six days left", async () => {
    mockTrialingUser({ trialPostsUsed: TRIAL_FREE_POSTS });

    const status = await getPlanStatus("u1");
    expect(status?.needsDecision).toBe(true);
    expect(status?.trial.postsRemaining).toBe(0);
  });

  it("is TRUE on an idle expired trial that posted nothing (the date trigger survives)", async () => {
    mockTrialingUser({ trialEndsAt: YESTERDAY, trialPostsUsed: 0 });

    expect((await getPlanStatus("u1"))?.needsDecision).toBe(true);
  });

  it("is false for a paying subscriber who used every trial video", async () => {
    mockTrialingUser({
      trialPostsUsed: TRIAL_FREE_POSTS + 10,
      stripeSubscriptionId: "sub_live",
    });

    expect((await getPlanStatus("u1"))?.needsDecision).toBe(false);
  });

  it("is false for an ADMIN who used every trial video", async () => {
    mockTrialingUser({ plan: "ADMIN", trialPostsUsed: TRIAL_FREE_POSTS + 10 });

    expect((await getPlanStatus("u1"))?.needsDecision).toBe(false);
  });
});
