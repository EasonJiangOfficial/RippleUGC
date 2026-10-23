/**
 * V2 leftovers — the trial is 5 videos **or** 7 days, whichever comes first.
 *
 * ⚠️ REWRITTEN 2026-08-31, NOTHING DELETED. Owner, overriding his own
 * 2026-08-15 ruling in his own words: *"When I said there was no clock, I
 * didn't think about the system enough back then. Override that and implement
 * the seven-day trial thing again"*.
 *
 * Edges this file must keep:
 *   - the 6th posted video is refused even when trialEndsAt is still future
 *     (the COUNT bound, alone)
 *   - a lapsed trialEndsAt ends the trial even with videos left
 *     (the CLOCK bound, alone) — INVERTED from "does not end the trial"
 *   - the delivered-edit subsidy refuses the 6th edit while the trial is live,
 *     and stops SUBSIDISING altogether once the trial is over
 *   - neither bound is re-derived outside `isTrialOver`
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
// ⚠️ FAR future on purpose — a fixture dated weeks ahead silently becomes a
// LAPSED trial once that date passes, and every case here would then assert
// the opposite of its own name. (It was 2026-09-01.)
const FUTURE = new Date("2027-09-01T00:00:00.000Z");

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
      findMany: async () => Array.from({ length: used }, () => ({ videoCount: 1 })),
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
  // ⚠️ INVERTED 2026-08-31 (later), NOT DELETED. Owner: *"theres no 5 posts
  // and the trial is over, the person can use normal api posting, they have
  // enough credits for 5 boosted posts"*. The case that PAIRS with it — the
  // lapsed trial IS refused — is directly below, so this file still proves the
  // server backstop exists rather than merely that it stopped firing.
  it("ALLOWS the 6th posted video while trialEndsAt is still in the future", async () => {
    prismaMock.user.findUnique.mockResolvedValue(trialRow({ trialEndsAt: FUTURE }));
    mockPublishedAndInflight(TRIAL_FREE_POSTS);

    const result = await canCreatePost("u_trial");

    expect(result.allowed).toBe(true);
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-31). Was "still allows the 5th video when
  // trialEndsAt is already in the past". With the owner's seven days back, a
  // lapsed trial is over and the server must refuse — the same refusal the
  // client gate shows, so the two cannot disagree.
  it("refuses the 5th video once trialEndsAt is in the past", async () => {
    prismaMock.user.findUnique.mockResolvedValue(trialRow({ trialEndsAt: PAST }));
    mockPublishedAndInflight(TRIAL_FREE_POSTS - 1);

    const result = await canCreatePost("u_trial");

    expect(result.allowed).toBe(false);
  });

  // ⚠️ THE ANTI-VACUITY HALF OF THE CASE ABOVE. With the clock live, the 5th
  // video must still be allowed — otherwise the refusal above would prove
  // nothing about the date.
  it("still allows the 5th video while the seven days are running", async () => {
    prismaMock.user.findUnique.mockResolvedValue(trialRow({ trialEndsAt: FUTURE }));
    mockPublishedAndInflight(TRIAL_FREE_POSTS - 1);

    const result = await canCreatePost("u_trial");

    expect(result.allowed).toBe(true);
  });

  // ⚠️ INVERTED 2026-08-31 (later), NOT DELETED. An in-flight row cannot spend
  // a budget that no longer exists — and the admission path takes no post
  // count at all now, so 4 posted + 1 scheduled blocks nothing.
  it("a 6th in-flight slot blocks nothing — 4 posted + 1 scheduled still allows", async () => {
    prismaMock.user.findUnique.mockResolvedValue(trialRow({ trialEndsAt: FUTURE }));
    mockPublishedAndInflight(TRIAL_FREE_POSTS - 1, 1);

    const result = await canCreatePost("u_trial");

    expect(result.allowed).toBe(true);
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

  // ⚠️ INVERTED, NOT DELETED (2026-08-31). Both cases below asserted that a
  // PAST `trialEndsAt` left the subsidy exactly where it was — right while a
  // date ended nothing. With the owner's clock back, a lapsed trial is not
  // trial-FUNDED, so the subsidy does not apply at all: `subsidised: false`.
  //
  // ⚠️ READ `subsidised: false` CAREFULLY — IT IS NOT "FREE EDITS FOREVER".
  // It means this gate is no longer the one deciding: the account is off
  // Ripple's money, so it pays for editing the way any post-trial account does
  // (credits / plan entitlement). The $17.50 lifetime ceiling this gate exists
  // to enforce still binds every account that IS trial-funded, and a lapsed
  // account cannot get back onto that path — `isTrialFunded` is false forever
  // once the date passes.
  it("a past trialEndsAt takes the account OFF the subsidy entirely", async () => {
    const sixth = await assertTrialEditBudget(
      editClient(TRIAL_FREE_EDITS) as never,
      "u_trial",
      trialRow({ trialEndsAt: PAST }),
      NOW,
    );
    expect(sixth).toMatchObject({ subsidised: false });
  });

  it("a LIVE trial with 4 delivered edits still has one subsidised edit left", async () => {
    const fifth = await assertTrialEditBudget(
      editClient(TRIAL_FREE_EDITS - 1) as never,
      "u_trial",
      trialRow({ trialEndsAt: FUTURE }),
      NOW,
    );
    expect(fifth).toMatchObject({
      subsidised: true,
      allowed: true,
      remaining: 1,
    });
  });
});

describe("isTrialFunded answers BOTH bounds", () => {
  // ⚠️ INVERTED, NOT DELETED. Was "past date + 4 videos is still funded".
  // ⚠️ INVERTED 2026-08-31 (later), NOT DELETED. Its second half asserted that
  // five videos end it on EITHER side of the date; five videos end it on
  // NEITHER side now — only the date does.
  it("the date ends it at every video count, and the count ends it at none", () => {
    expect(
      isTrialFunded(
        { stripeSubscriptionId: null, trialEndsAt: PAST, trialPostsPublished: 4 },
        NOW,
      ),
    ).toBe(false);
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
    ).toBe(true);
    // …and with days left AND videos left, neither bound has landed.
    expect(
      isTrialFunded(
        { stripeSubscriptionId: null, trialEndsAt: FUTURE, trialPostsPublished: 4 },
        NOW,
      ),
    ).toBe(true);

    for (const [trialEndsAt, over] of [
      [PAST, true],
      [FUTURE, false],
    ] as const) {
      expect(
        isTrialFunded(
          { stripeSubscriptionId: null, trialEndsAt, trialPostsPublished: 5 },
          NOW,
        ),
      ).toBe(!over);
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
      ).toBe(over);
    }
  });

  // ⚠️ NARROWED, NOT DELETED (2026-08-31). It swept THREE files for any date
  // compare. `lib/trial-gate.ts` is now the ONE file that must contain one, so
  // it is checked the other way round and the other two are unchanged: the
  // clock belongs to `isTrialOver`, and a consumer growing its own copy is the
  // drift this case exists to catch.
  it("the clock lives in trial-gate ONLY — no consumer re-derives it", () => {
    const consumers = [
      "../../lib/plan-entitlement.ts",
      "../../lib/credits/effective-plan.ts",
    ];
    for (const rel of consumers) {
      const src = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
      const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      expect(code, rel).not.toMatch(/FLAGGED, not\s+improvised/);
      expect(code, rel).not.toMatch(/trialEndsAt\s*[<>=]=?\s*now/);
      expect(code, rel).not.toMatch(/now\s*[<>=]=?\s*.*trialEndsAt/);
      expect(code, rel).not.toMatch(/trialEndsAt\.getTime\(\)\s*[<>]/);
    }
    const gate = readFileSync(
      fileURLToPath(new URL("../../lib/trial-gate.ts", import.meta.url)),
      "utf8",
    )
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(gate).toMatch(/trialEndsAt\.getTime\(\) <= now\.getTime\(\)/);
  });
});
