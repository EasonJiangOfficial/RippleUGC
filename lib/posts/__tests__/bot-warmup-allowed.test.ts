/**
 * ULTRA bot-warmup block — isBotWarmupAllowed + gate integration.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/feature-flags", () => ({ WARMUP_FEATURE_ENABLED: true }));

import {
  isBotWarmupAllowed,
  shouldScheduleWarmupAtCreation,
  shouldEnqueueWarmupAtPublish,
  type WarmupEligibleAccountInput,
} from "@/lib/posts/warmup-gate";
import type { EffectivePlanUser } from "@/lib/plan";

const eligibleIG: WarmupEligibleAccountInput = {
  autoWarmup: true,
  browserCookies: "enc-cookies",
  platform: "INSTAGRAM",
};

const maxUser: EffectivePlanUser = {
  plan: "MAX",
  trialEndsAt: null,
  stripeSubscriptionId: "sub_123",
  trialDecisionMade: true,
};

const ultraUser: EffectivePlanUser = {
  plan: "ULTRA",
  trialEndsAt: new Date(Date.now() + 7 * 86_400_000),
  stripeSubscriptionId: null,
  trialDecisionMade: true,
};

describe("isBotWarmupAllowed", () => {
  it("allows bot warmup for MAX users", () => {
    expect(isBotWarmupAllowed(maxUser)).toBe(true);
  });

  it("blocks bot warmup for ULTRA even during an active trial", () => {
    expect(isBotWarmupAllowed(ultraUser)).toBe(false);
  });
});

describe("ULTRA bot block in warmup gates", () => {
  it("does not schedule warmup at creation for ULTRA", () => {
    expect(shouldScheduleWarmupAtCreation(true, [eligibleIG], ultraUser)).toBe(
      false,
    );
  });

  it("does not enqueue bot warmup at publish for ULTRA", () => {
    expect(
      shouldEnqueueWarmupAtPublish(true, [eligibleIG], ultraUser),
    ).toBe(false);
  });

  it("still schedules warmup for MAX when accounts are eligible", () => {
    expect(shouldScheduleWarmupAtCreation(true, [eligibleIG], maxUser)).toBe(
      true,
    );
  });
});
