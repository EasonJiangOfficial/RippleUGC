import { describe, it, expect } from "vitest";
import { PLAN_LIMITS } from "@/lib/plan-features";
import {
  computePersonalizedEarnings,
  formatHoursPerDay,
  QUESTIONNAIRE_DEFAULTS,
  type QuestionnaireAnswers,
} from "@/lib/pricing-personalized";

const ANSWERS: QuestionnaireAnswers = {
  videosPerDay: 2,
  lowestBasePay: 100,
  minutesIdeating: 5,
  minutesFilming: 10,
  minutesEditing: 15,
  minutesWarmupPosting: 10,
};

describe("computePersonalizedEarnings", () => {
  it("returns zeroes for an empty questionnaire (no NaN on screen)", () => {
    const r = computePersonalizedEarnings("pro", {
      videosPerDay: 0,
      lowestBasePay: 0,
      minutesIdeating: 0,
      minutesFilming: 0,
      minutesEditing: 0,
      minutesWarmupPosting: 0,
    });
    expect(r.reclaimedMinutesPerDay).toBe(0);
    expect(r.extraVideosPerDay).toBe(0);
    expect(r.extraVideosPerMonth).toBe(0);
    expect(r.monthlyEarnings).toBe(0);
    expect(r.cappedByPlan).toBe(false);
  });

  it("does the normal case: only ideating + editing + warmup are reclaimed", () => {
    const r = computePersonalizedEarnings("pro", ANSWERS);
    // 2 videos x (5 + 15 + 10) = 60 min/day reclaimed. Filming is NOT reclaimed.
    expect(r.reclaimedMinutesPerDay).toBe(60);
    expect(r.reclaimedHoursPerDay).toBe(1);
    // 60 min / 10 min of filming = 6 extra videos/day; pro headroom is 10-2=8.
    expect(r.extraVideosPerDay).toBe(6);
    expect(r.cappedByPlan).toBe(false);
    expect(r.extraVideosPerMonth).toBe(180);
    expect(r.monthlyEarnings).toBe(6 * 100 * 30);
    expect(r.hoursSavedPerMonth).toBe(30);
  });

  it("caps extra videos at the plan's remaining postsPerDay headroom", () => {
    const r = computePersonalizedEarnings("free", ANSWERS);
    // free = 3 posts/day, they already shoot 2 -> only 1 slot left.
    expect(PLAN_LIMITS.free.postsPerDay).toBe(3);
    expect(r.uncappedExtraVideosPerDay).toBe(6);
    expect(r.extraVideosPerDay).toBe(1);
    expect(r.cappedByPlan).toBe(true);
    expect(r.monthlyEarnings).toBe(1 * 100 * 30);
  });

  it("never returns Infinity when filming time is zero", () => {
    const r = computePersonalizedEarnings("max", {
      ...ANSWERS,
      minutesFilming: 0,
    });
    expect(Number.isFinite(r.extraVideosPerDay)).toBe(true);
    expect(r.extraVideosPerDay).toBe(PLAN_LIMITS.max.postsPerDay - 2);
  });

  it("clamps negative input instead of producing negative revenue", () => {
    const r = computePersonalizedEarnings("pro", {
      ...ANSWERS,
      lowestBasePay: -50,
      minutesEditing: -10,
    });
    expect(r.monthlyEarnings).toBe(0);
    expect(r.reclaimedMinutesPerDay).toBe(30); // 2 x (5 + 0 + 10)
  });

  it("ships defaults that match the owner brief (5/10/15/10)", () => {
    expect(QUESTIONNAIRE_DEFAULTS.minutesIdeating).toBe(5);
    expect(QUESTIONNAIRE_DEFAULTS.minutesFilming).toBe(10);
    expect(QUESTIONNAIRE_DEFAULTS.minutesEditing).toBe(15);
    expect(QUESTIONNAIRE_DEFAULTS.minutesWarmupPosting).toBe(10);
  });
});

describe("formatHoursPerDay", () => {
  it("shows minutes under an hour and hours above it", () => {
    expect(formatHoursPerDay(0)).toBe("0 min/day");
    expect(formatHoursPerDay(45)).toBe("45 min/day");
    expect(formatHoursPerDay(90)).toBe("1.5 h/day");
  });
});
