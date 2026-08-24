/**
 * Unit tests for the drive-watch OWNER-PLAN re-check (lib/drive/plan-gate.ts).
 *
 * The bug this closes: the poller never re-checks the folder owner's plan, so a
 * folder provisioned during a trial keeps auto-importing FOREVER after the plan
 * lapses. evaluateDriveWatchPlan resolves the owner's EFFECTIVE plan (active
 * trials count; expired trials lapse to FREE) and fails CLOSED for any tier
 * below the PRO+ set that gated creation, and for an unresolvable owner.
 *
 * Pure helper — no DB, no mocks. Every plan shape below mirrors a real
 * User-row shape the DB produces (see lib/plan.ts effectivePlan + trial-gate).
 */
import { describe, it, expect } from "vitest";

import {
  evaluateDriveWatchPlan,
  driveWatchPlanSkipMessage,
} from "@/lib/drive/plan-gate";
import type { EffectivePlanUser, Plan } from "@/lib/plan";

const HOUR = 60 * 60 * 1000;
const future = () => new Date(Date.now() + 48 * HOUR);
const past = () => new Date(Date.now() - 48 * HOUR);

/**
 * A spent trial budget: five settled posts, the shape EFFECTIVE_PLAN_SELECT
 * produces. ⚠️ SINCE THE OWNER RULING (2026-08-15) A PAST `trialEndsAt` NO
 * LONGER ENDS A TRIAL — the trial is five posted videos and `trialEndsAt` is
 * only the marker that one exists. Every fixture below that means "this trial
 * is over" therefore carries this, not just a past date.
 */
const SPENT = Array.from({ length: 5 }, (_, i) => ({
  createdAt: new Date(2026, 0, i + 1),
}));


/** A fully-subscribed (paid) user on the given plan — never trial-gated. */
function paid(plan: Plan): EffectivePlanUser {
  return {
    plan,
    trialEndsAt: null,
    stripeSubscriptionId: "sub_live123",
    trialDecisionMade: true,
  };
}

describe("evaluateDriveWatchPlan — allowed tiers (PRO+)", () => {
  it("allows a paid PRO owner", () => {
    expect(evaluateDriveWatchPlan(paid("PRO"))).toEqual({
      allowed: true,
      plan: "PRO",
    });
  });

  it("allows a paid MAX owner", () => {
    expect(evaluateDriveWatchPlan(paid("MAX"))).toEqual({
      allowed: true,
      plan: "MAX",
    });
  });

  it("allows an ADMIN owner (operator-granted)", () => {
    const admin: EffectivePlanUser = {
      plan: "ADMIN",
      trialEndsAt: past(),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    };
    expect(evaluateDriveWatchPlan(admin)).toEqual({ allowed: true, plan: "ADMIN" });
  });

  it("allows a MAX owner on an ACTIVE trial (trial counts while live)", () => {
    // Registration shape: plan=MAX, future trial, no sub, no decision → MAX.
    const activeTrial: EffectivePlanUser = {
      plan: "MAX",
      trialEndsAt: future(),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    };
    expect(evaluateDriveWatchPlan(activeTrial)).toEqual({
      allowed: true,
      plan: "MAX",
    });
  });
});

describe("evaluateDriveWatchPlan — fail-closed (plan lapsed)", () => {
  it("SKIPS the exact bug shape: MAX plan, EXPIRED trial, no sub, no decision → FREE", () => {
    // This is the defect: raw plan stays MAX after a trial lapses, but the
    // effective plan is FREE — the poller must stop importing.
    const lapsed: EffectivePlanUser = {
      plan: "MAX",
      trialEndsAt: past(),
      scheduledPosts: SPENT,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    };
    expect(evaluateDriveWatchPlan(lapsed)).toEqual({
      allowed: false,
      reason: "plan-lapsed",
      plan: "FREE",
    });
  });

  it("SKIPS a bare FREE owner (lapsed and reconciled to FREE)", () => {
    const free: EffectivePlanUser = {
      plan: "FREE",
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: true,
    };
    expect(evaluateDriveWatchPlan(free)).toEqual({
      allowed: false,
      reason: "plan-lapsed",
      plan: "FREE",
    });
  });

  it("SKIPS a PRO plan whose expired trial + no sub forces the decision (→ FREE)", () => {
    // Even a stored PRO plan lapses to FREE when the trial expired undecided
    // and there is no real subscription — must fail closed.
    const proLapsed: EffectivePlanUser = {
      plan: "PRO",
      trialEndsAt: past(),
      scheduledPosts: SPENT,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    };
    expect(evaluateDriveWatchPlan(proLapsed)).toEqual({
      allowed: false,
      reason: "plan-lapsed",
      plan: "FREE",
    });
  });
});

describe("evaluateDriveWatchPlan — fail-closed (owner unresolvable)", () => {
  it("SKIPS when the owner is null (deleted/missing)", () => {
    expect(evaluateDriveWatchPlan(null)).toEqual({
      allowed: false,
      reason: "owner-missing",
      plan: null,
    });
  });

  it("SKIPS when the owner is undefined (relation absent)", () => {
    expect(evaluateDriveWatchPlan(undefined)).toEqual({
      allowed: false,
      reason: "owner-missing",
      plan: null,
    });
  });
});

describe("driveWatchPlanSkipMessage — structured, greppable skip log", () => {
  const folder = {
    id: "wf_123",
    userId: "user_abc",
    folderName: "Client A – Reels",
    folderId: "drivefolder_xyz",
  };

  it("names the folder, owner, effective plan and reason for a lapse", () => {
    const msg = driveWatchPlanSkipMessage(folder, {
      allowed: false,
      reason: "plan-lapsed",
      plan: "FREE",
    });
    expect(msg).toContain('drive-watch folder "Client A – Reels"');
    expect(msg).toContain("row wf_123");
    expect(msg).toContain("user user_abc");
    expect(msg).toContain("effective plan FREE");
    expect(msg).toContain("[reason: plan-lapsed]");
    expect(msg).toContain("Watch left intact");
  });

  it("reports 'unknown' plan and the owner-missing cause when owner unresolvable", () => {
    const msg = driveWatchPlanSkipMessage(folder, {
      allowed: false,
      reason: "owner-missing",
      plan: null,
    });
    expect(msg).toContain("owner could not be resolved");
    expect(msg).toContain("[reason: owner-missing]");
    expect(msg).not.toContain("effective plan");
  });

  it("falls back to the folderId label when folderName is blank", () => {
    const msg = driveWatchPlanSkipMessage(
      { ...folder, folderName: "" },
      { allowed: false, reason: "plan-lapsed", plan: "FREE" },
    );
    expect(msg).toContain('drive-watch folder "drivefolder_xyz"');
  });
});
