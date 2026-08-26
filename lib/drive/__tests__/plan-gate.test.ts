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

describe("evaluateDriveWatchPlan — allowed tiers (every SOLD tier)", () => {
  it("⛳ ALLOWS a paid LITE owner (was SKIPPED until 2026-08-15)", () => {
    // Drive batch import became a LITE feature — owner: "give LITE everything
    // except boosted". The CREATION route (`requireSoftwareFeatureUser`) and
    // THIS per-tick poller re-check had to move together: if only the route had
    // widened, a LITE creator would connect a folder successfully and then the
    // very next poll would pause it as `plan-lapsed`. Auto-import that silently
    // never runs, with nothing but a log line to show for it — which is exactly
    // the class of half-migration this suite exists to catch.
    expect(evaluateDriveWatchPlan(paid("LITE"))).toEqual({
      allowed: true,
      plan: "LITE",
    });
  });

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
});

describe("evaluateDriveWatchPlan — trial-funded (not entitled to the PRO/MAX feature set)", () => {
  // ── INVERTED 2026-08-14 ──────────────────────────────────────────────────
  // This case used to be "allows a MAX owner on an ACTIVE trial (trial counts
  // while live)" and asserted the OLD contract: an active trial's effective
  // MAX admitted every PRO-tier feature. Owner ruling: the trial is "5 videos
  // with auto-posting, auto-warmup and auto-editing" — Drive batch import is
  // none of those, so it must be refused during an active trial even though
  // `effectivePlan` still resolves MAX (see lib/plan-entitlement.ts's
  // isProTierFeatureEligible). The assertion is inverted, not deleted.
  it("SKIPS a MAX owner on an ACTIVE trial as trial-not-entitled (was: allowed)", () => {
    // Registration shape: plan=MAX, future trial, no sub, no decision → MAX.
    const activeTrial: EffectivePlanUser = {
      plan: "MAX",
      trialEndsAt: future(),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    };
    expect(evaluateDriveWatchPlan(activeTrial)).toEqual({
      allowed: false,
      reason: "trial-not-entitled",
      plan: "MAX",
    });
  });

  it("still allows a paid MAX owner even if a stale trialEndsAt is in the future", () => {
    // A real subscription always wins — isTrialFunded is false the moment
    // stripeSubscriptionId is truthy, regardless of trialEndsAt.
    const paidWithStaleTrialDate: EffectivePlanUser = {
      plan: "MAX",
      trialEndsAt: future(),
      stripeSubscriptionId: "sub_live123",
      trialDecisionMade: true,
    };
    expect(evaluateDriveWatchPlan(paidWithStaleTrialDate)).toEqual({
      allowed: true,
      plan: "MAX",
    });
  });
});

describe("evaluateDriveWatchPlan — fail-closed (plan lapsed)", () => {
  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "SKIPS the exact bug shape: MAX
  // plan, EXPIRED trial, no sub, no decision → FREE", which asserted that a
  // past `trialEndsAt` alone demotes the effective plan to FREE. Owner ruling:
  // the trial ends on 5 posted videos, not a date. `EffectivePlanUser` (and
  // the `DriveWatchPlanOwner` shape cast to it) carries no post count, so
  // `effectivePlan` never sees the trial as spent and the row stays MAX — it
  // is still paused, but as "trial-not-entitled" (Drive import was never one
  // of the trial's three capabilities), not "plan-lapsed".
  it("SKIPS a MAX owner with an EXPIRED trial as trial-not-entitled — no post count means the plan stays MAX, not FREE", () => {
    const lapsed: EffectivePlanUser = {
      plan: "MAX",
      trialEndsAt: past(),
      scheduledPosts: SPENT,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    };
    expect(evaluateDriveWatchPlan(lapsed)).toEqual({
      allowed: false,
      reason: "trial-not-entitled",
      plan: "MAX",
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

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "SKIPS a PRO plan whose expired
  // trial + no sub forces the decision (→ FREE)", which asserted a past
  // `trialEndsAt` demotes a stored PRO row to FREE. Owner ruling: the trial
  // ends on 5 posted videos, not a date — with no post count on this shape the
  // plan stays PRO, and the poller still pauses it, but for the trial-funded
  // reason rather than a lapsed plan.
  it("SKIPS a PRO plan whose PAST trial date is still a trial — MAX, not FREE", () => {
    const proLapsed: EffectivePlanUser = {
      plan: "PRO",
      trialEndsAt: past(),
      scheduledPosts: SPENT,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    };
    expect(evaluateDriveWatchPlan(proLapsed)).toEqual({
      allowed: false,
      reason: "trial-not-entitled",
      plan: "MAX",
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
