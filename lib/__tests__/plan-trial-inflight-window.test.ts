/**
 * THE TRIAL METER'S **SECOND** COUNTING PATH — the in-flight half of
 * `canCreatePost`, scoped to the trial window.
 *
 * ═══ WHY THIS FILE EXISTS ══════════════════════════════════════════════════
 * The trial budget is metered by TWO counts that are added together in
 * `countTrialPostBudgetUsed` (lib/plan.ts):
 *
 *   SETTLED   `countTrialPostsPublished` (lib/trial-posts.ts) — PUBLISHED /
 *             PARTIALLY_PUBLISHED. Scoped to `createdAt >= creatorTrialGrantedAt`.
 *   IN-FLIGHT SCHEDULED / PENDING_APPROVAL / PUBLISHING — "a slot is spoken
 *             for". THIS one was still a LIFETIME count.
 *
 * Scoping only the settled half left the lockout alive behind a second door.
 * `scripts/migrate-pre-v2-users-to-trial.ts` grants every pre-V2 creator a
 * fresh trial at cutover; a creator carrying stale queued rows from before
 * that grant had them counted as trial commitments, `needsTrialDecision` fired
 * on the USAGE trigger at their very first post attempt, and the API refused
 * with the false line "you have posted all 5 videos in your free trial" — for
 * videos that predate the trial and, being stale, may never publish at all.
 * The more history an account had, the more certainly it was walled.
 *
 * ⚠️ THE WINDOW IS `createdAt`, MATCHING lib/trial-posts.ts EXACTLY — one meter
 * may not have two windows. `ScheduledPost` has no `publishedAt`; `updatedAt`
 * is bumped by any write (one touch on a legacy row after cutover would
 * re-enter the window and burn a slot); `scheduledAt` is user-settable and
 * backdatable. `createdAt` is `@default(now())` and never rewritten.
 *
 * ⚠️ AND THE FIX MAY NOT SWING THE OTHER WAY. A meter that stops counting is a
 * WORSE bug than one that over-counts: it hands every trialing creator
 * unlimited free posts. The "still counts" suite below is not padding — it is
 * the half of the contract that protects the revenue.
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

import { canCreatePost, getPlanStatus } from "@/lib/plan";
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";

const DAY = 24 * 60 * 60 * 1000;
const IN_SIX_DAYS = new Date(Date.now() + 6 * DAY);
/** Cutover: the migration script stamped the grant a moment ago. */
const GRANTED_NOW = new Date(Date.now() - 60_000);
/** A year of honest use, all of it BEFORE the trial was granted. */
const LONG_AGO = new Date(Date.now() - 365 * DAY);

const IN_FLIGHT = ["SCHEDULED", "PENDING_APPROVAL", "PUBLISHING"] as const;

interface FakePost {
  status: string;
  createdAt: Date;
}

const rows = (n: number, status: string, createdAt: Date): FakePost[] =>
  Array.from({ length: n }, () => ({ status, createdAt }));

/**
 * A `scheduledPost.count` double that HONOURS the where clause it is given, so
 * these tests prove behaviour rather than assert query shape. The daily-quota
 * count carries no `status` filter and is not the trial meter — it reads 0.
 */
function countingOver(fixture: readonly FakePost[]) {
  return async (args: {
    where?: { status?: { in?: string[] }; createdAt?: { gte?: Date } };
  }) => {
    const statuses = args?.where?.status?.in;
    if (!statuses) return 0;
    const gte = args.where?.createdAt?.gte;
    return fixture.filter(
      (r) =>
        statuses.includes(r.status) &&
        (!gte || r.createdAt.getTime() >= gte.getTime()),
    ).length;
  };
}

/**
 * One `findUnique` double serves both reads `canCreatePost` makes — the
 * `EFFECTIVE_PLAN_SELECT` row and the one-column `creatorTrialGrantedAt`
 * lookup — because a Prisma mock does not apply `select`.
 */
function mockUser(overrides: Record<string, unknown> = {}) {
  prismaMock.user.findUnique.mockResolvedValue({
    plan: "MAX",
    planExpiresAt: null,
    trialEndsAt: IN_SIX_DAYS,
    trialCampaignsUsed: 0,
    trialDecisionMade: false,
    stripeSubscriptionId: null,
    managedByVa: null,
    creatorTrialGrantedAt: GRANTED_NOW,
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.campaign.count.mockResolvedValue(0);
  prismaMock.user.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.scheduledPost.count.mockResolvedValue(0);
});

// ═══════════════════════════════════════════════════════════════════════════
// THE REGRESSION
// ═══════════════════════════════════════════════════════════════════════════
describe("a migrated creator with pre-migration in-flight rows is NOT walled", () => {
  it("admits the first post when 6 stale queued rows predate the trial grant", async () => {
    // The exact production shape: a pre-V2 creator whose queue still holds six
    // rows from before cutover, granted a fresh trial seconds ago. They have
    // consumed NOTHING of this trial. Unscoped, the in-flight count reads 6,
    // clears TRIAL_FREE_POSTS, and refuses their very first post.
    mockUser();
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver([
        ...rows(2, "SCHEDULED", LONG_AGO),
        ...rows(2, "PENDING_APPROVAL", LONG_AGO),
        ...rows(2, "PUBLISHING", LONG_AGO),
      ]),
    );

    const result = await canCreatePost("u1");

    expect(result.allowed).toBe(true);
  });

  it("does not tell them they posted all 5 videos of a trial they just got", async () => {
    mockUser();
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver(rows(TRIAL_FREE_POSTS + 1, "SCHEDULED", LONG_AGO)),
    );

    const result = await canCreatePost("u1");
    const reason = result.allowed === false ? result.reason : "";

    expect(result.allowed).toBe(true);
    expect(reason).not.toMatch(/posted all/i);
  });

  it("scopes the in-flight query to createdAt >= creatorTrialGrantedAt", async () => {
    // Pinned as a QUERY SHAPE too: the behaviour tests above pass on any fixture
    // where the legacy rows happen to be filtered out, but a refactor that drops
    // the window silently must fail something loud.
    mockUser();
    prismaMock.scheduledPost.count.mockImplementation(countingOver([]));

    await canCreatePost("u1");

    const inFlightCall = prismaMock.scheduledPost.count.mock.calls
      .map((c) => c[0])
      .find(
        (a) => a?.where?.status?.in && !a.where.status.in.includes("PUBLISHED"),
      );
    expect(inFlightCall).toBeDefined();
    expect([...inFlightCall.where.status.in].sort()).toEqual([
      "PENDING_APPROVAL",
      "PUBLISHING",
      "SCHEDULED",
    ]);
    expect(inFlightCall.where.createdAt).toEqual({ gte: GRANTED_NOW });
  });

  it("uses the SAME window the settled half uses — one meter, one window", async () => {
    // Two different windows on one meter would be a worse bug than one wrong
    // window: the two halves would disagree about which posts belong to the
    // trial, and the sum would be meaningless.
    mockUser();
    prismaMock.scheduledPost.count.mockImplementation(countingOver([]));

    await canCreatePost("u1");

    const windowed = prismaMock.scheduledPost.count.mock.calls
      .map((c) => c[0])
      .filter((a) => a?.where?.status?.in);
    expect(windowed).toHaveLength(2);
    for (const call of windowed) {
      expect(call.where.createdAt).toEqual({ gte: GRANTED_NOW });
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE NULL MARKER — identical to the settled path, and fail-SAFE
// ═══════════════════════════════════════════════════════════════════════════
describe("a null creatorTrialGrantedAt counts the whole lifetime, unchanged", () => {
  it("sends NO createdAt filter on either half", async () => {
    // Null is the FRESH-SIGNUP shape (register/auth write `trialEndsAt` and
    // never the marker), whose entire history IS its trial window. Keeping the
    // pre-existing lifetime count means this fix can never make the meter read
    // HIGHER than before, so it cannot itself lock anybody out.
    mockUser({ creatorTrialGrantedAt: null });
    prismaMock.scheduledPost.count.mockImplementation(countingOver([]));

    await canCreatePost("u1");

    const windowed = prismaMock.scheduledPost.count.mock.calls
      .map((c) => c[0])
      .filter((a) => a?.where?.status?.in);
    expect(windowed).toHaveLength(2);
    for (const call of windowed) {
      expect(call.where.createdAt).toBeUndefined();
    }
  });

  it("still refuses a null-marker account holding 5 in-flight rows of any age", async () => {
    mockUser({ creatorTrialGrantedAt: null });
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver(rows(TRIAL_FREE_POSTS, "SCHEDULED", LONG_AGO)),
    );

    const result = await canCreatePost("u1");

    expect(result.allowed).toBe(false);
    expect(result.allowed === false && result.reason).toMatch(
      /posted all 5 videos in your free trial/i,
    );
  });

  it("treats a MISSING marker column the same as null", async () => {
    // A `select` that forgets the column, or a user row read before the
    // migration added it, must not silently become "unlimited trial".
    mockUser({ creatorTrialGrantedAt: undefined });
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver(rows(TRIAL_FREE_POSTS, "PENDING_APPROVAL", LONG_AGO)),
    );

    expect((await canCreatePost("u1")).allowed).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE OTHER DIRECTION — the meter must still METER
// ═══════════════════════════════════════════════════════════════════════════
describe("a genuinely in-trial creator's in-flight posts still DO count", () => {
  const GRANTED_TWO_DAYS_AGO = new Date(Date.now() - 2 * DAY);
  const SINCE_GRANT = new Date(Date.now() - DAY);

  it("refuses the 6th when 5 are queued INSIDE the trial window", async () => {
    // Day 1 of a real trial: nothing has settled and every slot is committed.
    // Admitting a sixth is how one trial delivers a hundred posts.
    mockUser({ creatorTrialGrantedAt: GRANTED_TWO_DAYS_AGO });
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver(rows(TRIAL_FREE_POSTS, "SCHEDULED", SINCE_GRANT)),
    );

    const result = await canCreatePost("u1");

    expect(result.allowed).toBe(false);
    expect(result.allowed === false && result.reason).toMatch(
      /posted all 5 videos in your free trial/i,
    );
  });

  it("still admits the 5th when only 4 are queued inside the window", async () => {
    mockUser({ creatorTrialGrantedAt: GRANTED_TWO_DAYS_AGO });
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver(rows(TRIAL_FREE_POSTS - 1, "SCHEDULED", SINCE_GRANT)),
    );

    expect((await canCreatePost("u1")).allowed).toBe(true);
  });

  it("adds the two halves: legacy rows ignored, in-window rows summed", async () => {
    // 4 pre-grant rows (ignored) + 3 published + 2 queued since the grant = 5.
    mockUser({ creatorTrialGrantedAt: GRANTED_TWO_DAYS_AGO });
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver([
        ...rows(4, "SCHEDULED", LONG_AGO),
        ...rows(4, "PUBLISHED", LONG_AGO),
        ...rows(3, "PUBLISHED", SINCE_GRANT),
        ...rows(2, "PENDING_APPROVAL", SINCE_GRANT),
      ]),
    );

    const result = await canCreatePost("u1");

    expect(result.allowed).toBe(false);
    expect(result.allowed === false && result.reason).toMatch(
      /posted all 5 videos in your free trial/i,
    );
  });

  it("admits at 4 of the same mixed fixture — the boundary is real, not accidental", async () => {
    mockUser({ creatorTrialGrantedAt: GRANTED_TWO_DAYS_AGO });
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver([
        ...rows(4, "SCHEDULED", LONG_AGO),
        ...rows(4, "PUBLISHED", LONG_AGO),
        ...rows(3, "PUBLISHED", SINCE_GRANT),
        ...rows(1, "PENDING_APPROVAL", SINCE_GRANT),
      ]),
    );

    expect((await canCreatePost("u1")).allowed).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE TWO PATHS AGREE
// ═══════════════════════════════════════════════════════════════════════════
describe("both counting paths ignore the same pre-migration history", () => {
  it("reports 0 used AND admits the post, on one shared fixture", async () => {
    // ⬅️ COMMENT CORRECTED 2026-08-28. `getPlanStatus` is the DISPLAY path and
    // `canCreatePost` is the ADMISSION path, and they no longer count
    // DIFFERENT things: both are settled + in-flight, over the same window.
    // They used to differ in WHAT they counted, which is the defect the case
    // below pins — a creator holding five queued posts was shown "5 of 5 left"
    // on a page whose Post button the API refuses. Same window AND same set.
    const fixture = [
      ...rows(9, "PUBLISHED", LONG_AGO),
      ...rows(6, "SCHEDULED", LONG_AGO),
    ];

    mockUser();
    prismaMock.scheduledPost.count.mockImplementation(countingOver(fixture));
    const status = await getPlanStatus("u1");

    mockUser();
    prismaMock.scheduledPost.count.mockImplementation(countingOver(fixture));
    const gate = await canCreatePost("u1");

    expect(status?.trial.postsUsed).toBe(0);
    expect(status?.trial.postsRemaining).toBe(TRIAL_FREE_POSTS);
    expect(status?.needsDecision).toBe(false);
    expect(gate.allowed).toBe(true);
  });

  /**
   * ⬅️ ADDED 2026-08-28 — the other half of "the two paths agree", and the one
   * that was broken. The sidebar's counter came from `trialPostsPublished`
   * (SETTLED rows only) while `canCreatePost` admits against settled +
   * IN-FLIGHT, so a creator who had queued all five of their trial videos and
   * published none was told "5 of your 5 free videos left" while every new
   * post was refused with "you have posted all 5 videos in your free trial".
   */
  it("counts a QUEUED trial post as spent on BOTH paths", async () => {
    // AFTER `GRANTED_NOW`, so these five really are this trial's commitments.
    const AFTER_GRANT = new Date(Date.now() - 30_000);
    const fixture = rows(TRIAL_FREE_POSTS, "SCHEDULED", AFTER_GRANT);

    mockUser();
    prismaMock.scheduledPost.count.mockImplementation(countingOver(fixture));
    const status = await getPlanStatus("u1");

    mockUser();
    prismaMock.scheduledPost.count.mockImplementation(countingOver(fixture));
    const gate = await canCreatePost("u1");

    expect(status?.trial.postsUsed).toBe(TRIAL_FREE_POSTS);
    expect(status?.trial.postsRemaining).toBe(0);
    expect(gate.allowed).toBe(false);
  });
});
