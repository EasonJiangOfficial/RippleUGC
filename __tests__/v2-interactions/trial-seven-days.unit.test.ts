/**
 * The trial is SEVEN DAYS. That is the whole rule.
 *
 * ═══ ⚠️ THIS FILE HAS BEEN RENAMED TWICE, NEVER DELETED ════════════════════
 *   1. `trial-five-videos-not-date.unit.test.ts` — the 2026-08-15 ruling
 *      (*"for trial contradctions fix them it should be 5 free psots"*), which
 *      deleted the clock.
 *   2. `trial-seven-days-or-five-videos.unit.test.ts` — 2026-08-31, earlier:
 *      *"When I said there was no clock, I didn't think about the system
 *      enough back then. Override that and implement the seven-day trial thing
 *      again"*. The clock came back beside the post budget.
 *   3. `trial-seven-days.unit.test.ts` — 2026-08-31, later: *"shorten this to
 *      trial ends in 7 days, also what do you mean whichever one comes first,
 *      it should be 7 days, theres no 5 posts and the trial is over, the
 *      person can use normal api posting, they have enough credits for 5
 *      boosted posts"*.
 *
 * Each rename was a `git mv`, because a filename that states a retired rule is
 * how the retired rule gets re-implemented. Every case that pinned the post
 * bound is INVERTED here rather than dropped.
 *
 * So a past `trialEndsAt` opens the decide page, and NOTHING else does. The
 * rule lives in exactly one predicate, `isTrialOver` (lib/trial-gate.ts) —
 * this file pins that every consumer answers through it and that no consumer
 * re-derives its own version. POST /api/pricing/decision/free uses that same
 * gate: a clock that ran out IS a pending decision.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockRequireSession = vi.hoisted(() =>
  vi.fn(async () => ({ userId: "u1", error: null })),
);
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: async () => null,
}));
vi.mock("@/lib/drive/demote-ultra-folders", () => ({
  demoteUltraDriveFolders: vi.fn(async () => undefined),
}));

const mockUserFindUnique = vi.hoisted(() => vi.fn());
const mockUserUpdate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...a: unknown[]) => mockUserFindUnique(...a),
      update: (...a: unknown[]) => mockUserUpdate(...a),
    },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        user: { update: (...a: unknown[]) => mockUserUpdate(...a) },
      }),
  },
}));

import { POST } from "@/app/api/pricing/decision/free/route";
import { effectivePlan } from "@/lib/plan";
import {
  isTrialFunded,
  needsTrialDecision,
  TRIAL_FREE_POSTS,
} from "@/lib/trial-gate";

const NOW = new Date("2026-07-20T12:00:00.000Z");
const PAST = new Date("2026-07-01T00:00:00.000Z");
// ⚠️ FAR future, not "next month". Some assertions here call `effectivePlan`
// without injecting `now`, so it reads the REAL wall clock — a fixture dated a
// few weeks ahead silently becomes a LAPSED trial the moment that date passes,
// and the case starts asserting the opposite of what it says. (It did: this was
// 2026-09-01.)
const FUTURE = new Date("2027-09-01T00:00:00.000Z");

function trialUser(over: Record<string, unknown> = {}) {
  return {
    plan: "MAX",
    stripeSubscriptionId: null,
    trialEndsAt: FUTURE,
    trialDecisionMade: false,
    trialPostsPublished: 0,
    managedByVa: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  mockUserUpdate.mockResolvedValue({});
});

describe("the trial is 7 days, and nothing else ends it", () => {
  // ⚠️ INVERTED TWICE, NEVER DELETED: "a past date with 4 videos does not
  // gate" (08-15) → "EITHER bound gates on its own" (08-31, earlier) → this.
  it("TRIAL_FREE_POSTS is five, and the CLOCK is the only bound", () => {
    expect(TRIAL_FREE_POSTS).toBe(5);
    // CLOCK: four videos left, seven days gone → over.
    expect(
      needsTrialDecision(
        trialUser({ trialEndsAt: PAST, trialPostsPublished: 4 }),
        NOW,
      ),
    ).toBe(true);
    expect(
      isTrialFunded(trialUser({ trialEndsAt: PAST, trialPostsPublished: 4 }), NOW),
    ).toBe(false);
    // ⛳ THE OWNER'S CASE: days left, five videos published → STILL LIVE.
    expect(
      needsTrialDecision(
        trialUser({ trialEndsAt: FUTURE, trialPostsPublished: 5 }),
        NOW,
      ),
    ).toBe(false);
    expect(
      isTrialFunded(trialUser({ trialEndsAt: FUTURE, trialPostsPublished: 5 }), NOW),
    ).toBe(true);
    // …and fifty published videos change nothing.
    expect(
      needsTrialDecision(
        trialUser({ trialEndsAt: FUTURE, trialPostsPublished: 50 }),
        NOW,
      ),
    ).toBe(false);
    // Days left and videos left.
    expect(
      needsTrialDecision(
        trialUser({ trialEndsAt: FUTURE, trialPostsPublished: 4 }),
        NOW,
      ),
    ).toBe(false);
  });

  // ⚠️ INVERTED TWICE, NEVER DELETED. "past date … stays MAX" (08-15) →
  // "past date … resolves FREE, and so do 5 videos" (08-31, earlier) → the
  // date resolves FREE and the videos do NOT.
  it("effectivePlan: declined FREE stays FREE; a past date ends it; 5 videos do not", () => {
    expect(
      effectivePlan({
        plan: "FREE",
        stripeSubscriptionId: null,
        trialEndsAt: FUTURE,
        trialDecisionMade: true,
      }),
    ).toBe("FREE");
    expect(
      effectivePlan({
        plan: "MAX",
        stripeSubscriptionId: null,
        trialEndsAt: PAST,
        trialDecisionMade: false,
      }),
    ).toBe("FREE");
    expect(
      effectivePlan({
        plan: "FREE",
        stripeSubscriptionId: null,
        trialEndsAt: PAST,
        trialDecisionMade: false,
      }),
    ).toBe("FREE");
    // ⛳ THE OWNER'S CASE at the plan resolver: five published, days left.
    expect(
      effectivePlan({
        plan: "MAX",
        stripeSubscriptionId: null,
        trialEndsAt: FUTURE,
        trialDecisionMade: false,
        trialPostsPublished: 5,
      }),
    ).toBe("MAX");
    // Four videos left, but the seven days are gone → over.
    expect(
      effectivePlan({
        plan: "MAX",
        stripeSubscriptionId: null,
        trialEndsAt: PAST,
        trialDecisionMade: false,
        trialPostsPublished: 4,
      }),
    ).toBe("FREE");
    // Four videos left and days left → still MAX.
    expect(
      effectivePlan({
        plan: "MAX",
        stripeSubscriptionId: null,
        trialEndsAt: FUTURE,
        trialDecisionMade: false,
        trialPostsPublished: 4,
      }),
    ).toBe("MAX");
  });

  // ⚠️ STILL ASSERTED AFTER 2026-08-31, AND NOW FOR A SHARPER REASON. The clock
  // is back, but it lives in ONE predicate. These three modules must still not
  // grow a date compare of their own, or the two bounds start being combined
  // differently in four places — which is exactly the drift the owner's
  // original "no clock" ruling was reacting to.
  it("no module re-derives the clock — it belongs to isTrialOver alone", () => {
    const files = [
      "../../lib/plan-entitlement.ts",
      "../../lib/credits/effective-plan.ts",
      "../../lib/scheduling/destination.ts",
    ];
    for (const rel of files) {
      const src = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
      const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      expect(code, rel).not.toMatch(/trialEndsAt[\s\S]{0,80}getTime\(\)\s*>/);
      expect(code, rel).not.toMatch(/FLAGGED, not\s+improvised/);
    }
  });

  // ⚠️ INVERTED, NOT DELETED. Its whole point was that the count gated on its
  // own; the count gates nothing now, so it pins the inverse — which is the
  // regression this rename is guarding against.
  it("five posted videos do NOT gate while trialEndsAt is in the future", () => {
    expect(
      needsTrialDecision(
        trialUser({ trialEndsAt: FUTURE, trialPostsPublished: 5 }),
        NOW,
      ),
    ).toBe(false);
    expect(
      isTrialFunded(trialUser({ trialEndsAt: FUTURE, trialPostsPublished: 5 }), NOW),
    ).toBe(true);
  });

  // ⚠️ INVERTED TWICE, NEVER DELETED. It asserted `THERE IS NO CLOCK` in the
  // source (08-15), then that BOTH bounds were wired (08-31, earlier). It now
  // asserts the clock is there and the count is NOT — and that BOTH
  // supersessions are recorded verbatim in the module, so the next person to
  // read it sees that the rule moved twice in one day, who moved it, and why.
  it("lib/trial-gate.ts gates on the clock alone, in one predicate", () => {
    const src = readFileSync(
      fileURLToPath(new URL("../../lib/trial-gate.ts", import.meta.url)),
      "utf8",
    );
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    // The constant SURVIVES — it is the size of the credit grant.
    expect(src).toMatch(/TRIAL_FREE_POSTS = 5/);
    // Both owner overrides, verbatim, in the module's own prose.
    expect(src).toMatch(/didn't think about the system enough back then/);
    expect(src).toMatch(/theres no 5 posts and the trial is over/);
    // ⛔ THE COUNT BOUND IS GONE FROM THE LIVE CODE.
    expect(code).not.toMatch(/>=\s*TRIAL_FREE_POSTS/);
    expect(code).not.toMatch(/budgetSpent/);
    // The CLOCK bound, and both predicates delegating to it rather than
    // re-deriving it.
    expect(code).toMatch(/export function isTrialOver/);
    expect(code).toMatch(/trialEndsAt\.getTime\(\) <= now\.getTime\(\)/);
    expect(code).toMatch(/return isTrialOver\(user, now\)/);
    expect(code).toMatch(/return !isTrialOver\(user, now\)/);
  });
});

describe("POST /api/pricing/decision/free — clocking out IS a decision", () => {
  // ⚠️ INVERTED, NOT DELETED (2026-08-31). Was "clock out is not a decision":
  // a lapsed date with nothing posted returned 409 because nothing had ended.
  // With the owner's seven days back, that account is exactly the one being
  // asked to choose, so declining must be accepted. The 409 path is still
  // covered — by the case below it, where NEITHER bound has been reached.
  it("a past trialEndsAt with no videos posted CAN decline to FREE", async () => {
    mockUserFindUnique.mockResolvedValue(
      trialUser({ trialEndsAt: PAST, trialPostsPublished: 0 }),
    );
    const res = await POST(new Request("http://localhost/api/pricing/decision/free"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, plan: "FREE" });
    expect(mockUserUpdate).toHaveBeenCalled();
  });

  // ⚠️ THE 409 GUARD, MOVED NOT DROPPED. A creator with days AND videos left
  // has no pending decision, so the route must still refuse to write FREE.
  it("a live trial with videos left is 409, not a silent FREE write", async () => {
    mockUserFindUnique.mockResolvedValue(
      trialUser({ trialEndsAt: FUTURE, trialPostsPublished: 0 }),
    );
    const res = await POST(new Request("http://localhost/api/pricing/decision/free"));
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/No pending trial decision/i);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  // ⚠️ INVERTED, NOT DELETED. It opened the decline path on five videos; that
  // is no longer a pending decision, so the route must refuse to write FREE —
  // the same 409 a creator with days left gets, because that is what they are.
  it("five posted videos with days left are 409 — there is no decision pending", async () => {
    mockUserFindUnique.mockResolvedValue(
      trialUser({ trialEndsAt: FUTURE, trialPostsPublished: 5 }),
    );
    const res = await POST(new Request("http://localhost/api/pricing/decision/free"));
    expect(res.status).toBe(409);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });
});
