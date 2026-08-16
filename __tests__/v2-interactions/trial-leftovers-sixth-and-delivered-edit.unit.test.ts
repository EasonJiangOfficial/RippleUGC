/**
 * V2 leftovers — trial is 5 videos, not a date.
 *
 * Edges the leftover pass must keep:
 *   - the 6th posted video is refused even when trialEndsAt is still future
 *   - a past trialEndsAt with videos left does not end the trial
 *   - the delivered-edit subsidy refuses the 6th edit (date does not reopen it)
 *   - the isTrialFunded date FLAG is gone
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn() },
    scheduledPost: { count: vi.fn() },
    campaign: { count: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/stripe", () => ({ stripe: {}, planForPriceId: vi.fn() }));

import { canCreatePost } from "@/lib/plan";
import { assertTrialEditBudget } from "@/lib/editor/trial-subsidy";
import {
  isTrialFunded,
  needsTrialDecision,
  TRIAL_FREE_EDITS,
  TRIAL_FREE_POSTS,
} from "@/lib/trial-gate";

const NOW = new Date("2026-08-16T12:00:00.000Z");
const PAST = new Date("2026-07-01T00:00:00.000Z");
const FUTURE = new Date("2026-09-01T00:00:00.000Z");

function trialRow(over: Record<string, unknown> = {}) {
  return {
    plan: "MAX",
    stripeSubscriptionId: null,
    trialEndsAt: FUTURE,
    trialDecisionMade: false,
    creatorTrialGrantedAt: null,
    ...over,
  };
}

function mockPublishedAndInflight(published: number, inflight = 0) {
  prismaMock.scheduledPost.count.mockImplementation(
    async (args: { where?: { status?: { in?: string[] } } }) => {
      const statuses = args?.where?.status?.in ?? [];
      if (statuses.includes("PUBLISHED")) return published;
      if (statuses.includes("SCHEDULED")) return inflight;
      return 0;
    },
  );
}

function editClient(used: number) {
  return {
    editRequest: {
      count: async () => used,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.user.findUnique.mockResolvedValue(trialRow());
  prismaMock.scheduledPost.count.mockResolvedValue(0);
  prismaMock.campaign.count.mockResolvedValue(0);
});

describe("6th video — canCreatePost is the server backstop", () => {
  it("refuses the 6th posted video while trialEndsAt is still in the future", async () => {
    prismaMock.user.findUnique.mockResolvedValue(trialRow({ trialEndsAt: FUTURE }));
    mockPublishedAndInflight(TRIAL_FREE_POSTS);

    const result = await canCreatePost("u_trial");

    expect(result.allowed).toBe(false);
    if (result.allowed) throw new Error("unreachable");
    expect(result.reason).toMatch(/posted all 5 videos in your free trial/i);
    expect(result.reason).not.toMatch(/ended|expired|days?/i);
  });

  it("still allows the 5th video when trialEndsAt is already in the past", async () => {
    prismaMock.user.findUnique.mockResolvedValue(trialRow({ trialEndsAt: PAST }));
    mockPublishedAndInflight(TRIAL_FREE_POSTS - 1);

    const result = await canCreatePost("u_trial");

    expect(result.allowed).toBe(true);
  });

  it("a 6th in-flight slot also spends the budget — 4 posted + 1 scheduled blocks the next", async () => {
    prismaMock.user.findUnique.mockResolvedValue(trialRow({ trialEndsAt: PAST }));
    mockPublishedAndInflight(TRIAL_FREE_POSTS - 1, 1);

    const result = await canCreatePost("u_trial");

    expect(result.allowed).toBe(false);
    if (result.allowed) throw new Error("unreachable");
    expect(result.reason).toMatch(/posted all 5 videos/i);
  });
});

describe("delivered-edit cap — five subsidised edits, not a clock", () => {
  it("allows the 5th delivered edit and refuses the 6th", async () => {
    const user = trialRow({ trialEndsAt: FUTURE });
    const fifth = await assertTrialEditBudget(
      editClient(TRIAL_FREE_EDITS - 1) as never,
      "u_trial",
      user,
      NOW,
    );
    expect(fifth).toMatchObject({
      subsidised: true,
      allowed: true,
      used: 4,
      remaining: 1,
    });

    const sixth = await assertTrialEditBudget(
      editClient(TRIAL_FREE_EDITS) as never,
      "u_trial",
      user,
      NOW,
    );
    expect(sixth).toMatchObject({
      subsidised: true,
      allowed: false,
      used: 5,
      remaining: 0,
    });
    if (!sixth.subsidised || sixth.allowed) throw new Error("unreachable");
    expect(sixth.message).toMatch(/5 edited videos/i);
  });

  it("a past trialEndsAt does not reopen the 6th delivered edit", async () => {
    const sixth = await assertTrialEditBudget(
      editClient(TRIAL_FREE_EDITS) as never,
      "u_trial",
      trialRow({ trialEndsAt: PAST }),
      NOW,
    );
    expect(sixth).toMatchObject({
      subsidised: true,
      allowed: false,
      remaining: 0,
    });
  });

  it("a past trialEndsAt with 4 delivered edits still has one left", async () => {
    const fifth = await assertTrialEditBudget(
      editClient(TRIAL_FREE_EDITS - 1) as never,
      "u_trial",
      trialRow({ trialEndsAt: PAST }),
      NOW,
    );
    expect(fifth).toMatchObject({
      subsidised: true,
      allowed: true,
      remaining: 1,
    });
  });
});

describe("date FLAG is gone — isTrialFunded keys off videos", () => {
  it("past date + 4 videos is still funded; 5 videos ends it on either side of the date", () => {
    expect(
      isTrialFunded(
        { stripeSubscriptionId: null, trialEndsAt: PAST, trialPostsPublished: 4 },
        NOW,
      ),
    ).toBe(true);
    expect(
      needsTrialDecision(
        {
          plan: "MAX",
          stripeSubscriptionId: null,
          trialEndsAt: PAST,
          trialDecisionMade: false,
          trialPostsPublished: 4,
        },
        NOW,
      ),
    ).toBe(false);

    for (const trialEndsAt of [PAST, FUTURE]) {
      expect(
        isTrialFunded(
          { stripeSubscriptionId: null, trialEndsAt, trialPostsPublished: 5 },
          NOW,
        ),
      ).toBe(false);
      expect(
        needsTrialDecision(
          {
            plan: "MAX",
            stripeSubscriptionId: null,
            trialEndsAt,
            trialDecisionMade: false,
            trialPostsPublished: 5,
          },
          NOW,
        ),
      ).toBe(true);
    }
  });

  it("isTrialFunded / plan-entitlement / credits have no leftover date FLAG", () => {
    const files = [
      "../../lib/trial-gate.ts",
      "../../lib/plan-entitlement.ts",
      "../../lib/credits/effective-plan.ts",
    ];
    for (const rel of files) {
      const src = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
      const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      expect(code, rel).not.toMatch(/FLAGGED, not\s+improvised/);
      expect(code, rel).not.toMatch(/trialEndsAt\s*[<>=]=?\s*now/);
      expect(code, rel).not.toMatch(/now\s*[<>=]=?\s*.*trialEndsAt/);
      expect(code, rel).not.toMatch(/trialEndsAt\.getTime\(\)\s*[<>]/);
    }
  });
});
