/**
 * PERSONALISED earnings math for the landing v3 conversion section (shots 31–33).
 *
 * `computePlanEarnings` in ./pricing-display answers "what could a plan do for a
 * typical creator" from hardcoded EARNINGS_ASSUMPTIONS. This module answers the
 * same question from the creator's OWN questionnaire answers.
 *
 * The pitch, verbatim from docs/plans/landing-v3-cinematic-brief.md:
 *   Ripple takes ideating, editing, warmup + posting to ZERO minutes.
 *   FILMING STAYS with the creator — they still have to shoot.
 *
 * So:
 *   reclaimed min/day = videosPerDay × (ideating + editing + warmupPosting)
 *   extra videos/day  = reclaimed min/day ÷ minutesFilming   (filming is the
 *                       only remaining per-video cost)
 *   capped so (their videos + extra videos) never exceeds the plan's postsPerDay
 *   extra $/month     = extra videos/day × lowestBasePay × 30
 *
 * CLIENT-SAFE: no ./stripe import (see the bundle-bloat note in
 * ./pricing-display). Pure functions only.
 */
import { PLAN_LIMITS } from "./plan-features";
import type { PlanEarnings } from "./pricing-display";

export const DAYS_PER_MONTH = 30;

/** Defaults shown in the questionnaire; every one is user-editable. */
export const QUESTIONNAIRE_DEFAULTS = {
  videosPerDay: 2,
  lowestBasePay: 100,
  minutesIdeating: 5,
  minutesFilming: 10,
  minutesEditing: 15,
  minutesWarmupPosting: 10,
} as const;

export interface QuestionnaireAnswers {
  /** Videos the creator shoots per day today. */
  videosPerDay: number;
  /** Lowest base pay per video, in whole dollars. */
  lowestBasePay: number;
  /** Per-video minutes — Ripple takes these to 0. */
  minutesIdeating: number;
  /** Per-video minutes — stays with the creator. */
  minutesFilming: number;
  /** Per-video minutes — Ripple takes these to 0. */
  minutesEditing: number;
  /** Per-video minutes — Ripple takes these to 0. */
  minutesWarmupPosting: number;
}

export interface PersonalizedPlanEarnings extends PlanEarnings {
  /** Minutes/day Ripple hands back (ideating + editing + warmup/posting). */
  reclaimedMinutesPerDay: number;
  /** Hours/day, same figure — what the questionnaire shows live. */
  reclaimedHoursPerDay: number;
  /** Extra videos/day the reclaimed time buys, AFTER the plan cap. */
  extraVideosPerDay: number;
  /** Extra videos/day the reclaimed time buys, BEFORE the plan cap. */
  uncappedExtraVideosPerDay: number;
  /** True when the plan's postsPerDay limit is the binding constraint. */
  cappedByPlan: boolean;
}

function n(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Same output shape as `computePlanEarnings`, driven by real answers.
 * All inputs are clamped to >= 0, so a half-filled questionnaire yields zeroes
 * rather than NaN on screen.
 */
export function computePersonalizedEarnings(
  plan: "free" | "pro" | "max",
  answers: QuestionnaireAnswers,
): PersonalizedPlanEarnings {
  const limits = PLAN_LIMITS[plan];
  const videosPerDay = n(answers.videosPerDay);
  const automated =
    n(answers.minutesIdeating) +
    n(answers.minutesEditing) +
    n(answers.minutesWarmupPosting);
  const filming = n(answers.minutesFilming);

  const reclaimedMinutesPerDay = videosPerDay * automated;

  // Filming is the only per-video cost left. With 0 filming minutes the limit
  // is purely the plan cap (dividing by 0 would be Infinity).
  const headroom = Math.max(0, limits.postsPerDay - videosPerDay);
  const uncappedExtraVideosPerDay =
    reclaimedMinutesPerDay <= 0
      ? 0
      : filming > 0
        ? reclaimedMinutesPerDay / filming
        : headroom;
  const extraVideosPerDay = Math.min(uncappedExtraVideosPerDay, headroom);

  const extraVideosPerMonth = Math.round(extraVideosPerDay * DAYS_PER_MONTH);
  const monthlyEarnings = Math.round(
    extraVideosPerDay * n(answers.lowestBasePay) * DAYS_PER_MONTH,
  );

  return {
    brands: limits.campaigns,
    videosPerDay,
    hoursSavedPerMonth: Math.round(
      (reclaimedMinutesPerDay * DAYS_PER_MONTH) / 60,
    ),
    extraVideosPerMonth,
    monthlyEarnings,
    reclaimedMinutesPerDay,
    reclaimedHoursPerDay: reclaimedMinutesPerDay / 60,
    extraVideosPerDay,
    uncappedExtraVideosPerDay,
    cappedByPlan: uncappedExtraVideosPerDay > headroom,
  };
}

/** "1.5 h" / "20 min" — the live per-day readout beside each time input. */
export function formatHoursPerDay(minutesPerDay: number): string {
  if (!Number.isFinite(minutesPerDay) || minutesPerDay <= 0) return "0 min/day";
  if (minutesPerDay < 60) return `${Math.round(minutesPerDay)} min/day`;
  const hours = minutesPerDay / 60;
  return `${hours.toFixed(hours < 10 ? 1 : 0)} h/day`;
}
