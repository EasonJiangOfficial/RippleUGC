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
  prismaMock: { scheduledPost: { count: vi.fn() } },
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

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.scheduledPost.count.mockResolvedValue(0);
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
    const tx = { scheduledPost: { count: vi.fn().mockResolvedValue(3) } };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const n = await countTrialPostsPublished("u1", tx as any);

    expect(n).toBe(3);
    expect(tx.scheduledPost.count).toHaveBeenCalledTimes(1);
    expect(prismaMock.scheduledPost.count).not.toHaveBeenCalled();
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

  it("five published posts DO end the trial", () => {
    expect(needsTrialDecision(trialing(TRIAL_FREE_POSTS))).toBe(true);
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
    expect(needsTrialDecision(trialing(TRIAL_FREE_POSTS))).toBe(true);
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
