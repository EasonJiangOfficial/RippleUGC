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

import { canCreatePost, remainingPostsToday } from "@/lib/plan";

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-01T15:30:00.000Z"));
});
afterEach(() => vi.useRealTimers());

describe("remainingPostsToday", () => {
  it("reports the plan's cap and today's headroom", async () => {
    // ⬅️ Was PRO at 60/day until 2026-10-21; the pre-V2 ladder puts MAX at 40
    // and PRO at 10, so MAX keeps a real headroom figure to assert.
    prismaMock.user.findUnique.mockResolvedValue({ plan: "MAX", trialEndsAt: null });
    prismaMock.scheduledPost.count.mockResolvedValue(23);

    await expect(remainingPostsToday("u1")).resolves.toEqual({
      limit: 40,
      usedToday: 23,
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

  // 2026-10-23 ruling: a new Lite posts 5 a day; a legacy-flagged Lite keeps 40.
  it.each([
    ["a new Lite subscriber", { plan: "LITE", trialEndsAt: null }, 5],
    ["a legacy Lite subscriber", { plan: "LITE", trialEndsAt: null, liteLegacyLimits: true }, 40],
  ] as const)("⛳ agrees with canCreatePost at the boundary, in both directions: %s", async (_who, row, cap) => {
    prismaMock.user.findUnique.mockResolvedValue(row);

    // One short of the cap: allowed, and exactly one slot left.
    prismaMock.scheduledPost.count.mockResolvedValue(cap - 1);
    expect((await canCreatePost("u1")).allowed).toBe(true);
    expect((await remainingPostsToday("u1")).remaining).toBe(1);

    // At the cap: refused, and zero left.
    prismaMock.scheduledPost.count.mockResolvedValue(cap);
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

/**
 * ═══ THE TRIAL POST CAP IS GONE — WHAT REPLACED ITS COVERAGE ═══════════════
 *
 * This file carried a `describe("remainingTrialPosts")` with seven cases
 * pinning a five-post ceiling: 1 remaining at 4/5, 0 once spent, in-flight
 * rows counted, Infinity for a subscriber, agreement with `canCreatePost` at
 * the boundary, fail-closed for a ghost user. Owner, 2026-08-31: *"what do you
 * mean whichever one comes first, it should be 7 days, theres no 5 posts and
 * the trial is over, the person can use normal api posting, they have enough
 * credits for 5 boosted posts"*.
 *
 * `remainingTrialPosts` (and `TrialPostAllowance`, `trialPostBudgetExtraReason`
 * and `countTrialPostBudgetUsed` with it) existed for ONE job: giving
 * `POST /api/posts/batch-plan` the QUANTITY of trial slots left, so a yes/no
 * gate at 4/5 could not admit a 50-item batch. With no five to overshoot the
 * function has no question to answer, so it is deleted rather than left
 * returning a number nobody may act on.
 *
 * ⛔ THE COVERAGE IS NOT DELETED WITH IT. What those cases really protected —
 * "a trialing creator is not silently handed unlimited posting, and a lapsed
 * one is refused" — is asserted below against the rule that survived. The
 * fail-closed ghost-user case moves here verbatim.
 */
describe("the trial no longer caps posting — the clock does", () => {
  it("a trialing creator with five published videos may still post", async () => {
    // ⛳ THE OWNER'S OWN CASE. Publishing on the API rail is free on every
    // plan, so five settled posts cannot refuse the sixth.
    mockTrialingUser();
    mockTrialBudget(5);
    expect((await canCreatePost("u1")).allowed).toBe(true);
  });

  it("…and at fifty published videos too — publication is not a budget", async () => {
    mockTrialingUser();
    mockTrialBudget(50);
    expect((await canCreatePost("u1")).allowed).toBe(true);
  });

  it("⛔ takes NO post-budget count to decide — the query is gone, not just ignored", async () => {
    // The advisory-locked settled+in-flight read cost two `count` calls on
    // every single-post create. A count whose answer cannot change the verdict
    // is pure latency, and its absence is what proves the gate is the clock.
    mockTrialingUser();
    mockTrialBudget(5);
    prismaMock.scheduledPost.count.mockClear();
    await canCreatePost("u1");
    const statuses: string[][] = prismaMock.scheduledPost.count.mock.calls
      .map((c: unknown[]) => (c[0] as { where?: { status?: { in?: string[] } } })?.where?.status?.in)
      .filter((set: string[] | undefined): set is string[] => Boolean(set));
    expect(
      statuses.some((set) => set.includes("PUBLISHED")),
      "canCreatePost is still metering the trial post budget",
    ).toBe(false);
  });

  it("a LAPSED trial is still refused — on the clock", async () => {
    mockTrialingUser({ trialEndsAt: new Date(Date.now() - 24 * 60 * 60 * 1000) });
    mockTrialBudget(0);
    const res = await canCreatePost("u1");
    expect(res.allowed).toBe(false);
    // …and the refusal names the days, not a post count.
    const reason = res.allowed === false ? res.reason : "";
    expect(reason).toMatch(/free trial has ended/i);
    expect(reason).not.toMatch(/posted all/i);
  });

  it("fails CLOSED for a missing user", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    expect((await canCreatePost("ghost")).allowed).toBe(false);
  });
});

/**
 * Review m1. A full admin (`adminRole` ADMIN) resolves to MAX for features,
 * and MAX is back to 40 posts a day (2026-10-21). Before V2 a staff account was
 * the ADMIN plan, unlimited, and the deal cap already keeps that exemption
 * (`campaignCapFor`), so the posting cap keeps it too, in BOTH meters.
 */
describe("a full admin is never posting-capped", () => {
  it.each(["PRO", "MAX", "FREE"])("stored plan %s, 500 posts today: allowed, and unlimited headroom", async (plan) => {
    prismaMock.user.findUnique.mockResolvedValue({ plan, adminRole: "ADMIN", trialEndsAt: null, trialDecisionMade: true });
    prismaMock.scheduledPost.count.mockResolvedValue(500);

    expect(await canCreatePost("admin")).toEqual({ allowed: true });
    expect(await remainingPostsToday("admin")).toEqual({ limit: Infinity, usedToday: 0, remaining: Infinity });
  });

  it("a non-admin MAX creator is still capped at 40", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ plan: "MAX", adminRole: null, trialEndsAt: null });
    prismaMock.scheduledPost.count.mockResolvedValue(40);

    expect((await canCreatePost("u1")).allowed).toBe(false);
    expect((await remainingPostsToday("u1")).remaining).toBe(0);
  });
});
