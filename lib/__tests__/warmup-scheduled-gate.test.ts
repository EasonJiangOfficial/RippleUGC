/**
 * Unit tests for the shared warmup-gating helpers (lib/posts/warmup-gate.ts).
 *
 * These exercise the REAL logic that the creation route and the planner JSX
 * import — not a private mirror of each rule. The key correctness property
 * under test: `warmupScheduled === false` means the creation path never sets
 * the flag, so turning "Run warmup" off and clicking "Cancel warmup" both
 * reliably stop warmup scheduling.
 *
 * NOTE (2026-07-12): the automated warmup bot (and its publish-worker enqueue
 * gate) was removed per owner decision — VAs do warmups. Worker-path assertions
 * were deleted accordingly.
 */
import { describe, it, expect, vi } from "vitest";

// These tests exercise the underlying eligibility/gating RULES, which only
// apply when the warmup feature is enabled. Force the flag ON here. The
// shelved-state behavior (flag off → everything false) is covered separately
// in warmup-feature-flag.test.ts.
vi.mock("@/lib/feature-flags", () => ({ WARMUP_FEATURE_ENABLED: true }));

import {
  isWarmupEligibleAccount,
  shouldScheduleWarmupAtCreation,
  type WarmupEligibleAccountInput,
} from "@/lib/posts/warmup-gate";

const eligibleIG: WarmupEligibleAccountInput = {
  autoWarmup: true,
  browserCookies: "enc-cookies",
  platform: "INSTAGRAM",
};
const eligibleTikTok: WarmupEligibleAccountInput = {
  autoWarmup: true,
  browserCookies: "enc-cookies",
  platform: "TIKTOK",
};

// ─── isWarmupEligibleAccount ──────────────────────────────────────────────────

describe("isWarmupEligibleAccount", () => {
  it("is true for an Instagram account with autoWarmup + cookies", () => {
    expect(isWarmupEligibleAccount(eligibleIG)).toBe(true);
  });

  it("is true for a TikTok account with autoWarmup + cookies", () => {
    expect(isWarmupEligibleAccount(eligibleTikTok)).toBe(true);
  });

  it("is false when autoWarmup is off", () => {
    expect(isWarmupEligibleAccount({ ...eligibleIG, autoWarmup: false })).toBe(false);
  });

  it("is false when there are no browser cookies (no bot session possible)", () => {
    expect(isWarmupEligibleAccount({ ...eligibleIG, browserCookies: null })).toBe(false);
    expect(isWarmupEligibleAccount({ ...eligibleIG, browserCookies: "" })).toBe(false);
  });

  it("is false for YouTube (API-only, no browser bot)", () => {
    expect(isWarmupEligibleAccount({ ...eligibleIG, platform: "YOUTUBE" })).toBe(false);
  });

  it("is false for Facebook (PFM/API-only — WARMUP_PLATFORMS must never include it)", () => {
    expect(isWarmupEligibleAccount({ ...eligibleIG, platform: "FACEBOOK" })).toBe(false);
  });
});

// ─── Creation-path gate: shouldScheduleWarmupAtCreation ──────────────────────
//
// This is the value POST /api/posts writes to ScheduledPost.warmupScheduled.

describe("shouldScheduleWarmupAtCreation (creation path)", () => {
  it("schedules warmup when runWarmup is on and an eligible account is present", () => {
    expect(shouldScheduleWarmupAtCreation(true, [eligibleIG])).toBe(true);
  });

  it("does NOT schedule warmup when runWarmup is off — even with eligible accounts", () => {
    // Turning the "Run warmup" toggle OFF at creation must stop warmup.
    expect(shouldScheduleWarmupAtCreation(false, [eligibleIG, eligibleTikTok])).toBe(false);
  });

  it("does NOT schedule warmup when no account is eligible", () => {
    expect(
      shouldScheduleWarmupAtCreation(true, [{ ...eligibleIG, autoWarmup: false }]),
    ).toBe(false);
    expect(shouldScheduleWarmupAtCreation(true, [])).toBe(false);
  });
});

// NOTE (2026-07-12): the worker-path gate `shouldEnqueueWarmupAtPublish` and
// the cross-path (creation→worker) invariant tests were removed here — the
// automated warmup bot that enqueued at publish time was deleted (owner
// decision: VAs do warmups). The creation-path gate `shouldScheduleWarmupAtCreation`
// (still live; it writes ScheduledPost.warmupScheduled) stays covered above.
//
// Tier B cleanup (this commit) also removed `showCancelWarmupButton` and its
// test coverage here — the planner's "Cancel warmup" button and the backend
// route it called were both already unreachable (dead code, no live caller).
