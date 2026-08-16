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

  it("is NOT flagged as VA-managed — a leader viewing-as is not on the staff roster", () => {
    // Explicit false (not merely absent): the Drive READY-folder field
    // (DriveReadyFolderField, keyed off isVaManaged) must fail closed while
    // impersonating, since the view is read-only and the leader is not the
    // rostered creator being viewed.
    //
    // Was `isUltra` until spec Q17 deleted that tier. Note the flag stays FALSE
    // even though the grant hands out full MAX access above — that is the
    // entitlement/membership split: impersonation grants ENTITLEMENTS, never a
    // staff assignment.
    expect(impersonationViewPlanStatus().isVaManaged).toBe(false);
  });

  it("flags itself as an impersonation grant", () => {
    expect(impersonationViewPlanStatus().impersonating).toBe(true);
  });

  it("does NOT masquerade as a creator trial (no trial CTAs over the app)", () => {
    const status = impersonationViewPlanStatus();
    expect(status.trialUser).toBe(false);
    expect(status.trial.isTrialing).toBe(false);
    expect(status.trial.trialExpired).toBe(false);
    // ⚠️ Was `expect(status.trial.daysLeft).toBe(0)`. The field is gone: the
    // trial has no clock (owner ruling, 2026-08-15), and a field that always
    // read 0 is an invitation to render "0 days left".
    expect(status.trial).not.toHaveProperty("daysLeft");
    expect(status.trial.trialEndsAt).toBeNull();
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
      "isVaManaged",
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
