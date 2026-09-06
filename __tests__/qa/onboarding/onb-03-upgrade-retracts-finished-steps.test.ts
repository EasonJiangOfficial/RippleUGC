/**
 * onboarding-03 — UPGRADING FROM LITE RETRACTS FINISHED STEPS, DRIVES THE
 * PERCENTAGE BACKWARDS, AND RE-ARMS THE ONBOARDING BOUNCE ON A PAYING CREATOR.
 *
 * Two steps are plan-keyed and sit in the MIDDLE of the sequence:
 *   editing  — `skipped: isLiteEditingLocked(plan) || editingAutoEnabled === false`
 *   credits  — `skipped: !isCreditMeteredPlan(plan)`
 * On LITE both are `skipped`, so the walk goes
 * discord → campaign → accounts → inspiration → finances → publish and a LITE
 * creator who has done all of it reaches `pct: 100`, `nextStep: null`.
 *
 * The instant they upgrade to PRO the two steps APPEAR — above `finances`. The
 * walk's `blocked` latch outranks `finished`, so `finances`, a step this
 * creator genuinely completed (`financesVisited: true`, `completed: true`),
 * reports `state: "locked"` and renders with a padlock and "Finish the steps
 * above first". Measured on the same signals, only the plan changed:
 *
 *   LITE  pct=100  5/5  next=null    finances=done
 *   PRO   pct=57   4/7  next=editing finances=LOCKED
 *
 * Because `nextStep` goes from null back to a step, `creatorOnboardingUnfinished`
 * flips back to true and `creatorOnboardingBounce` throws the creator back to
 * /roadmap from /dashboard, /finances, /inspiration, /editing, /credits, /tools,
 * /dashboard/portfolio and /referrals on EVERY navigation — immediately after a
 * paid upgrade. That is the same shape as the 2026-08-31 report the
 * `isUgcDealDetailPathname` exemption was written for ("a FULLY ONBOARDED
 * creator pressed Boost and was thrown out of the deal they had just paid for,
 * back into onboarding"), arriving through the plan change instead.
 *
 * Two separate claims, so a fix can satisfy them separately:
 *   1. a step the creator has genuinely FINISHED must not be re-locked;
 *   2. `done`/`pct` must not go backwards when the creator gains a feature.
 *
 * Videos are deliberately absent here so the effect is the plan alone.
 */
import { describe, expect, it } from "vitest";
import {
  buildCreatorOnboardingRoadmap,
  creatorOnboardingBounce,
  type CreatorOnboardingSignals,
} from "@/lib/creator/onboarding-roadmap-shared";

const DONE_EVERYTHING = {
  roadmapMode: "SYSTEM",
  campaignCount: 1,
  accountCount: 1,
  plannedPostCount: 0,
  publishedPostCount: 0,
  inspirationVisited: true,
  editingVisited: false,
  creditsVisited: false,
  financesVisited: true,
  discordJoinConfigured: true,
  discordJoined: true,
  editingAutoEnabled: true,
  stepProgress: {},
} as unknown as CreatorOnboardingSignals;

describe("onboarding-03: a LITE -> PRO upgrade mid-roadmap", () => {
  const lite = buildCreatorOnboardingRoadmap(DONE_EVERYTHING, "LITE");
  const pro = buildCreatorOnboardingRoadmap(DONE_EVERYTHING, "PRO");

  it("is the control: LITE has finished", () => {
    expect(lite.pct).toBe(100);
    expect(lite.nextStep).toBeNull();
    expect(lite.steps.find((s) => s.id === "finances")!.state).toBe("done");
  });

  it("does not re-lock a step the creator already finished", () => {
    const finances = pro.steps.find((s) => s.id === "finances")!;
    expect(finances.completed).toBe(true);
    // Today: "locked", rendered with a padlock and "Finish the steps above first".
    expect(finances.state).not.toBe("locked");
  });

  it("does not move the percentage backwards when a creator gains a feature", () => {
    expect(pro.done).toBeGreaterThanOrEqual(lite.done);
  });

  it("does not throw the freshly-upgraded creator back into onboarding", () => {
    for (const pathname of ["/dashboard", "/finances", "/inspiration", "/tools"]) {
      expect(creatorOnboardingBounce(pathname, pro), pathname).toBeNull();
    }
  });
});
