/**
 * THE TRIAL METER'S WINDOW — `createdAt >= creatorTrialGrantedAt`.
 *
 * ═══ WHY THIS FILE EXISTS, AND WHY IT SURVIVED 2026-08-31 ══════════════════
 * The invariant here is NOT the five-post budget. It is that a creator's
 * PRE-TRIAL history is not attributed to their trial.
 * `scripts/migrate-pre-v2-users-to-trial.ts` grants every pre-V2 creator a
 * fresh trial at cutover; when only the SETTLED half of the meter was scoped
 * to the grant, a creator carrying stale queued rows from before it had them
 * counted as trial commitments, and the API refused their very first post with
 * the false line "you have posted all 5 videos in your free trial" — for
 * videos that predate the trial and, being stale, may never publish at all.
 * The more history an account had, the more certainly it was walled.
 *
 * ⚠️ THE BUDGET NO LONGER REFUSES ANYTHING (owner, 2026-08-31: *"it should be
 * 7 days, theres no 5 posts and the trial is over, the person can use normal
 * api posting, they have enough credits for 5 boosted posts"*), and
 * `countTrialPostBudgetUsed` is deleted with the refusal. The meter SURVIVES
 * as the counter `getPlanStatus` reports (`trial.postsUsed` /
 * `postsRemaining`), and a counter that attributes a year of pre-trial history
 * to a day-old trial is still wrong — it would show a freshly migrated creator
 * "0 of 5 left" on the sidebar. So every case below is RETARGETED from
 * `canCreatePost` (which no longer counts) to `getPlanStatus` (which does),
 * and the "still refuses" half is inverted to "still REPORTS, and never
 * refuses". Nothing is dropped.
 *
 * ⚠️ THE WINDOW IS `createdAt`, MATCHING lib/trial-posts.ts EXACTLY — one meter
 * may not have two windows. `ScheduledPost` has no `publishedAt`; `updatedAt`
 * is bumped by any write (one touch on a legacy row after cutover would
 * re-enter the window and burn a slot); `scheduledAt` is user-settable and
 * backdatable. `createdAt` is `@default(now())` and never rewritten.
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

  // ⬅️ RETARGETED 2026-08-31 from `canCreatePost` to `getPlanStatus`. The
  // admission path takes no post count at all now; the DISPLAY path still
  // does, and the window is what keeps its number honest.
  it("scopes the in-flight query to createdAt >= creatorTrialGrantedAt", async () => {
    // Pinned as a QUERY SHAPE too: the behaviour tests above pass on any fixture
    // where the legacy rows happen to be filtered out, but a refactor that drops
    // the window silently must fail something loud.
    mockUser();
    prismaMock.scheduledPost.count.mockImplementation(countingOver([]));

    await getPlanStatus("u1");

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

  it("every status-filtered trial count carries the SAME window", async () => {
    // Two different windows on one meter would be a worse bug than one wrong
    // window: the halves would disagree about which posts belong to the trial
    // and the sum would be meaningless. (The SETTLED half now rides along in
    // `EFFECTIVE_PLAN_SELECT` as rows rather than a second `count`, so this
    // sweeps whatever status-filtered counts the path does issue.)
    mockUser();
    prismaMock.scheduledPost.count.mockImplementation(countingOver([]));

    await getPlanStatus("u1");

    const windowed = prismaMock.scheduledPost.count.mock.calls
      .map((c) => c[0])
      .filter((a) => a?.where?.status?.in);
    expect(windowed.length).toBeGreaterThan(0);
    for (const call of windowed) {
      expect(call.where.createdAt).toEqual({ gte: GRANTED_NOW });
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE NULL MARKER — identical to the settled path, and fail-SAFE
// ═══════════════════════════════════════════════════════════════════════════
describe("a null creatorTrialGrantedAt counts the whole lifetime, unchanged", () => {
  it("sends NO createdAt filter", async () => {
    // Null is the FRESH-SIGNUP shape (register/auth write `trialEndsAt` and
    // never the marker), whose entire history IS its trial window. Keeping the
    // pre-existing lifetime count means this fix can never make the meter read
    // HIGHER than before, so it cannot itself lock anybody out.
    mockUser({ creatorTrialGrantedAt: null });
    prismaMock.scheduledPost.count.mockImplementation(countingOver([]));

    await getPlanStatus("u1");

    const windowed = prismaMock.scheduledPost.count.mock.calls
      .map((c) => c[0])
      .filter((a) => a?.where?.status?.in);
    expect(windowed.length).toBeGreaterThan(0);
    for (const call of windowed) {
      expect(call.where.createdAt).toBeUndefined();
    }
  });

  // ⬅️ INVERTED 2026-08-31, NOT DELETED. It read "still REFUSES a null-marker
  // account holding 5 in-flight rows of any age". Nothing refuses on a post
  // count any more, so what survives is the half this case was really pinning:
  // the lifetime count for a null marker still METERS, i.e. those five rows
  // are reported as spent rather than silently dropped.
  it("still COUNTS a null-marker account's 5 in-flight rows of any age", async () => {
    mockUser({ creatorTrialGrantedAt: null });
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver(rows(TRIAL_FREE_POSTS, "SCHEDULED", LONG_AGO)),
    );

    const status = await getPlanStatus("u1");
    expect(status?.trial.postsUsed).toBe(TRIAL_FREE_POSTS);
    expect(status?.trial.postsRemaining).toBe(0);

    // …and it is a COUNTER, not a gate: the post still goes through.
    mockUser({ creatorTrialGrantedAt: null });
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver(rows(TRIAL_FREE_POSTS, "SCHEDULED", LONG_AGO)),
    );
    expect((await canCreatePost("u1")).allowed).toBe(true);
  });

  it("treats a MISSING marker column the same as null", async () => {
    // A `select` that forgets the column, or a user row read before the
    // migration added it, must not silently make the counter read zero.
    mockUser({ creatorTrialGrantedAt: undefined });
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver(rows(TRIAL_FREE_POSTS, "PENDING_APPROVAL", LONG_AGO)),
    );

    expect((await getPlanStatus("u1"))?.trial.postsUsed).toBe(TRIAL_FREE_POSTS);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE OTHER DIRECTION — the meter must still METER
// ═══════════════════════════════════════════════════════════════════════════
//
// ⬅️ RETARGETED 2026-08-31. These cases asserted a REFUSAL at five; the owner
// deleted that refusal. What they were really protecting is that the window
// does not swallow the trial's OWN posts — a meter that stops counting is a
// worse bug than one that over-counts, because it makes the counter useless
// and would have made the old gate infinite. Same fixtures, same boundary,
// asserted against the number the creator is SHOWN.
describe("a genuinely in-trial creator's in-flight posts still DO count", () => {
  const GRANTED_TWO_DAYS_AGO = new Date(Date.now() - 2 * DAY);
  const SINCE_GRANT = new Date(Date.now() - DAY);

  it("reports 5 used when 5 are queued INSIDE the trial window", async () => {
    // Day 1 of a real trial: nothing has settled and every slot is committed.
    mockUser({ creatorTrialGrantedAt: GRANTED_TWO_DAYS_AGO });
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver(rows(TRIAL_FREE_POSTS, "SCHEDULED", SINCE_GRANT)),
    );

    const status = await getPlanStatus("u1");
    expect(status?.trial.postsUsed).toBe(TRIAL_FREE_POSTS);
    expect(status?.trial.postsRemaining).toBe(0);
  });

  it("⛔ and STILL admits the 6th — the counter is not a gate", async () => {
    // ⛳ THE OWNER'S CASE, at the in-flight boundary this file owns.
    mockUser({ creatorTrialGrantedAt: GRANTED_TWO_DAYS_AGO });
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver(rows(TRIAL_FREE_POSTS, "SCHEDULED", SINCE_GRANT)),
    );

    const result = await canCreatePost("u1");
    expect(result.allowed).toBe(true);
  });

  it("reports 4 used when only 4 are queued inside the window", async () => {
    mockUser({ creatorTrialGrantedAt: GRANTED_TWO_DAYS_AGO });
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver(rows(TRIAL_FREE_POSTS - 1, "SCHEDULED", SINCE_GRANT)),
    );

    expect((await getPlanStatus("u1"))?.trial.postsUsed).toBe(TRIAL_FREE_POSTS - 1);
    expect((await canCreatePost("u1")).allowed).toBe(true);
  });

  it("adds the two halves: legacy rows ignored, in-window rows summed", async () => {
    // 4 pre-grant queued rows (ignored) + 3 published + 2 queued since the
    // grant = 5. The pre-grant PUBLISHED rows are dropped by the row-level
    // window in `countTrialPostsPublished` (lib/trial-gate.ts), which reads
    // `scheduledPosts` off the user row — supplied here so this really does
    // exercise both halves.
    mockUser({
      creatorTrialGrantedAt: GRANTED_TWO_DAYS_AGO,
      scheduledPosts: [
        ...rows(4, "PUBLISHED", LONG_AGO),
        ...rows(3, "PUBLISHED", SINCE_GRANT),
      ].map((r) => ({ createdAt: r.createdAt })),
    });
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver([
        ...rows(4, "SCHEDULED", LONG_AGO),
        ...rows(2, "PENDING_APPROVAL", SINCE_GRANT),
      ]),
    );

    const status = await getPlanStatus("u1");
    expect(status?.trial.postsUsed).toBe(TRIAL_FREE_POSTS);
    expect(status?.trial.postsRemaining).toBe(0);
  });

  it("reports 4 on the same mixed fixture with one fewer queued row", async () => {
    mockUser({
      creatorTrialGrantedAt: GRANTED_TWO_DAYS_AGO,
      scheduledPosts: [
        ...rows(4, "PUBLISHED", LONG_AGO),
        ...rows(3, "PUBLISHED", SINCE_GRANT),
      ].map((r) => ({ createdAt: r.createdAt })),
    });
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver([
        ...rows(4, "SCHEDULED", LONG_AGO),
        ...rows(1, "PENDING_APPROVAL", SINCE_GRANT),
      ]),
    );

    expect((await getPlanStatus("u1"))?.trial.postsUsed).toBe(TRIAL_FREE_POSTS - 1);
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
  it("counts a QUEUED trial post as spent in the counter, and still admits", async () => {
    // AFTER `GRANTED_NOW`, so these five really are this trial's commitments.
    // ⬅️ THE GATE HALF INVERTED 2026-08-31: the counter still reads 5 of 5, and
    // the API now says yes — because a trialing creator's posting is free.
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
    expect(gate.allowed).toBe(true);
  });
});
