/**
 * Unit tests for `impersonationViewPlanStatus` (lib/plan.ts) — the synthetic,
 * in-memory plan status returned to a community/brand LEADER while they are
 * doing a read-only "View as" of a creator (BUG 1).
 *
 * The client plan gates (`InspirationCreatorsPage` → Research Desk, `Sidebar`
 * nav filter) read `isPro` / `isMax` / `trial.isTrialing` from this shape. The
 * grant must therefore:
 *   - report FULL Max-level access (so every gated page renders),
 *   - carry MAX plan limits,
 *   - NOT masquerade as a creator trial (no trial CTAs over the creator's app),
 *   - flag itself as an impersonation grant,
 *   - keep the SAME shape as getPlanStatus so existing consumers work unchanged.
 *
 * Pure function — no DB, no mocks needed.
 */
import { describe, it, expect } from "vitest";
import {
  impersonationViewPlanStatus,
  PLAN_LIMITS,
} from "@/lib/plan";

describe("impersonationViewPlanStatus — full read-only view grant", () => {
  it("grants Pro AND Max access so every gated creator page renders", () => {
    const status = impersonationViewPlanStatus();
    expect(status.isPro).toBe(true);
    expect(status.isMax).toBe(true);
    expect(status.plan).toBe("MAX");
  });

  it("is credit-metered — the grant is MAX, and MAX is a Hyper Credits plan", () => {
    expect(impersonationViewPlanStatus().creditMetered).toBe(true);
  });

  it("is NOT flagged as an admin grant", () => {
    expect(impersonationViewPlanStatus().isAdmin).toBe(false);
  });

  it("flags itself as an impersonation grant", () => {
    expect(impersonationViewPlanStatus().impersonating).toBe(true);
  });

  it("does NOT masquerade as a creator trial (no trial CTAs over the app)", () => {
    const status = impersonationViewPlanStatus();
    expect(status.trialUser).toBe(false);
    expect(status.trial.isTrialing).toBe(false);
    expect(status.trial.trialExpired).toBe(false);
    // ⛳ WAS `daysLeft`, THEN `trialPostsUsed` (both 2026-08-31). The payload
    // carries neither a server-computed day count (the client derives it from
    // `trialEndsAt`) nor the trial post-budget numbers (no reader; removed with
    // the `scheduledPost.count` behind them). The property is unchanged — "this
    // view signals NO live trial" — and `trialEndsAt` is what carries it now.
    expect(status.trial.trialEndsAt).toBeNull();
    // …and the removed fields must not come back as a zero, which would render
    // as "0 of 5 videos left" over somebody else's app.
    expect(status.trial).not.toHaveProperty("trialPostsUsed");
    expect(status.trial).not.toHaveProperty("postsRemaining");
    // trialDecisionMade=true + needsDecision=false → no trial-decision prompt.
    expect(status.trialDecisionMade).toBe(true);
    expect(status.needsDecision).toBe(false);
  });

  it("carries MAX plan limits (the broadest tier)", () => {
    const status = impersonationViewPlanStatus();
    expect(status.limits).toEqual(PLAN_LIMITS.MAX);
    expect(status.posts.limit).toBe(PLAN_LIMITS.MAX.postsPerDay);
    expect(status.campaigns.limit).toBe(PLAN_LIMITS.MAX.campaigns);
  });

  it("has no plan expiry (view grant is not a time-bound subscription)", () => {
    expect(impersonationViewPlanStatus().planExpiresAt).toBeNull();
  });

  it("keeps the same top-level shape as getPlanStatus consumers expect", () => {
    const status = impersonationViewPlanStatus();
    // Keys the Sidebar / Research Desk gate / dashboard read.
    for (const key of [
      "plan",
      "storedPlan",
      "isPro",
      "isMax",
      "isAdmin",
      "trialUser",
      "limits",
      "trial",
      "posts",
      "uploads",
      "campaigns",
    ]) {
      expect(status).toHaveProperty(key);
    }
  });

  it("is deterministic — same access decision for any creator", () => {
    expect(impersonationViewPlanStatus()).toEqual(impersonationViewPlanStatus());
  });
});
