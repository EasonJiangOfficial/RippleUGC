/**
 * `remainingPostsToday` is the SAME meter as `canCreatePost`, not a second one.
 *
 * WHY THIS MATTERS. `POST /api/posts/batch-plan` needs a QUANTITY ("how many of
 * these twenty fit today?"), which the yes/no gate cannot give. The obvious and
 * wrong move is to count something slightly different — "batch rows today",
 * "rows with a video in the last 24h", a per-campaign figure — and the
 * disagreement only shows up in production, as a creator refused by one create
 * path and allowed by another on the same day.
 *
 * So the two are pinned AGAINST EACH OTHER here: same limit, same query, and
 * `allowed ⇔ remaining > 0` at the boundary.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn() },
    scheduledPost: { count: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/stripe", () => ({
  planForPriceId: vi.fn(),
  stripe: { subscriptions: { cancel: vi.fn(), list: vi.fn() } },
}));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));

import { canCreatePost, remainingPostsToday, remainingTrialPosts } from "@/lib/plan";
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-01T15:30:00.000Z"));
});
afterEach(() => vi.useRealTimers());

describe("remainingPostsToday", () => {
  it("reports the plan's cap and today's headroom", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ plan: "PRO", trialEndsAt: null });
    prismaMock.scheduledPost.count.mockResolvedValue(43);

    await expect(remainingPostsToday("u1")).resolves.toEqual({
      limit: 60,
      usedToday: 43,
      remaining: 17,
    });
  });

  it("⛳ counts the IDENTICAL rows canCreatePost counts", async () => {
    // Rows created today WITH a video. A videoless planner shell has never
    // metered against postsPerDay on any path, and must not start here.
    prismaMock.user.findUnique.mockResolvedValue({ plan: "LITE", trialEndsAt: null });
    prismaMock.scheduledPost.count.mockResolvedValue(0);

    await remainingPostsToday("u1");
    const batchWhere = prismaMock.scheduledPost.count.mock.calls[0][0];

    prismaMock.scheduledPost.count.mockClear();
    await canCreatePost("u1");
    const gateWhere = prismaMock.scheduledPost.count.mock.calls[0][0];

    expect(batchWhere).toEqual(gateWhere);
  });

  it("⛳ agrees with canCreatePost at the boundary, in both directions", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ plan: "LITE", trialEndsAt: null });

    // One short of the cap: allowed, and exactly one slot left.
    prismaMock.scheduledPost.count.mockResolvedValue(39);
    expect((await canCreatePost("u1")).allowed).toBe(true);
    expect((await remainingPostsToday("u1")).remaining).toBe(1);

    // At the cap: refused, and zero left.
    prismaMock.scheduledPost.count.mockResolvedValue(40);
    expect((await canCreatePost("u1")).allowed).toBe(false);
    expect((await remainingPostsToday("u1")).remaining).toBe(0);
  });

  it("floors at 0 when another path already pushed the day over the cap", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ plan: "LITE", trialEndsAt: null });
    prismaMock.scheduledPost.count.mockResolvedValue(45);
    await expect(remainingPostsToday("u1")).resolves.toMatchObject({ remaining: 0 });
  });

  it("an uncapped plan short-circuits without querying at all", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ plan: "ADMIN", trialEndsAt: null });
    const res = await remainingPostsToday("u1");
    expect(res.remaining).toBe(Infinity);
    expect(prismaMock.scheduledPost.count).not.toHaveBeenCalled();
  });

  it("⛳ fails CLOSED for a missing user, exactly as canCreatePost does", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    await expect(remainingPostsToday("ghost")).resolves.toEqual({
      limit: 0,
      usedToday: 0,
      remaining: 0,
    });
    expect((await canCreatePost("ghost")).allowed).toBe(false);
  });

  // ⚠️ FIXTURE UPDATED, ASSERTION KEPT (2026-08-15). This case used to reach
  // FREE off a past `trialEndsAt` alone. Owner ruling: the trial ends on 5
  // posted videos, not a date — `remainingPostsToday` casts the mocked
  // Prisma row `as EffectivePlanUser` without stripping extra fields, so this
  // call site CAN carry a real count. `trialPostsPublished: 5` represents the
  // finished trial in place of the date that no longer means anything.
  it("resolves the EFFECTIVE plan — a FINISHED trial (5 posts spent) gets FREE's cap, not MAX's", async () => {
    // 135 of production's MAX rows are trial-created; reading the raw column
    // would hand a finished trial a 100/day batch allowance.
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: new Date("2026-08-01T00:00:00.000Z"),
      stripeSubscriptionId: null,
      trialPostsPublished: 5,
    });
    prismaMock.scheduledPost.count.mockResolvedValue(0);
    await expect(remainingPostsToday("u1")).resolves.toMatchObject({ limit: 3 });
  });
});

const IN_SIX_DAYS = new Date(Date.now() + 6 * 24 * 60 * 60 * 1000);

function mockTrialingUser(overrides: Record<string, unknown> = {}) {
  prismaMock.user.findUnique.mockResolvedValue({
    plan: "MAX",
    trialEndsAt: IN_SIX_DAYS,
    stripeSubscriptionId: null,
    trialDecisionMade: false,
    ...overrides,
  });
}

/**
 * `countTrialPostBudgetUsed` issues TWO `scheduledPost.count` calls — settled
 * published + in-flight. Told apart by whether the status set includes
 * PUBLISHED.
 */
function mockTrialBudget(published: number, inFlight = 0) {
  prismaMock.scheduledPost.count.mockImplementation(
    async (args: { where?: { status?: { in?: string[] } } }) => {
      const statuses = args?.where?.status?.in;
      if (!statuses) return 0;
      return statuses.includes("PUBLISHED") ? published : inFlight;
    },
  );
}

describe("remainingTrialPosts", () => {
  it("reports 1 remaining at 4/5 used — the batch-overshoot boundary", async () => {
    mockTrialingUser();
    mockTrialBudget(4);

    await expect(remainingTrialPosts("u1")).resolves.toEqual({
      limit: TRIAL_FREE_POSTS,
      used: 4,
      remaining: 1,
    });
  });

  it("reports 5 remaining on a fresh trial", async () => {
    mockTrialingUser();
    mockTrialBudget(0);

    await expect(remainingTrialPosts("u1")).resolves.toEqual({
      limit: TRIAL_FREE_POSTS,
      used: 0,
      remaining: 5,
    });
  });

  it("reports 0 remaining once the five are spent", async () => {
    mockTrialingUser();
    mockTrialBudget(5);

    await expect(remainingTrialPosts("u1")).resolves.toEqual({
      limit: TRIAL_FREE_POSTS,
      used: 5,
      remaining: 0,
    });
  });

  it("counts in-flight rows against the budget too", async () => {
    mockTrialingUser();
    mockTrialBudget(3, 2);

    await expect(remainingTrialPosts("u1")).resolves.toMatchObject({
      used: 5,
      remaining: 0,
    });
  });

  it("is Infinity for a paying subscriber — no trial cap", async () => {
    mockTrialingUser({ stripeSubscriptionId: "sub_live" });

    await expect(remainingTrialPosts("u1")).resolves.toEqual({
      limit: Infinity,
      used: 0,
      remaining: Infinity,
    });
    expect(prismaMock.scheduledPost.count).not.toHaveBeenCalled();
  });

  it("agrees with canCreatePost at the trial boundary", async () => {
    mockTrialingUser();

    mockTrialBudget(4);
    expect((await remainingTrialPosts("u1")).remaining).toBe(1);
    expect((await canCreatePost("u1")).allowed).toBe(true);

    mockTrialBudget(5);
    expect((await remainingTrialPosts("u1")).remaining).toBe(0);
    expect((await canCreatePost("u1")).allowed).toBe(false);
  });

  it("fails CLOSED for a missing user, exactly as canCreatePost does", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    await expect(remainingTrialPosts("ghost")).resolves.toEqual({
      limit: 0,
      used: 0,
      remaining: 0,
    });
    expect((await canCreatePost("ghost")).allowed).toBe(false);
  });
});
