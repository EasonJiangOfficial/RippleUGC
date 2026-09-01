/**
 * The 7-day MAX trial's credit grant (owner, 2026-08-31).
 *
 * The point of these assertions is that the grant is DERIVED. A literal would
 * pass a test that hard-codes the same literal, so the arithmetic is re-stated
 * here through `priceCredits` — if a v4 rate table changes `EDIT` or
 * `PREMIUM_POST`, both this test and the constant move together, and a stale
 * hand-written number is what fails.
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
  it("equals 5 edits + (5 videos x 3 platforms) boosted platform-posts", () => {
    expect(TRIAL_CREDIT_GRANT).toBe(
      priceCredits("EDIT", TRIAL_GRANT_EDITS, CREDIT_RATE_VERSION) +
        priceCredits("PREMIUM_POST", TRIAL_GRANT_PLATFORM_POSTS, CREDIT_RATE_VERSION),
    );
  });

  it("is 27.5 at rate table v3 — the figure the owner's words produce today", () => {
    // ⚠️ Guarded on the VERSION so this cannot silently assert a stale number:
    // when v4 lands, this expectation is skipped and the derivation test above
    // is what still holds.
    if (CREDIT_RATE_VERSION !== 3) return;
    expect(TRIAL_CREDIT_GRANT).toBe(27.5);
  });

  it("carries the owner's quantities verbatim", () => {
    expect(TRIAL_GRANT_EDITS).toBe(5);
    expect(TRIAL_GRANT_VIDEOS).toBe(5);
    expect(TRIAL_GRANT_PLATFORMS_PER_VIDEO).toBe(3);
    expect(TRIAL_GRANT_PLATFORM_POSTS).toBe(15);
  });

  it("does NOT fund a boosted campaign — that one is included, not bought", () => {
    // Owner: "have one included with their trial that they can create". The
    // trial runs on MAX, whose plan allowance already covers it, so
    // BOOSTED_CAMPAIGN (30) must not appear in the grant. If it did, the grant
    // would more than double.
    expect(TRIAL_INCLUDED_BOOSTED_CAMPAIGNS).toBe(1);
    expect(TRIAL_CREDIT_GRANT).toBeLessThan(
      priceCredits("BOOSTED_CAMPAIGN", 1, CREDIT_RATE_VERSION),
    );
  });

  it("is ONE grant, not two — it does not fund ten videos", () => {
    // The two owner sentences are the same allowance stated twice. Double
    // counting them would fund 10 edits and 30 platform-posts.
    const doubled =
      priceCredits("EDIT", TRIAL_GRANT_EDITS * 2, CREDIT_RATE_VERSION) +
      priceCredits("PREMIUM_POST", TRIAL_GRANT_PLATFORM_POSTS * 2, CREDIT_RATE_VERSION);
    expect(TRIAL_CREDIT_GRANT).toBeLessThan(doubled);
    expect(TRIAL_CREDIT_GRANT * 2).toBe(doubled);
  });

  it("is a clean half-credit multiple, like every other amount in the ledger", () => {
    expect(TRIAL_CREDIT_GRANT * 2).toBe(Math.round(TRIAL_CREDIT_GRANT * 2));
  });
});
