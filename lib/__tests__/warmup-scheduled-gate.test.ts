/**
 * Unit tests for the shared warmup-gating helpers (lib/posts/warmup-gate.ts).
 *
 * These exercise the REAL logic that the creation route, the publish worker,
 * and the planner JSX all import — not a private mirror of each rule. The key
 * correctness property under test: `warmupScheduled === false` stops warmup at
 * BOTH the creation path (the flag is never set) AND the worker path (the
 * worker refuses to enqueue), so turning "Run warmup" off and clicking
 * "Cancel warmup" both reliably stop ALL warmup.
 */
import { describe, it, expect, vi } from "vitest";

// These tests exercise the underlying eligibility/gating RULES, which only
// apply when the warmup feature is enabled. Force the flag ON here. The
// shelved-state behavior (flag off → everything false) is covered separately
// in warmup-feature-flag.test.ts.
vi.mock("@/lib/feature-flags", () => ({ WARMUP_FEATURE_ENABLED: true }));

import {
  isWarmupEligibleAccount,
  isBrandSponsoredCampaign,
  shouldScheduleWarmupAtCreation,
  shouldEnqueueWarmupAtPublish,
  showCancelWarmupButton,
  type WarmupEligibleAccountInput,
} from "@/lib/posts/warmup-gate";

const FUTURE = new Date(Date.now() + 60 * 60 * 1000).toISOString(); // +1 hour
const PAST = new Date(Date.now() - 60 * 60 * 1000).toISOString(); // -1 hour

// A brand-sponsored campaign — required for an account to be warmup-eligible.
const brandCampaign = { brandId: "brand_1", brand: { orgType: "BRAND" } };

const eligibleIG: WarmupEligibleAccountInput = {
  autoWarmup: true,
  browserCookies: "enc-cookies",
  platform: "INSTAGRAM",
  campaign: brandCampaign,
};
const eligibleTikTok: WarmupEligibleAccountInput = {
  autoWarmup: true,
  browserCookies: "enc-cookies",
  platform: "TIKTOK",
  campaign: brandCampaign,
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

  // ── Brand-only gate (the new scoping) ───────────────────────────────────────

  it("is false on an own/creator-only campaign (brandId == null)", () => {
    expect(
      isWarmupEligibleAccount({
        ...eligibleIG,
        campaign: { brandId: null, brand: null },
      }),
    ).toBe(false);
  });

  it("is false when the account has no campaign at all", () => {
    expect(isWarmupEligibleAccount({ ...eligibleIG, campaign: null })).toBe(false);
    expect(
      isWarmupEligibleAccount({ ...eligibleIG, campaign: undefined }),
    ).toBe(false);
  });

  it("is false on a COMMUNITY org campaign (brandId set but orgType=COMMUNITY)", () => {
    expect(
      isWarmupEligibleAccount({
        ...eligibleIG,
        campaign: { brandId: "community_1", brand: { orgType: "COMMUNITY" } },
      }),
    ).toBe(false);
  });

  it("is true on a real brand-sponsored campaign (orgType=BRAND)", () => {
    expect(
      isWarmupEligibleAccount({
        ...eligibleIG,
        campaign: { brandId: "brand_1", brand: { orgType: "BRAND" } },
      }),
    ).toBe(true);
  });
});

// ─── Brand-sponsored predicate: isBrandSponsoredCampaign ─────────────────────

describe("isBrandSponsoredCampaign", () => {
  it("is true for a brand campaign (brandId set, orgType BRAND)", () => {
    expect(
      isBrandSponsoredCampaign({ brandId: "b1", brand: { orgType: "BRAND" } }),
    ).toBe(true);
  });

  it("is FALSE (fail-closed) when brandId is set but the brand relation/orgType isn't loaded", () => {
    // Fail-closed (Codex): we can't prove it's a non-community brand without
    // orgType, so deny — callers MUST select campaign.brand.orgType. This keeps
    // a community campaign (or an unloaded relation) from slipping through.
    expect(isBrandSponsoredCampaign({ brandId: "b1", brand: null })).toBe(false);
    expect(isBrandSponsoredCampaign({ brandId: "b1" })).toBe(false);
  });

  it("is false for an own/creator-only campaign (brandId null)", () => {
    expect(isBrandSponsoredCampaign({ brandId: null })).toBe(false);
    expect(
      isBrandSponsoredCampaign({ brandId: null, brand: { orgType: "BRAND" } }),
    ).toBe(false);
  });

  it("is false for a COMMUNITY org (brandId set, orgType COMMUNITY)", () => {
    expect(
      isBrandSponsoredCampaign({ brandId: "c1", brand: { orgType: "COMMUNITY" } }),
    ).toBe(false);
  });

  it("is false for null / undefined campaign", () => {
    expect(isBrandSponsoredCampaign(null)).toBe(false);
    expect(isBrandSponsoredCampaign(undefined)).toBe(false);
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

// ─── Worker-path gate: shouldEnqueueWarmupAtPublish ──────────────────────────
//
// The publish worker enqueues warmup ONLY when this returns true.

describe("shouldEnqueueWarmupAtPublish (worker path)", () => {
  it("enqueues warmup when warmupScheduled is true and an eligible target exists", () => {
    expect(shouldEnqueueWarmupAtPublish(true, [eligibleIG])).toBe(true);
  });

  it("does NOT enqueue warmup when warmupScheduled is false — even with eligible targets", () => {
    // This is the core fix: warmupScheduled=false (runWarmup off OR cancel-warmup)
    // hard-stops the worker from enqueuing, so cancellation actually works.
    expect(shouldEnqueueWarmupAtPublish(false, [eligibleIG, eligibleTikTok])).toBe(false);
  });

  it("does NOT enqueue warmup when warmupScheduled is true but no eligible target remains", () => {
    expect(
      shouldEnqueueWarmupAtPublish(true, [{ ...eligibleIG, autoWarmup: false }]),
    ).toBe(false);
    expect(shouldEnqueueWarmupAtPublish(true, [])).toBe(false);
  });
});

// ─── Cross-path invariant: warmupScheduled=false stops warmup EVERYWHERE ──────

describe("warmupScheduled=false stops warmup at both creation and worker paths", () => {
  const accounts = [eligibleIG, eligibleTikTok];

  it("runWarmup=false → creation never sets the flag → worker never enqueues", () => {
    // 1. Creation path: runWarmup off → flag is false.
    const warmupScheduled = shouldScheduleWarmupAtCreation(false, accounts);
    expect(warmupScheduled).toBe(false);

    // 2. Worker path: given that false flag, the worker refuses to enqueue
    //    regardless of how eligible the accounts are.
    expect(shouldEnqueueWarmupAtPublish(warmupScheduled, accounts)).toBe(false);
  });

  it("cancel-warmup (flag cleared to false) → worker never enqueues on the next publish", () => {
    // The cancel-warmup route + the CANCELLED-status path set warmupScheduled=false.
    const afterCancel = false;
    expect(shouldEnqueueWarmupAtPublish(afterCancel, accounts)).toBe(false);
  });

  it("happy path stays intact: runWarmup=true → flag true → worker enqueues", () => {
    const warmupScheduled = shouldScheduleWarmupAtCreation(true, accounts);
    expect(warmupScheduled).toBe(true);
    expect(shouldEnqueueWarmupAtPublish(warmupScheduled, accounts)).toBe(true);
  });
});

// ─── Planner JSX gate: showCancelWarmupButton ────────────────────────────────
//
// The exact rule rendered by components/posts/PlannerSlideout.tsx (it imports
// THIS function), so these assertions cover the real component behavior.

describe("showCancelWarmupButton gate", () => {
  it("shows the button when all conditions are satisfied", () => {
    expect(
      showCancelWarmupButton({
        warmupScheduled: true,
        status: "SCHEDULED",
        scheduledAt: FUTURE,
        warmupCancelled: false,
      }),
    ).toBe(true);
  });

  it("hides the button for legacy PENDING_APPROVAL (approval removed — only SCHEDULED qualifies)", () => {
    expect(
      showCancelWarmupButton({
        warmupScheduled: true,
        status: "PENDING_APPROVAL",
        scheduledAt: FUTURE,
        warmupCancelled: false,
      }),
    ).toBe(false);
  });

  it("hides the button when warmupScheduled is false (warmup was never queued)", () => {
    expect(
      showCancelWarmupButton({
        warmupScheduled: false,
        status: "SCHEDULED",
        scheduledAt: FUTURE,
        warmupCancelled: false,
      }),
    ).toBe(false);
  });

  it("hides the button when status is PUBLISHED", () => {
    expect(
      showCancelWarmupButton({
        warmupScheduled: true,
        status: "PUBLISHED",
        scheduledAt: FUTURE,
        warmupCancelled: false,
      }),
    ).toBe(false);
  });

  it("hides the button when status is FAILED", () => {
    expect(
      showCancelWarmupButton({
        warmupScheduled: true,
        status: "FAILED",
        scheduledAt: FUTURE,
        warmupCancelled: false,
      }),
    ).toBe(false);
  });

  it("hides the button when scheduledAt is in the past", () => {
    expect(
      showCancelWarmupButton({
        warmupScheduled: true,
        status: "SCHEDULED",
        scheduledAt: PAST,
        warmupCancelled: false,
      }),
    ).toBe(false);
  });

  it("hides the button when warmupCancelled is true (already cancelled this session)", () => {
    expect(
      showCancelWarmupButton({
        warmupScheduled: true,
        status: "SCHEDULED",
        scheduledAt: FUTURE,
        warmupCancelled: true,
      }),
    ).toBe(false);
  });

  it("hides the button when both warmupScheduled and warmupCancelled are false", () => {
    expect(
      showCancelWarmupButton({
        warmupScheduled: false,
        status: "SCHEDULED",
        scheduledAt: FUTURE,
        warmupCancelled: false,
      }),
    ).toBe(false);
  });
});
