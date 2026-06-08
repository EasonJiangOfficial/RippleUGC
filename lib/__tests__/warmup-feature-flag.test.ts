/**
 * Kill-switch test: when WARMUP_FEATURE_ENABLED is false (the shelved default),
 * the shared gate must treat EVERY account as ineligible, so neither the
 * creation route marks a post warmup-scheduled nor the worker enqueues a
 * warmup session — regardless of stored autoWarmup, cookies, or runWarmup.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/feature-flags", () => ({ WARMUP_FEATURE_ENABLED: false }));

import {
  isWarmupEligibleAccount,
  shouldScheduleWarmupAtCreation,
  shouldEnqueueWarmupAtPublish,
  type WarmupEligibleAccountInput,
} from "@/lib/posts/warmup-gate";

const fullyEligible: WarmupEligibleAccountInput = {
  autoWarmup: true,
  browserCookies: "enc-cookies",
  platform: "INSTAGRAM",
  // On a brand-sponsored campaign — so the ONLY thing keeping it ineligible in
  // these tests is the kill-switch, not the brand-only gate.
  campaign: { brandId: "brand_1", brand: { orgType: "BRAND" } },
};

describe("warmup kill switch (WARMUP_FEATURE_ENABLED=false)", () => {
  it("no account is eligible even with autoWarmup + cookies + a browser platform", () => {
    expect(isWarmupEligibleAccount(fullyEligible)).toBe(false);
  });

  it("creation never marks a post warmup-scheduled, even with runWarmup=true", () => {
    expect(shouldScheduleWarmupAtCreation(true, [fullyEligible])).toBe(false);
  });

  it("worker never enqueues warmup, even with warmupScheduled=true", () => {
    expect(shouldEnqueueWarmupAtPublish(true, [fullyEligible])).toBe(false);
  });
});
