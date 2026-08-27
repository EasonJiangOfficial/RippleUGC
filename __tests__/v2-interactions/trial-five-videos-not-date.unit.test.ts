/**
 * The trial is 5 videos, not a date.
 *
 * A past trialEndsAt does not open the decide page. Five posted videos do.
 * POST /api/pricing/decision/free uses that same gate: a clock that ran out
 * is not a pending decision.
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
const FUTURE = new Date("2026-09-01T00:00:00.000Z");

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

describe("the trial is 5 videos, not a date", () => {
  it("TRIAL_FREE_POSTS is five, and a past date with 4 videos does not gate", () => {
    expect(TRIAL_FREE_POSTS).toBe(5);
    expect(
      needsTrialDecision(
        trialUser({ trialEndsAt: PAST, trialPostsPublished: 4 }),
        NOW,
      ),
    ).toBe(false);
    expect(
      isTrialFunded(trialUser({ trialEndsAt: PAST, trialPostsPublished: 4 }), NOW),
    ).toBe(true);
  });

  it("effectivePlan: declined FREE stays FREE; past date with videos left stays MAX; 5 videos end it", () => {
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
    ).toBe("MAX");
    expect(
      effectivePlan({
        plan: "FREE",
        stripeSubscriptionId: null,
        trialEndsAt: PAST,
        trialDecisionMade: false,
      }),
    ).toBe("MAX");
    expect(
      effectivePlan({
        plan: "MAX",
        stripeSubscriptionId: null,
        trialEndsAt: FUTURE,
        trialDecisionMade: false,
        trialPostsPublished: 5,
      }),
    ).toBe("FREE");
    expect(
      effectivePlan({
        plan: "MAX",
        stripeSubscriptionId: null,
        trialEndsAt: PAST,
        trialDecisionMade: false,
        trialPostsPublished: 4,
      }),
    ).toBe("MAX");
  });

  it("the trial path has no date compare left in plan-entitlement / credits / handoff", () => {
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

  it("lib/trial-gate.ts gates on the 5-video count, not a date compare", () => {
    const src = readFileSync(
      fileURLToPath(new URL("../../lib/trial-gate.ts", import.meta.url)),
      "utf8",
    );
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(src).toMatch(/TRIAL_FREE_POSTS = 5/);
    expect(src).toMatch(/THERE IS NO CLOCK/);
    // The gate returns a COUNT comparison against TRIAL_FREE_POSTS. The count
    // itself is `budgetSpent`, pinned on the next line — the caller-supplied
    // `trialPostsPublished`, else a live count of settled rows. (It used to be
    // `?? 0` inline; the merge kept production's richer fallback, which is a
    // superset, so both halves are pinned rather than the old single line.)
    expect(code).toMatch(/return budgetSpent\(user\) >= TRIAL_FREE_POSTS/);
    expect(code).toMatch(
      /return user\.trialPostsPublished \?\? countTrialPostsPublished\(user\)/,
    );
    expect(code).not.toMatch(/trialEndsAt\s*[<>=]=?\s*now/);
    expect(code).not.toMatch(/now\s*[<>=]=?\s*.*trialEndsAt/);
  });
});

describe("POST /api/pricing/decision/free — clock out is not a decision", () => {
  it("a past trialEndsAt with no videos posted is 409, not a silent FREE write", async () => {
    mockUserFindUnique.mockResolvedValue(
      trialUser({ trialEndsAt: PAST, trialPostsPublished: 0 }),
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
