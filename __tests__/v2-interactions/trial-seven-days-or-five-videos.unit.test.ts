/**
 * The trial is SEVEN DAYS **or** FIVE VIDEOS, whichever comes first.
 *
 * ⚠️ THIS FILE WAS `trial-five-videos-not-date.unit.test.ts`, AND IT WAS
 * RENAMED RATHER THAN DELETED (2026-08-31). Its old name encoded the
 * 2026-08-15 ruling in the filename, and the owner has overridden that ruling
 * himself, in his own words: *"When I said there was no clock, I didn't think
 * about the system enough back then. Override that and implement the seven-day
 * trial thing again"*, plus *"It should still be a 7-day free trial and it
 * should be a 7-day free trial with the Max plan."*
 *
 * So a past `trialEndsAt` opens the decide page again, and so do five posted
 * videos, and neither waits for the other. Both bounds are combined in exactly
 * one predicate, `isTrialOver` (lib/trial-gate.ts) — this file pins that every
 * consumer answers through it and that no consumer re-derives its own version.
 * POST /api/pricing/decision/free uses that same gate: a clock that ran out IS
 * a pending decision.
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

describe("the trial is 7 days or 5 videos, whichever comes first", () => {
  // ⚠️ INVERTED, NOT DELETED. Was "a past date with 4 videos does not gate".
  it("TRIAL_FREE_POSTS is five, and EITHER bound gates on its own", () => {
    expect(TRIAL_FREE_POSTS).toBe(5);
    // CLOCK alone: four videos left, seven days gone.
    expect(
      needsTrialDecision(
        trialUser({ trialEndsAt: PAST, trialPostsPublished: 4 }),
        NOW,
      ),
    ).toBe(true);
    expect(
      isTrialFunded(trialUser({ trialEndsAt: PAST, trialPostsPublished: 4 }), NOW),
    ).toBe(false);
    // COUNT alone: days left, videos gone.
    expect(
      needsTrialDecision(
        trialUser({ trialEndsAt: FUTURE, trialPostsPublished: 5 }),
        NOW,
      ),
    ).toBe(true);
    // NEITHER: days left and videos left.
    expect(
      needsTrialDecision(
        trialUser({ trialEndsAt: FUTURE, trialPostsPublished: 4 }),
        NOW,
      ),
    ).toBe(false);
  });

  // ⚠️ INVERTED, NOT DELETED. The two "past date … stays MAX" halves are now
  // "past date … resolves FREE": the seven days end the trial on their own.
  it("effectivePlan: declined FREE stays FREE; a past date ends it; 5 videos end it", () => {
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
    expect(
      effectivePlan({
        plan: "MAX",
        stripeSubscriptionId: null,
        trialEndsAt: FUTURE,
        trialDecisionMade: false,
        trialPostsPublished: 5,
      }),
    ).toBe("FREE");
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

  it("five posted videos gate even when trialEndsAt is still in the future", () => {
    expect(
      needsTrialDecision(
        trialUser({ trialEndsAt: FUTURE, trialPostsPublished: 5 }),
        NOW,
      ),
    ).toBe(true);
    expect(
      isTrialFunded(trialUser({ trialEndsAt: FUTURE, trialPostsPublished: 5 }), NOW),
    ).toBe(false);
  });

  // ⚠️ INVERTED, NOT DELETED. Was "gates on the 5-video count, not a date
  // compare", and it asserted `THERE IS NO CLOCK` appeared in the source. Both
  // halves are now asserted the other way round: the count is still there, and
  // so is the clock, and the superseded slogan must be GONE from the live
  // ruling (it survives only inside the paragraph that records the override).
  it("lib/trial-gate.ts gates on the count AND the clock, in one predicate", () => {
    const src = readFileSync(
      fileURLToPath(new URL("../../lib/trial-gate.ts", import.meta.url)),
      "utf8",
    );
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(src).toMatch(/TRIAL_FREE_POSTS = 5/);
    // The owner's override is recorded verbatim in the module, so the next
    // person to read it sees WHO reversed the rule and WHY.
    expect(src).toMatch(/didn't think about the system enough back then/);
    // The COUNT bound.
    expect(code).toMatch(/budgetSpent\(user\) >= TRIAL_FREE_POSTS/);
    expect(code).toMatch(
      /return user\.trialPostsPublished \?\? countTrialPostsPublished\(user\)/,
    );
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

  it("five posted videos open the decline path even if the date is still future", async () => {
    mockUserFindUnique.mockResolvedValue(
      trialUser({ trialEndsAt: FUTURE, trialPostsPublished: 5 }),
    );
    const res = await POST(new Request("http://localhost/api/pricing/decision/free"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, plan: "FREE" });
    expect(mockUserUpdate).toHaveBeenCalled();
  });
});
