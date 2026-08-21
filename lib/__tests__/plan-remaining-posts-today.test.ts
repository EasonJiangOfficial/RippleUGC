/**
 * `remainingPostsToday` (lib/plan.ts) — the day cap as a NUMBER.
 *
 * It exists so a BATCH can be quoted before the first row is minted:
 * `canCreatePost` answers "may I create ONE more?", so a creator with three
 * left who submits ten succeeds three times and is refused seven, having
 * already committed three posts they cannot undo in one press.
 *
 * THE PROPERTY THAT MATTERS: it is THE SAME ARITHMETIC as `canCreatePost`,
 * never a second rule. Every test below either pins that equivalence or pins
 * one of the three answers a quote (unlike a verdict) has to make safely —
 * `null` for uncapped, `0` for an unknown user, and never a negative number.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, requireSessionMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn(), update: vi.fn() },
    scheduledPost: { count: vi.fn() },
    campaign: { count: vi.fn() },
    connectedAccount: { updateMany: vi.fn() },
  },
  requireSessionMock: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));
vi.mock("@/lib/stripe", () => ({ stripe: {}, planForPriceId: vi.fn() }));

import {
  EFFECTIVE_PLAN_SELECT,
  PLAN_LIMITS,
  canCreatePost,
  remainingPostsToday,
} from "@/lib/plan";

/** A settled, non-trial user on `plan`. */
function user(plan: string) {
  return {
    plan,
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: true,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("remainingPostsToday — the number, not the verdict", () => {
  it("quotes the untouched day cap", async () => {
    prismaMock.user.findUnique.mockResolvedValue(user("FREE"));
    prismaMock.scheduledPost.count.mockResolvedValue(0);
    await expect(remainingPostsToday("u1")).resolves.toBe(
      PLAN_LIMITS.FREE.postsPerDay,
    );
  });

  it("subtracts what was already posted today", async () => {
    prismaMock.user.findUnique.mockResolvedValue(user("PRO"));
    prismaMock.scheduledPost.count.mockResolvedValue(7);
    await expect(remainingPostsToday("u1")).resolves.toBe(
      PLAN_LIMITS.PRO.postsPerDay - 7,
    );
  });

  it("⛳ a used-up day is 0, and the batch gate reads 0 as a refusal", async () => {
    prismaMock.user.findUnique.mockResolvedValue(user("FREE"));
    prismaMock.scheduledPost.count.mockResolvedValue(
      PLAN_LIMITS.FREE.postsPerDay,
    );
    await expect(remainingPostsToday("u1")).resolves.toBe(0);
  });

  it("⛳ NEVER returns a negative number, even past the cap", async () => {
    // A creator can end up over the cap (an operator downgrade, a backfill).
    // A negative quote would make `videoCount - remaining` a LARGER allowance
    // in any caller that adds it, so the floor is the whole point.
    prismaMock.user.findUnique.mockResolvedValue(user("FREE"));
    prismaMock.scheduledPost.count.mockResolvedValue(
      PLAN_LIMITS.FREE.postsPerDay + 9,
    );
    await expect(remainingPostsToday("u1")).resolves.toBe(0);
  });

  it("an uncapped plan is `null`, and does not even count", async () => {
    prismaMock.user.findUnique.mockResolvedValue(user("ADMIN"));
    await expect(remainingPostsToday("u1")).resolves.toBeNull();
    // `null` means "no quote to make". Counting rows to reach it would be a
    // query per roster fetch for an answer that cannot change.
    expect(prismaMock.scheduledPost.count).not.toHaveBeenCalled();
  });

  it("a CAPPED top tier still quotes a number — MAX is not uncapped", async () => {
    prismaMock.user.findUnique.mockResolvedValue(user("MAX"));
    prismaMock.scheduledPost.count.mockResolvedValue(1);
    await expect(remainingPostsToday("u1")).resolves.toBe(
      PLAN_LIMITS.MAX.postsPerDay - 1,
    );
  });

  it("⛳ an unknown user is 0 remaining, matching canCreatePost's refusal", async () => {
    // NOT `null`: null is "uncapped" downstream, so a missing row failing open
    // would hand an unknown user an unlimited batch.
    prismaMock.user.findUnique.mockResolvedValue(null);
    await expect(remainingPostsToday("ghost")).resolves.toBe(0);
    prismaMock.user.findUnique.mockResolvedValue(null);
    await expect(canCreatePost("ghost")).resolves.toEqual({
      allowed: false,
      reason: "User not found",
    });
  });

  it("an unreadable plan quotes nothing rather than throwing inside a GET", async () => {
    // This function rides along in the editor-roster GET; it must not turn a
    // roster fetch into a 500, and it must not invent a refusal the real gate
    // (`canCreatePost`) would not make.
    prismaMock.user.findUnique.mockResolvedValue(user("LEGACY_TIER"));
    await expect(remainingPostsToday("u1")).resolves.toBeNull();
  });

  it("an expired undecided trial is quoted at the FREE cap, not MAX", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    prismaMock.scheduledPost.count.mockResolvedValue(1);
    await expect(remainingPostsToday("u1")).resolves.toBe(
      PLAN_LIMITS.FREE.postsPerDay - 1,
    );
  });

  it("⛳ counts exactly what canCreatePost counts — rows WITH a video, today", async () => {
    // A batch group is raw clips and no finished cut (`videoId = null`), so it
    // costs zero quota here. If this filter ever drifts from `canCreatePost`'s,
    // the number shown before the press and the rule enforced after it become
    // two different rules.
    prismaMock.user.findUnique.mockResolvedValue(user("FREE"));
    prismaMock.scheduledPost.count.mockResolvedValue(1);
    await remainingPostsToday("u1");
    const quoteArgs = prismaMock.scheduledPost.count.mock.calls[0]?.[0];

    prismaMock.scheduledPost.count.mockClear();
    prismaMock.user.findUnique.mockResolvedValue(user("FREE"));
    prismaMock.scheduledPost.count.mockResolvedValue(1);
    await canCreatePost("u1");
    const gateArgs = prismaMock.scheduledPost.count.mock.calls[0]?.[0];

    expect(quoteArgs).toEqual(gateArgs);
    expect(quoteArgs).toEqual({
      where: {
        userId: "u1",
        videoId: { not: null },
        createdAt: { gte: expect.any(Date), lt: expect.any(Date) },
      },
    });
  });

  it("reads the full effective-plan surface, so a payer is never downgraded", async () => {
    prismaMock.user.findUnique.mockResolvedValue(user("PRO"));
    prismaMock.scheduledPost.count.mockResolvedValue(0);
    await remainingPostsToday("u1");
    expect(prismaMock.user.findUnique).toHaveBeenCalledWith({
      where: { id: "u1" },
      select: EFFECTIVE_PLAN_SELECT,
    });
  });
});
