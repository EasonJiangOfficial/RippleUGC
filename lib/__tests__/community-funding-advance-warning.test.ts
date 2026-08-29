/**
 * THE ADVANCE WARNING for the Creator Catalyst cohort.
 *
 * Every wind-down surface used to fire only at `planExpiresAt <= now`, so the
 * cohort's first notice was the lockout — and for the seven $0.00
 * subscriptions that renew between Sept 7 and Sept 14 the notice they got
 * BEFORE that was a renewal receipt reading "you are subscribed and fine".
 * Owner: *"If they renew before the 15th they should get the warning before
 * the 15th"*.
 *
 * What is pinned here is the property that makes the warning safe: it is the
 * exact complement of the wall, so warning somebody can never lock them out.
 */
import { describe, it, expect } from "vitest";

import {
  COMMUNITY_FUNDING_ENDS_AT,
  hasPendingPlanExpiry,
  needsExpiredPlanDecision,
} from "@/lib/plan-expiry";
import {
  COMMUNITY_FUNDING_ENDED_BODY,
  COMMUNITY_FUNDING_ENDED_HEADLINE,
  communityFundingDaysLeft,
  communityFundingEndingBody,
  communityFundingEndingHeadline,
  communityFundingEndsOnLabel,
} from "@/app/trial-copy";

/** A week before the cutoff — inside the window the seven early renewals land in. */
const BEFORE = new Date(COMMUNITY_FUNDING_ENDS_AT.getTime() - 7 * 86_400_000);
/** A week after. */
const AFTER = new Date(COMMUNITY_FUNDING_ENDS_AT.getTime() + 7 * 86_400_000);

const member = (over: Partial<Parameters<typeof hasPendingPlanExpiry>[0]> = {}) => ({
  planExpiresAt: COMMUNITY_FUNDING_ENDS_AT,
  plan: "MAX",
  isCoachingAccount: false,
  ...over,
});

describe("a cohort member BEFORE the cutoff is warned and NOT walled", () => {
  it("warns them", () => {
    expect(hasPendingPlanExpiry(member(), BEFORE)).toBe(true);
  });

  it("does not wall them", () => {
    // ⛔ The single most important assertion in this file. Warning early is the
    // ask; walling early is what happens on the 15th and must not move.
    expect(needsExpiredPlanDecision(member(), BEFORE)).toBe(false);
  });
});

describe("the same member AFTER the cutoff is walled, and no longer warned", () => {
  it("is walled", () => {
    expect(needsExpiredPlanDecision(member(), AFTER)).toBe(true);
  });

  it("is not also warned — the two states are mutually exclusive", () => {
    expect(hasPendingPlanExpiry(member(), AFTER)).toBe(false);
  });

  it("the exact instant belongs to the wall, never to the warning", () => {
    const at = COMMUNITY_FUNDING_ENDS_AT;
    expect(needsExpiredPlanDecision(member(), at)).toBe(true);
    expect(hasPendingPlanExpiry(member(), at)).toBe(false);
  });
});

describe("nobody outside the wind-down is warned", () => {
  it("an ordinary paying account has no scheduled end and sees neither", () => {
    // `planExpiresAt` is sourced from `subscription.cancel_at`, which is null
    // on a healthy ongoing subscription. This is the whole product.
    const ordinary = member({ planExpiresAt: null });
    expect(hasPendingPlanExpiry(ordinary, BEFORE)).toBe(false);
    expect(needsExpiredPlanDecision(ordinary, BEFORE)).toBe(false);
    expect(hasPendingPlanExpiry(ordinary, AFTER)).toBe(false);
    expect(needsExpiredPlanDecision(ordinary, AFTER)).toBe(false);
  });

  it("an ADMIN is carved out of the warning exactly as it is out of the wall", () => {
    const admin = member({ plan: "ADMIN" });
    expect(hasPendingPlanExpiry(admin, BEFORE)).toBe(false);
    expect(needsExpiredPlanDecision(admin, AFTER)).toBe(false);
  });

  it("a coaching account is carved out too — a seat is a role, not a purchase", () => {
    const coaching = member({ isCoachingAccount: true });
    expect(hasPendingPlanExpiry(coaching, BEFORE)).toBe(false);
    expect(needsExpiredPlanDecision(coaching, AFTER)).toBe(false);
  });
});

describe("the copy reads its date from the constant", () => {
  it("names the cutoff, in UTC, in both the headline and the body", () => {
    const label = communityFundingEndsOnLabel(COMMUNITY_FUNDING_ENDS_AT);
    expect(communityFundingEndingHeadline(COMMUNITY_FUNDING_ENDS_AT)).toContain(label);
    expect(communityFundingEndingBody(COMMUNITY_FUNDING_ENDS_AT)).toContain(label);
  });

  it("moving the cutoff moves the copy, with nothing else to change", () => {
    // The owner has not settled between Sept 15 and Sept 16 UTC. Both readings
    // must render correctly, which is only true while the date is a parameter.
    expect(communityFundingEndsOnLabel(new Date("2026-09-15T00:00:00.000Z"))).toBe(
      "September 15, 2026",
    );
    expect(communityFundingEndsOnLabel(new Date("2026-09-16T00:00:00.000Z"))).toBe(
      "September 16, 2026",
    );
  });

  it("is future tense, and the ended copy stays past tense", () => {
    // "has ended" said to somebody who can still post today is false, and is
    // the sentence that would make them stop using access they still have.
    expect(communityFundingEndingBody(COMMUNITY_FUNDING_ENDS_AT)).toContain("ends on");
    expect(communityFundingEndingBody(COMMUNITY_FUNDING_ENDS_AT)).not.toContain(
      "has ended",
    );
    expect(COMMUNITY_FUNDING_ENDED_BODY).toContain("has ended");
    expect(COMMUNITY_FUNDING_ENDED_HEADLINE).not.toContain(
      communityFundingEndsOnLabel(COMMUNITY_FUNDING_ENDS_AT),
    );
  });

  it("carries the three facts the cohort needs: what happens, safety, what to do", () => {
    const body = communityFundingEndingBody(COMMUNITY_FUNDING_ENDS_AT);
    expect(body).toContain("Creator Catalyst");
    expect(body).toContain("safe");
    expect(body).toContain("Pick a plan");
  });
});

describe("the days-remaining counter", () => {
  it("counts the last partial day as a day", () => {
    const half = new Date(COMMUNITY_FUNDING_ENDS_AT.getTime() - 43_200_000);
    expect(communityFundingDaysLeft(COMMUNITY_FUNDING_ENDS_AT, half)).toBe(1);
  });

  it("counts a whole week as seven", () => {
    expect(communityFundingDaysLeft(COMMUNITY_FUNDING_ENDS_AT, BEFORE)).toBe(7);
  });

  it("clamps at zero, so a clock past the cutoff never renders a negative", () => {
    expect(communityFundingDaysLeft(COMMUNITY_FUNDING_ENDS_AT, AFTER)).toBe(0);
  });
});
