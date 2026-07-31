/**
 * The warmup bot is available on PRO and MAX (spec Q17 §1).
 *
 * ═══ WHAT THIS FILE USED TO ASSERT, AND WHY IT INVERTED ═══════════════════
 * It pinned `isBotWarmupAllowed`, whose whole body was
 * `effectivePlan(user) !== "ULTRA"`: ULTRA creators were warmed by a human VA,
 * so the bot had to stay OFF for them. That predicate was a RESTRICTION, not a
 * grant — which is exactly why deleting the ULTRA tier could not be done by
 * "folding ULTRA into MAX". Q17 §1 is explicit: "Deleting ULTRA deletes the
 * restriction. PRO/MAX keep the warmup bot. Do NOT 'fold' this — folding it
 * would disable the warmup bot for all 139 MAX users."
 *
 * So the predicate is gone (a constant `true` is not a gate), and this file now
 * pins the two things that must remain true in its absence:
 *   1. the creation gate still keys on account eligibility + the per-post
 *      `runWarmup` flag, and takes NO plan argument at all; and
 *   2. the REAL entitlement — `PLAN_LIMITS[plan].warmupsPerDay > 0` — still
 *      admits PRO and MAX, which is what the deleted branch must not have taken
 *      down with it.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/feature-flags", () => ({ WARMUP_FEATURE_ENABLED: true }));

import {
  shouldScheduleWarmupAtCreation,
  type WarmupEligibleAccountInput,
} from "@/lib/posts/warmup-gate";
import { PLAN_LIMITS } from "@/lib/plan";

const eligibleIG: WarmupEligibleAccountInput = {
  autoWarmup: true,
  browserCookies: "enc-cookies",
  platform: "INSTAGRAM",
};

const ineligibleIG: WarmupEligibleAccountInput = {
  autoWarmup: false,
  browserCookies: null,
  platform: "INSTAGRAM",
};

describe("the warmup-bot entitlement after Q17", () => {
  it("PRO and MAX both have a non-zero daily warmup allowance", () => {
    // THE Q17 §1 REGRESSION GUARD. If deleting the ULTRA restriction had been
    // mistakenly implemented as a "fold" (blocking PRO/MAX the way ULTRA was
    // blocked), these would be 0 and every paying creator would silently lose
    // the warmup bot.
    expect(PLAN_LIMITS.PRO.warmupsPerDay).toBeGreaterThan(0);
    expect(PLAN_LIMITS.MAX.warmupsPerDay).toBeGreaterThan(0);
  });

  it("FREE and LITE remain at zero — the block that SHOULD exist still does", () => {
    // Deleting one restriction must not have deleted the others. The marketed
    // copy says warmup is "available on Pro and Max".
    expect(PLAN_LIMITS.FREE.warmupsPerDay).toBe(0);
    expect(PLAN_LIMITS.LITE.warmupsPerDay).toBe(0);
  });
});

describe("shouldScheduleWarmupAtCreation", () => {
  it("schedules when runWarmup is on and an account is eligible", () => {
    expect(shouldScheduleWarmupAtCreation(true, [eligibleIG])).toBe(true);
  });

  it("does not schedule when the per-post runWarmup flag is off", () => {
    expect(shouldScheduleWarmupAtCreation(false, [eligibleIG])).toBe(false);
  });

  it("does not schedule when no selected account is warmup-eligible", () => {
    expect(shouldScheduleWarmupAtCreation(true, [ineligibleIG])).toBe(false);
  });

  it("takes no plan argument — the gate is not plan-keyed", () => {
    // Pins the SIGNATURE, not just the behaviour. The third parameter was the
    // ULTRA block; if someone re-adds a plan parameter here, that is the "fold"
    // Q17 §1 forbids and this fails.
    expect(shouldScheduleWarmupAtCreation).toHaveLength(2);
  });
});
