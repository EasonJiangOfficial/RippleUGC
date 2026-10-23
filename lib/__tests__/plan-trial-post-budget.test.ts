/**
 * The TRIAL POST BUDGET as the app sees it (lib/plan.ts).
 *
 * ⚠️ 2026-08-13 — THE BUDGET IS A COUNT, NOT A COUNTER. The owner took the
 * trial off the credit system and re-specified it as *"5 posts actually
 * posted"*. `incrementPostUsage` (the only writer of `User.trialPostsUsed`) is
 * DELETED, and the number now comes from `countTrialPostsPublished`
 * (lib/trial-posts.ts) — a live count of `ScheduledPost` rows in a settled,
 * published status.
 *
 * The suite that used to pin `incrementPostUsage`'s write is gone with it; what
 * survives is the half that was always the real contract:
 *
 *   1. `getPlanStatus().trial` carries NO post-budget numbers, and issues no
 *      query for them. ⬅️ INVERTED 2026-08-31: it used to report used / limit /
 *      remaining in the same unit, for a decide page that no longer says "you
 *      have posted your 5" — the trial ends on the clock. See the block itself.
 *   2. The USAGE trigger reaches the client gate via `needsDecision`.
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
    brandMembership: { count: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/stripe", () => ({ stripe: {}, planForPriceId: vi.fn() }));

import { getPlanStatus } from "@/lib/plan";
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";
import { TRIAL_COUNTED_POST_STATUSES } from "@/lib/trial-posts";

const IN_SIX_DAYS = new Date(Date.now() + 6 * 24 * 60 * 60 * 1000);
const YESTERDAY = new Date(Date.now() - 24 * 60 * 60 * 1000);

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.scheduledPost.count.mockResolvedValue(0);
  published.count = 0;
  prismaMock.campaign.count.mockResolvedValue(0);
  prismaMock.brandMembership.count.mockResolvedValue(0);
});

/**
 * ⬅️ REWIRED 2026-08-26. The trial budget no longer costs a second query:
 * `EFFECTIVE_PLAN_SELECT` carries the at-most-five settled posts on the user
 * row itself (`TRIAL_POSTS_SELECT`), and `getPlanStatus` counts them
 * synchronously. `scheduledPost.count` is now ONLY today's created posts — the
 * daily quota — so the budget is expressed as ROWS here instead.
 *
 * Held in a mutable box and read lazily, because every case calls
 * `mockTrialingUser()` before it says how many videos have gone out.
 */
const published = { count: 0 };

function mockPublishedPosts(n: number) {
  published.count = n;
}

/** A trialing creator exactly as registration creates them: MAX, no Stripe. */
function mockTrialingUser(overrides: Record<string, unknown> = {}) {
  prismaMock.user.findUnique.mockImplementation(async () => ({
    plan: "MAX",
    planExpiresAt: null,
    trialEndsAt: IN_SIX_DAYS,
    trialCampaignsUsed: 0,
    trialDecisionMade: false,
    stripeSubscriptionId: null,
    managedByVa: null,
    creatorTrialGrantedAt: null,
    // The at-most-five settled posts the select takes. `take: TRIAL_FREE_POSTS`
    // means a real read can never hand back more than five, so an "overshoot"
    // case is capped by the counter, not by the fixture.
    scheduledPosts: Array.from({ length: published.count }, (_, i) => ({
      createdAt: new Date(2026, 0, i + 1),
    })),
    ...overrides,
  }));
}

describe("the trial budget counts PUBLISHED posts, never created ones", () => {
  it("asks Prisma only for settled, published statuses", async () => {
    mockTrialingUser();
    mockPublishedPosts(0);

    await getPlanStatus("u1");

    // ⬅️ The filter moved from a second `scheduledPost.count` onto the user
    // row's own select (`TRIAL_POSTS_SELECT`), so that is where it is read.
    // The FACT being pinned is unchanged: only settled, published statuses.
    const userCall = prismaMock.user.findUnique.mock.calls[0]?.[0];
    expect(userCall).toBeDefined();
    expect(userCall.where.id).toBe("u1");
    expect(userCall.select.scheduledPosts.where.status).toEqual({
      in: [...TRIAL_COUNTED_POST_STATUSES],
    });
    expect(userCall.select.scheduledPosts.take).toBe(TRIAL_FREE_POSTS);
  });

  it("counts PUBLISHED and PARTIALLY_PUBLISHED, and nothing else", () => {
    // The load-bearing definition. A scheduled post has not gone out; a FAILED
    // publish is OUR failure and must never burn a trial slot.
    expect([...TRIAL_COUNTED_POST_STATUSES].sort()).toEqual([
      "PARTIALLY_PUBLISHED",
      "PUBLISHED",
    ]);
    for (const notCounted of [
      "PENDING_APPROVAL",
      "SCHEDULED",
      "PUBLISHING",
      "FAILED",
      "CANCELLED",
      "REJECTED",
    ]) {
      expect([...TRIAL_COUNTED_POST_STATUSES]).not.toContain(notCounted);
    }
  });
});

/**
 * ⛔ INVERTED 2026-08-31, NOT DELETED. This block read "reports the TRIAL budget
 * as the cap, not the plan's daily post cap" and "floors remaining at 0", over
 * `trial.postsUsed` / `postsLimit` / `postsRemaining`.
 *
 * Those fields are REMOVED from `GET /api/user/plan`. They had no reader left in
 * app/, components/, lib/, e2e/ or the harnesses once the sidebar's "N of your 5
 * free videos left" row became a day countdown, and behind them sat a
 * `scheduledPost.count` (`countTrialPostsInFlight`) issued on EVERY plan fetch
 * for EVERY trial account.
 *
 * So the case is inverted rather than dropped: what used to be "these numbers
 * are right" is now "these numbers are gone, and so is the query" — which is the
 * property a future refactor could silently undo by re-adding a counter nobody
 * renders.
 */
describe("getPlanStatus().trial — the dead post-budget numbers stay gone", () => {
  it("⛳ carries none of the five removed fields", async () => {
    mockTrialingUser();
    mockPublishedPosts(2);

    const trial = (await getPlanStatus("u1"))?.trial as
      | Record<string, unknown>
      | undefined;

    expect(trial).toBeDefined();
    for (const dead of [
      "trialPostsUsed",
      "trialPostsLimit",
      "postsUsed",
      "postsLimit",
      "postsRemaining",
    ]) {
      expect(trial).not.toHaveProperty(dead);
    }
  });

  it("GUARDS THE GUARD: the fields it DOES still carry are present", async () => {
    // Without this, a `getPlanStatus` that returned an empty trial object — or
    // threw and was swallowed — would satisfy every assertion above.
    mockTrialingUser();
    mockPublishedPosts(2);

    const trial = (await getPlanStatus("u1"))?.trial;

    expect(trial).toHaveProperty("isTrialing");
    expect(trial).toHaveProperty("trialExpired");
    expect(trial).toHaveProperty("trialEndsAt");
  });

  it("⛳ issues NO in-flight `scheduledPost.count` — the query is gone", async () => {
    // The waste that removing the fields bought back. The deleted meter was the
    // only status-filtered count `getPlanStatus` ever issued; the settled half
    // rides along inside `EFFECTIVE_PLAN_SELECT` as rows.
    mockTrialingUser();
    mockPublishedPosts(2);

    await getPlanStatus("u1");

    const statusFiltered = prismaMock.scheduledPost.count.mock.calls
      .map((c) => c[0] as { where?: { status?: { in?: string[] } } } | undefined)
      .filter((a) => a?.where?.status?.in);
    expect(statusFiltered).toHaveLength(0);
  });
});

describe("getPlanStatus().needsDecision — the usage trigger reaches the client gate", () => {
  it("is false with days left and 4 of 5 videos posted", async () => {
    mockTrialingUser();
    mockPublishedPosts(TRIAL_FREE_POSTS - 1);

    expect((await getPlanStatus("u1"))?.needsDecision).toBe(false);
  });

  // ⚠️ INVERTED 2026-08-31 (later), NOT DELETED. It read "is TRUE once the 5
  // videos are posted, even with six days left". The owner struck that:
  // *"theres no 5 posts and the trial is over, the person can use normal api
  // posting, they have enough credits for 5 boosted posts"*. The COUNTER half
  // of the assertion is untouched, which is the point of keeping the case: the
  // payload still reports 0 remaining, and the client is still not gated.
  it("is FALSE once the 5 videos are posted, with six days left", async () => {
    mockTrialingUser();
    mockPublishedPosts(TRIAL_FREE_POSTS);

    const status = await getPlanStatus("u1");
    expect(status?.needsDecision).toBe(false);
  });

  // ⚠️ INVERTED TWICE, NEVER DELETED. Original: "the date trigger survives".
  // 2026-08-15 flipped it to "a date ends nothing". 2026-08-31 the owner
  // overrode his own ruling — *"When I said there was no clock, I didn't think
  // about the system enough back then. Override that and implement the
  // seven-day trial thing again"* — so the original is live again. This is the
  // CLIENT-FACING half: `needsDecision` on the plan payload is what redirects a
  // creator to /pricing/decide, so it must agree with the server gate at every
  // instant, and the server gate ends the trial on the seventh day.
  it("IS gated on an idle expired trial that posted nothing — the seven days ended it", async () => {
    mockTrialingUser({ trialEndsAt: YESTERDAY });
    mockPublishedPosts(0);

    expect((await getPlanStatus("u1"))?.needsDecision).toBe(true);
  });

  it("is false for a paying subscriber who posted every trial video", async () => {
    mockTrialingUser({ stripeSubscriptionId: "sub_live" });
    mockPublishedPosts(TRIAL_FREE_POSTS + 10);

    expect((await getPlanStatus("u1"))?.needsDecision).toBe(false);
  });

  it("is false for an ADMIN who posted every trial video", async () => {
    mockTrialingUser({ plan: "ADMIN" });
    mockPublishedPosts(TRIAL_FREE_POSTS + 10);

    expect((await getPlanStatus("u1"))?.needsDecision).toBe(false);
  });
});

describe("⛔ INVERTED 2026-08-31 — a trialing creator is VISIBLE to the credit system", () => {
  it("reports creditMetered: true, matching the MAX it resolves to", async () => {
    // ⚠️ THIS ASSERTED `false` UNTIL 2026-08-31 and the docblock called that
    // "the regression this exists to prevent". Owner, that day: *"trial is run
    // out of time"* / *"but still issue credits"*. The trial is funded with
    // 27.5 credits at signup (`grantTrialCredits`) and spends them for real, so
    // `creditMetered: true` is now the CONSISTENT answer: the create page
    // mounting a balance card and the composer rendering a per-post cost are
    // both true statements about an account that is genuinely charged.
    //
    // ⛔ The old concern is not gone, it is satisfied differently: a real
    // number on a control that debits nothing is still the bug. All three legs
    // — grant, debit, display — moved in one change, and
    // lib/credits/__tests__/trial-credit-grant-is-wired.test.ts pins that they
    // stay together.
    mockTrialingUser();
    mockPublishedPosts(1);

    const status = await getPlanStatus("u1");

    expect(status?.plan).toBe("MAX");
    expect(status?.creditMetered).toBe(true);
  });

  it("still meters a MAX subscriber who is NOT on a trial", async () => {
    mockTrialingUser({
      trialEndsAt: YESTERDAY,
      trialDecisionMade: true,
      stripeSubscriptionId: "sub_live",
    });
    mockPublishedPosts(0);

    const status = await getPlanStatus("u1");

    expect(status?.plan).toBe("MAX");
    expect(status?.creditMetered).toBe(true);
  });

  it("meters a trialing creator at zero posts too — posting is not the meter", async () => {
    // Posting through the API is free on every plan and was never what the
    // credit system counted. The trial's credits buy EDIT and boosted
    // PREMIUM_POST; a creator who has published nothing is metered exactly the
    // same as one who has published fifty.
    mockTrialingUser();
    mockPublishedPosts(0);

    expect((await getPlanStatus("u1"))?.creditMetered).toBe(true);
  });
});
