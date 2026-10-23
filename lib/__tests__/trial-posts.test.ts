/**
 * lib/trial-posts.ts — "5 POSTS ACTUALLY POSTED", pinned.
 *
 * The owner's 2026-08-13 ruling turns on three words: *"5 posts actually
 * posted"*. This file pins what "actually posted" means, because every way of
 * getting it wrong charges a creator for something they did not receive:
 *
 *   · a post merely CREATED or SCHEDULED must not count — it may never run;
 *   · a FAILED publish must not count — that is OUR failure, not their post;
 *   · a published post MUST count;
 *   · one video fanned out to FOUR platforms is ONE post, not four.
 *
 * The last one is the reason the old credit-funded design needed a
 * `TRIAL_PLATFORM_COUNT` multiplier and this one does not: fan-out lives in
 * `ScheduledPostTarget`, and the trial counts `ScheduledPost`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    scheduledPost: { count: vi.fn() },
    // The trial WINDOW comes from `User.creatorTrialGrantedAt`, so the counter
    // reads one column off the user row before it counts.
    user: { findUnique: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  countTrialPostsPublished,
  TRIAL_COUNTED_POST_STATUSES,
} from "@/lib/trial-posts";
import { needsTrialDecision, TRIAL_FREE_POSTS } from "@/lib/trial-gate";

/** A creator mid-trial: no subscription, five days left, undecided. */
const trialing = (trialPostsPublished: number) => ({
  plan: "MAX",
  stripeSubscriptionId: null,
  trialEndsAt: new Date(Date.now() + 5 * 86_400_000),
  trialDecisionMade: false,
  trialPostsPublished,
});

/**
 * A `scheduledPost.count` double that actually HONOURS the where clause, so a
 * window test proves behaviour instead of asserting query shape.
 */
interface FakePost {
  status: string;
  createdAt: Date;
}
function countingOver(rows: readonly FakePost[]) {
  return async (args: {
    where: { status: { in: string[] }; createdAt?: { gte: Date } };
  }) =>
    rows.filter(
      (r) =>
        args.where.status.in.includes(r.status) &&
        (!args.where.createdAt ||
          r.createdAt.getTime() >= args.where.createdAt.gte.getTime()),
    ).length;
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.scheduledPost.count.mockResolvedValue(0);
  // Default: no grant marker — see the null-case suite below for why that
  // deliberately means "count the whole lifetime".
  prismaMock.user.findUnique.mockResolvedValue({ creatorTrialGrantedAt: null });
});

describe("the counted status set IS the definition", () => {
  it("counts exactly PUBLISHED and PARTIALLY_PUBLISHED", () => {
    expect([...TRIAL_COUNTED_POST_STATUSES].sort()).toEqual([
      "PARTIALLY_PUBLISHED",
      "PUBLISHED",
    ]);
  });

  it.each([
    ["PENDING_APPROVAL", "drafted — nothing left Ripple"],
    ["SCHEDULED", "queued for later, may never run"],
    ["PUBLISHING", "in flight; may FAIL seconds later"],
    ["FAILED", "OUR failure — must never burn a trial slot"],
    ["CANCELLED", "withdrawn before it ran"],
    ["REJECTED", "refused at review"],
  ])("does NOT count %s (%s)", (status) => {
    expect([...TRIAL_COUNTED_POST_STATUSES]).not.toContain(status);
  });

  it("filters on userId AND the status set, never on userId alone", async () => {
    // A query missing the status filter would count drafts and cancellations,
    // silently ending a trial that had published nothing.
    await countTrialPostsPublished("u1");

    expect(prismaMock.scheduledPost.count).toHaveBeenCalledTimes(1);
    expect(prismaMock.scheduledPost.count.mock.calls[0][0]).toEqual({
      where: {
        userId: "u1",
        status: { in: [...TRIAL_COUNTED_POST_STATUSES] },
      },
    });
  });

  it("uses the caller's transaction when one is passed", async () => {
    // So the count and whatever it gates read one snapshot.
    const tx = {
      scheduledPost: { count: vi.fn().mockResolvedValue(3) },
      // The window lookup rides the SAME client, or the count and the grant
      // marker could be read from two different snapshots.
      user: {
        findUnique: vi.fn().mockResolvedValue({ creatorTrialGrantedAt: null }),
      },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const n = await countTrialPostsPublished("u1", tx as any);

    expect(n).toBe(3);
    expect(tx.scheduledPost.count).toHaveBeenCalledTimes(1);
    expect(tx.user.findUnique).toHaveBeenCalledTimes(1);
    expect(prismaMock.scheduledPost.count).not.toHaveBeenCalled();
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });
});

describe("the gate fires on posts that WENT OUT, and only those", () => {
  it("a scheduled-but-unpublished post does not end the trial", () => {
    // Five SCHEDULED rows contribute 0 to the count, so the gate stays shut.
    expect(needsTrialDecision(trialing(0))).toBe(false);
  });

  it("a failed publish does not end the trial", () => {
    // Same shape: FAILED rows are outside the counted set, so the creator who
    // tried five times and got nothing still has all five.
    expect(needsTrialDecision(trialing(0))).toBe(false);
  });

  // ⚠️ INVERTED 2026-08-31 (later), NOT DELETED. Owner: *"theres no 5 posts
  // and the trial is over, the person can use normal api posting, they have
  // enough credits for 5 boosted posts"*. The COUNTING contract this whole
  // describe protects — only posts that actually WENT OUT are counted — is
  // untouched; what the count feeds is a counter, not a gate.
  it("five published posts do NOT end the trial", () => {
    expect(needsTrialDecision(trialing(TRIAL_FREE_POSTS))).toBe(false);
    expect(needsTrialDecision(trialing(50))).toBe(false);
  });

  it("four published posts do not", () => {
    expect(needsTrialDecision(trialing(TRIAL_FREE_POSTS - 1))).toBe(false);
  });

  it("one video to FOUR platforms is ONE post, not four", async () => {
    // The count is over `ScheduledPost` rows; platform fan-out lives in
    // `ScheduledPostTarget` and is invisible to it. Four platforms, one row.
    prismaMock.scheduledPost.count.mockResolvedValue(1);

    const used = await countTrialPostsPublished("u1");

    expect(used).toBe(1);
    expect(needsTrialDecision(trialing(used))).toBe(false);
    // The whole trial spent on full fan-out is still five videos, not five
    // platform-targets — the failure mode the old credit grant had to correct
    // with a TRIAL_PLATFORM_COUNT multiplier.
    expect(needsTrialDecision(trialing(4))).toBe(false);
  });

  it("PARTIALLY_PUBLISHED counts — the video did go out", () => {
    // At least one target is live: the video is on the internet in front of a
    // real audience. Not counting it would let an account take five successful
    // single-platform publishes for free and still hold five untouched slots.
    // Same definition lib/pay-cycle-service.ts uses wherever money is at stake.
    expect([...TRIAL_COUNTED_POST_STATUSES]).toContain("PARTIALLY_PUBLISHED");
    // ⬅️ The VERDICT half moved 2026-08-31: the status set is what this case
    // is about, and it still counts a partial publish. Nothing gates on it.
    expect(needsTrialDecision(trialing(TRIAL_FREE_POSTS))).toBe(false);
  });

  it("is idempotent under a repaired partial publish", () => {
    // `runPublishOutcomeEffects` is deliberately re-entrant and runs AGAIN when
    // a PARTIALLY_PUBLISHED post is retried into PUBLISHED. A counter would
    // double-count that video; a count of rows cannot — both statuses are in
    // the same set and it is the same row.
    expect([...TRIAL_COUNTED_POST_STATUSES]).toEqual(
      expect.arrayContaining(["PUBLISHED", "PARTIALLY_PUBLISHED"]),
    );
  });
});

/**
 * ═══ BLOCKER 1 — THE LEGACY-MIGRATION LOCKOUT ══════════════════════════════
 *
 * `countTrialPostsPublished` used to count PUBLISHED rows for the LIFETIME of
 * the account. `scripts/migrate-pre-v2-users-to-trial.ts` hands every pre-V2
 * user a fresh creator trial at cutover — so a creator who has been posting for
 * a year logged in, the meter read "you have used your 5" off a year of history
 * they were never charged for, and they were walled at /pricing/decide on the
 * spot. The more loyal the user, the more certainly they were locked out.
 *
 * The count is now scoped to `User.creatorTrialGrantedAt`, the timestamp the
 * migration (and every other trial grant) stamps in the same write as
 * `trialEndsAt`.
 */
describe("BLOCKER 1 REGRESSION — the legacy migration must not hand out a dead trial", () => {
  const GRANTED_AT = new Date("2026-08-14T00:00:00.000Z");
  const dayBefore = (n: number) =>
    new Date(GRANTED_AT.getTime() - n * 86_400_000);
  const dayAfter = (n: number) =>
    new Date(GRANTED_AT.getTime() + n * 86_400_000);

  it("a user with 7 PRE-MIGRATION published posts and a trial granted today has consumed 0, not 7", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      creatorTrialGrantedAt: GRANTED_AT,
    });
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver(
        // A year of loyal use, every one of them published long before cutover.
        Array.from({ length: 7 }, (_, i) => ({
          status: "PUBLISHED",
          createdAt: dayBefore(300 - i * 10),
        })),
      ),
    );

    const used = await countTrialPostsPublished("legacy-loyal-user");

    expect(used).toBe(0);
    // …and therefore the gate stays SHUT: they are not walled on login.
    expect(needsTrialDecision(trialing(used))).toBe(false);
  });

  it("posts published AFTER the grant DO count — the window narrows, it does not blank the meter", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      creatorTrialGrantedAt: GRANTED_AT,
    });
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver([
        { status: "PUBLISHED", createdAt: dayBefore(200) },
        { status: "PUBLISHED", createdAt: dayBefore(1) },
        { status: "PUBLISHED", createdAt: GRANTED_AT },
        { status: "PARTIALLY_PUBLISHED", createdAt: dayAfter(1) },
        { status: "FAILED", createdAt: dayAfter(2) },
      ]),
    );

    // The two in-window settled rows, and only those.
    expect(await countTrialPostsPublished("migrated-user")).toBe(2);
  });

  // ⚠️ THE WINDOW IS THE INVARIANT AND IT DID NOT MOVE — pre-cutover history
  // is not this trial's. The trailing verdict is inverted (2026-08-31): the
  // fifth in-window publish no longer gates either, so what this case now
  // proves is that the COUNT itself is windowed correctly.
  it("a migrated user's counter ignores pre-cutover history", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      creatorTrialGrantedAt: GRANTED_AT,
    });
    const inWindow = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        status: "PUBLISHED",
        createdAt: dayAfter(i + 1),
      }));

    prismaMock.scheduledPost.count.mockImplementation(
      countingOver([...inWindow(4), { status: "PUBLISHED", createdAt: dayBefore(90) }]),
    );
    // The 90-day-old row is outside the window: 4, not 5.
    expect(await countTrialPostsPublished("m")).toBe(4);
    expect(needsTrialDecision(trialing(4))).toBe(false);

    prismaMock.scheduledPost.count.mockImplementation(countingOver(inWindow(5)));
    expect(await countTrialPostsPublished("m")).toBe(5);
    // …and five in-window publishes still do not gate a live trial.
    expect(needsTrialDecision(trialing(5))).toBe(false);
  });

  it("the query is scoped by an IMMUTABLE column — createdAt, never updatedAt", async () => {
    // `updatedAt` is bumped by any write, so a legacy row touched once after
    // cutover would silently re-enter the window and burn a slot. `scheduledAt`
    // is user-settable. `createdAt` is the only monotone, un-gameable anchor,
    // and a pre-migration row can never satisfy it.
    prismaMock.user.findUnique.mockResolvedValue({
      creatorTrialGrantedAt: GRANTED_AT,
    });
    await countTrialPostsPublished("u1");

    const where = prismaMock.scheduledPost.count.mock.calls[0][0].where;
    expect(where).toEqual({
      userId: "u1",
      status: { in: [...TRIAL_COUNTED_POST_STATUSES] },
      createdAt: { gte: GRANTED_AT },
    });
  });
});

/**
 * ═══ THE NULL CASE, DECIDED EXPLICITLY ═════════════════════════════════════
 * `creatorTrialGrantedAt == null` COUNTS THE WHOLE LIFETIME (unchanged
 * behaviour). See the docblock on `countTrialPostsPublished` for the reasoning;
 * these assertions pin both halves of it.
 */
describe("null creatorTrialGrantedAt — counts the lifetime, and that is the correct answer", () => {
  it("counts every settled post when the marker is null", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      creatorTrialGrantedAt: null,
    });
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver([
        { status: "PUBLISHED", createdAt: new Date("2025-01-01") },
        { status: "PUBLISHED", createdAt: new Date("2026-08-01") },
        { status: "PARTIALLY_PUBLISHED", createdAt: new Date("2026-08-14") },
        { status: "SCHEDULED", createdAt: new Date("2026-08-14") },
      ]),
    );

    expect(await countTrialPostsPublished("fresh-signup")).toBe(3);
  });

  it("sends NO createdAt filter at all when the marker is null (not a `gte: null`, not epoch)", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      creatorTrialGrantedAt: null,
    });
    await countTrialPostsPublished("fresh-signup");

    expect(prismaMock.scheduledPost.count.mock.calls[0][0].where).toEqual({
      userId: "fresh-signup",
      status: { in: [...TRIAL_COUNTED_POST_STATUSES] },
    });
  });

  it("a MISSING user row behaves the same as a null marker — never 'unlimited', never 'exhausted'", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.scheduledPost.count.mockResolvedValue(2);

    expect(await countTrialPostsPublished("ghost")).toBe(2);
    expect(
      prismaMock.scheduledPost.count.mock.calls[0][0].where,
    ).not.toHaveProperty("createdAt");
  });
});

/**
 * ═══ TWO BOUNDS, WHICHEVER COMES FIRST (owner override, 2026-08-31) ═════════
 * This describe has now been retitled twice and its cases inverted twice, and
 * nothing in it has ever been deleted:
 *   · originally "the TIME bound survives the window change" — 5 posts OR time.
 *   · 2026-08-15 "a date bounds nothing — only USAGE ends the trial", after
 *     *"for trial contradctions fix them it should be 5 free psots"*.
 *   · 2026-08-31 (earlier), back to two bounds, because the owner overrode
 *     his own ruling: *"When I said there was no clock, I didn't think about
 *     the system enough back then. Override that and implement the seven-day
 *     trial thing again"*.
 *   · 2026-08-31 (later), ONE bound — the clock: *"what do you mean whichever
 *     one comes first, it should be 7 days, theres no 5 posts and the trial is
 *     over, the person can use normal api posting, they have enough credits
 *     for 5 boosted posts"*.
 * The rule lives in exactly one predicate, `isTrialOver`.
 */
describe("ONE bound — the seven days", () => {
  const expiredTrial = (trialPostsPublished: number) => ({
    plan: "MAX",
    stripeSubscriptionId: null,
    trialEndsAt: new Date(Date.now() - 86_400_000),
    trialDecisionMade: false,
    trialPostsPublished,
  });

  // ⚠️ INVERTED TWICE, NEVER DELETED. Original assertion, restored 2026-08-31:
  // time alone ends it. (2026-08-15 had flipped this to "a date ends nothing".)
  it("an expired trial gates with ZERO posts consumed — time alone ends it", () => {
    expect(needsTrialDecision(expiredTrial(0))).toBe(true);
  });

  // ⚠️ INVERTED TWICE, NEVER DELETED. The same date trigger fires at both 0 and
  // TRIAL_FREE_POSTS-1 posts: an idle account does not bank its unused videos
  // past the seven days.
  it("an idle migrated user who posts nothing for 8 days is still asked to decide", () => {
    expect(needsTrialDecision(expiredTrial(0))).toBe(true);
    expect(needsTrialDecision(expiredTrial(TRIAL_FREE_POSTS - 1))).toBe(true);
  });

  // ⚠️ INVERTED 2026-08-31 (later), NOT DELETED. It asserted a live trial with
  // the posts spent gates on USAGE alone. There is no usage bound; the same
  // fixtures now prove the date is the whole rule, at both counts.
  it("a live trial does NOT gate at any post count — only the date decides", () => {
    expect(needsTrialDecision(trialing(TRIAL_FREE_POSTS))).toBe(false);
    expect(needsTrialDecision(trialing(TRIAL_FREE_POSTS - 1))).toBe(false);
    // …and the expired fixture gates at both of those same counts.
    expect(needsTrialDecision(expiredTrial(TRIAL_FREE_POSTS))).toBe(true);
    expect(needsTrialDecision(expiredTrial(TRIAL_FREE_POSTS - 1))).toBe(true);
  });
});
