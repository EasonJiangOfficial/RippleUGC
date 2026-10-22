/**
 * The 7-day MAX trial's credit grant.
 *
 * Spec change 2026-10-21. Owner: *"disable the credits system except for
 * editing"*; credit amounts *"Pro 56 / Max 80 / trial 20"*. The trial is now
 * five edits and nothing else; the boosted-post half and the included boosted
 * campaign are gone. The grant stays DERIVED through `priceCredits`, so a v4
 * rate table that changes `EDIT` moves the constant and this test together.
 */
import { describe, expect, it } from "vitest";

import { CREDIT_RATE_VERSION, priceCredits } from "../rates";
import {
  TRIAL_CREDIT_GRANT,
  TRIAL_GRANT_EDITS,
  TRIAL_GRANT_PLATFORMS_PER_VIDEO,
  TRIAL_GRANT_PLATFORM_POSTS,
  TRIAL_GRANT_VIDEOS,
  TRIAL_INCLUDED_BOOSTED_CAMPAIGNS,
} from "../trial-grant";

describe("the trial grant is derived from the live rate table", () => {
  it("equals 5 edits and nothing else", () => {
    expect(TRIAL_CREDIT_GRANT).toBe(priceCredits("EDIT", TRIAL_GRANT_EDITS, CREDIT_RATE_VERSION));
  });

  it("is 20 at rate table v3 (owner, 2026-10-21: trial 20)", () => {
    if (CREDIT_RATE_VERSION !== 3) return;
    expect(TRIAL_CREDIT_GRANT).toBe(20);
  });

  it("carries the owner's quantities", () => {
    expect(TRIAL_GRANT_EDITS).toBe(5);
    expect(TRIAL_GRANT_VIDEOS).toBe(5);
  });

  it("funds no boosted posting and no boosted campaign", () => {
    expect(TRIAL_GRANT_PLATFORMS_PER_VIDEO).toBe(0);
    expect(TRIAL_GRANT_PLATFORM_POSTS).toBe(0);
    expect(TRIAL_INCLUDED_BOOSTED_CAMPAIGNS).toBe(0);
  });

  it("is a clean half-credit multiple, like every other amount in the ledger", () => {
    expect(TRIAL_CREDIT_GRANT * 2).toBe(Math.round(TRIAL_CREDIT_GRANT * 2));
  });
});
