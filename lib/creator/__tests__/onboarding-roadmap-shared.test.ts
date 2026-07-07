import { describe, it, expect } from "vitest";
import {
  buildCreatorOnboardingRoadmap,
  isNavUnlocked,
  isStepComplete,
  requiresDriveForPlan,
} from "@/lib/creator/onboarding-roadmap-shared";

const base = {
  campaignCount: 0,
  driveLinked: false,
  accountCount: 0,
  plannedPostCount: 0,
  publishedPostCount: 0,
  requiresDrive: false,
};

describe("requiresDriveForPlan", () => {
  it.each([
    ["FREE", false, false],
    ["FREE", true, true],
    ["PRO", false, true],
    ["MAX", false, true],
    ["ULTRA", false, true],
    ["ADMIN", false, true],
  ] as const)("plan=%s trialing=%s → %s", (plan, trialing, expected) => {
    expect(requiresDriveForPlan(plan, trialing)).toBe(expected);
  });
});

describe("buildCreatorOnboardingRoadmap", () => {
  it("skips drive for free non-trial", () => {
    const r = buildCreatorOnboardingRoadmap({ ...base, campaignCount: 1 });
    expect(r.steps.find((s) => s.id === "drive")?.skipped).toBe(true);
    expect(r.total).toBe(4);
  });

  it("includes drive for PRO users", () => {
    const r = buildCreatorOnboardingRoadmap(
      { ...base, campaignCount: 1, requiresDrive: true },
      "PRO",
    );
    expect(r.steps.find((s) => s.id === "drive")?.skipped).toBe(false);
    expect(r.total).toBe(5);
  });

  it("marks drive complete when linked or not required", () => {
    const r = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      requiresDrive: true,
      driveLinked: true,
    });
    expect(r.steps.find((s) => s.id === "drive")?.completed).toBe(true);
  });

  it("focusMode until publish", () => {
    const r = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 2,
      publishedPostCount: 0,
      requiresDrive: true,
    });
    expect(r.focusMode).toBe(true);
    expect(r.nextStep?.id).toBe("publish");
  });

  it("clears focusMode after publish", () => {
    const r = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 1,
      requiresDrive: true,
    });
    expect(r.focusMode).toBe(false);
    expect(r.nextStep).toBeNull();
    expect(r.pct).toBe(100);
  });

  it("nextStep progresses campaign → accounts for free user", () => {
    const r = buildCreatorOnboardingRoadmap({ ...base, campaignCount: 1 });
    expect(r.nextStep?.id).toBe("accounts");
  });

  it("trail mirrors countable steps", () => {
    const r = buildCreatorOnboardingRoadmap({ ...base, campaignCount: 1 });
    expect(r.trail).toHaveLength(r.total);
  });

  it("pct rounds partial completion", () => {
    const r = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      accountCount: 0,
      plannedPostCount: 0,
      publishedPostCount: 0,
    });
    expect(r.pct).toBe(Math.round((r.done / r.total) * 100));
  });

  it("preserves effectivePlan", () => {
    const r = buildCreatorOnboardingRoadmap(base, "MAX");
    expect(r.effectivePlan).toBe("MAX");
  });
});

describe("isNavUnlocked", () => {
  const early = buildCreatorOnboardingRoadmap(base).steps;
  const late = buildCreatorOnboardingRoadmap({
    ...base,
    campaignCount: 1,
    driveLinked: true,
    accountCount: 1,
    plannedPostCount: 1,
    publishedPostCount: 1,
    requiresDrive: true,
  }).steps;

  it.each(["/accounts"] as const)("locks %s until campaign", (href) => {
    expect(isNavUnlocked(href, early)).toBe(false);
    expect(isNavUnlocked(href, late)).toBe(true);
  });

  it.each(["/finances"] as const)("locks %s until accounts", (href) => {
    const mid = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 0,
      plannedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(isNavUnlocked(href, mid)).toBe(false);
    expect(isNavUnlocked(href, late)).toBe(true);
  });

  it.each(["/inspiration"] as const)("locks %s until plan", (href) => {
    const mid = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(isNavUnlocked(href, mid)).toBe(false);
    expect(isNavUnlocked(href, late)).toBe(true);
  });

  it.each(["/tools", "/video-feedback"] as const)("locks %s until publish", (href) => {
    const mid = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(isNavUnlocked(href, mid)).toBe(false);
    expect(isNavUnlocked(href, late)).toBe(true);
  });

  it.each(["/dashboard/portfolio", "/referrals"] as const)("locks %s until publish", (href) => {
    const mid = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 0,
      requiresDrive: true,
    }).steps;
    expect(isNavUnlocked(href, mid)).toBe(false);
    expect(isNavUnlocked(href, late)).toBe(true);
  });

  it("unlocks unknown paths", () => {
    expect(isNavUnlocked("/dashboard", early)).toBe(true);
  });

  it("fails open when step missing", () => {
    expect(isNavUnlocked("/finances", [])).toBe(true);
  });
});

describe("isStepComplete", () => {
  it("treats skipped drive as complete", () => {
    const steps = buildCreatorOnboardingRoadmap({ ...base, campaignCount: 1 }).steps;
    expect(isStepComplete(steps, "drive")).toBe(true);
  });

  it("false for incomplete campaign", () => {
    const steps = buildCreatorOnboardingRoadmap(base).steps;
    expect(isStepComplete(steps, "campaign")).toBe(false);
  });

  it("true when step completed", () => {
    const steps = buildCreatorOnboardingRoadmap({ ...base, campaignCount: 1 }).steps;
    expect(isStepComplete(steps, "campaign")).toBe(true);
  });

  it("false for missing step id", () => {
    expect(isStepComplete([], "campaign")).toBe(false);
  });
});
