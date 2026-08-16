/**
 * ═══ THE V1 → V2 MIGRATION NOTICE: ONE COHORT, ONE COPY DECK ═══════════════
 *
 * The V2 change shipped uncommunicated. Legacy users lost editing UI, refreshes
 * and credit access with no banner, no email and no announcement, and there was
 * no cohort marker to target one with. This module is the whole answer: the
 * PREDICATE that names the cohort, and the COPY that is shown to it.
 *
 * ⚠️ THE COPY LIVES HERE, ONCE, ON PURPOSE. The in-app notice
 * (components/plan/V1MigrationNotice.tsx) and the email (lib/email/v1-migration.ts)
 * both render FROM THIS DECK. Two hand-maintained copies of an apology drift,
 * and they drift in one direction: the gentler surface gets softened first and
 * nobody notices the two no longer say the same thing.
 * `__tests__/v1-migration-comms.test.ts` asserts the LOSSES appear in the
 * rendered output of both, so sanding this into a cheerful announcement fails
 * the suite rather than shipping.
 *
 * Copy rule (owner mandate, repo-wide): NO em dashes or en dashes anywhere in
 * user-visible strings. Use a period, a comma, or a colon.
 */

/**
 * The minimal User shape the cohort predicate needs. Accepts `string` as well as
 * `Date` so the SAME function serves the server (Prisma `Date`) and the client
 * (ISO strings off `GET /api/user/profile`) without a second implementation
 * that could disagree with this one. Only nullness is ever inspected.
 */
export interface V1MigrationNoticeUser {
  /** WHEN this account was moved from pre-V2 Ripple. Null = never migrated. */
  migratedFromV1At: Date | string | null;
  /** WHEN the user dismissed this notice. Null = still owed it. */
  v1NoticeDismissedAt: Date | string | null;
}

/** Prisma `select` for the two marker columns. Reused by every reader. */
export const V1_MIGRATION_NOTICE_SELECT = {
  migratedFromV1At: true,
  v1NoticeDismissedAt: true,
} as const;

/**
 * IS THIS A MIGRATED LEGACY USER? The entire cohort definition, and the only
 * one: `migratedFromV1At IS NOT NULL`.
 *
 * Deliberately NOT a `createdAt` cutoff. A cutoff is a guess that cannot tell a
 * native V2 signup made on cutover day from a legacy row, and it silently
 * reclassifies every account the moment anyone edits the date. The marker is
 * written by the migration itself, so it states a fact instead of inferring one.
 */
export function isMigratedFromV1(user: V1MigrationNoticeUser): boolean {
  return user.migratedFromV1At != null;
}

/**
 * SHOULD THIS USER SEE THE NOTICE? Migrated AND not yet dismissed.
 *
 * The dismissal half is a SERVER column rather than localStorage precisely so
 * this answer survives a new device, a new browser and a new session. A user who
 * has read the notice once must never be shown it again.
 */
export function shouldShowV1MigrationNotice(
  user: V1MigrationNoticeUser,
): boolean {
  return isMigratedFromV1(user) && user.v1NoticeDismissedAt == null;
}

/** Where "See plans" goes. `app/pricing/page.tsx` — a real route, not a guess. */
export const V1_MIGRATION_PLANS_HREF = "/pricing";

/** A named plan row, so the notice and the email cannot quote different prices. */
export interface V1MigrationPlanPrice {
  readonly name: string;
  readonly monthly: string;
  readonly yearly: string;
}

/**
 * ═══ THE COPY DECK ═════════════════════════════════════════════════════════
 * Honest by construction: the losses are a required, ordered section, not a
 * footnote under the gains. Read the section order once and the intent is
 * obvious. What you lost, then what you keep, then what you have now, then what
 * it costs. Never the reverse.
 */
export const V1_MIGRATION_COPY = {
  subject: "Your Ripple account moved to V2, and some things are gone",

  heading: "Your account moved to Ripple V2",

  intro:
    "We rebuilt Ripple. Your account moved automatically. Some things you had before are gone, and we would rather tell you plainly than let you find out.",

  /**
   * ⚠️ THE LOSSES. Verified against this branch, not assumed:
   *   · EDITING — `lib/editor/trial-subsidy.ts` caps a trial-funded account at
   *     `TRIAL_FREE_EDITS` (5) editor jobs, and the credit-funded editing path
   *     is Pro/Max only. The self-serve editing UI a legacy Pro/Max account had
   *     is not part of the plan they land on.
   *   · REFRESHES — a real, marketed product noun on this branch:
   *     `PLAN_LIMITS.*.refreshesPerDay` (lib/plan-features.ts), marketed as
   *     "view refreshes per day" (lib/pricing-display.ts). LITE is 0, Pro 3,
   *     Max 5. On Lite features they are genuinely gone.
   *   · CREDITS — `isCreditMeteredUser` (lib/credits/plans.ts) returns FALSE for
   *     a trial-funded account, and `CREDIT_METERED_PLANS` is Pro and Max only.
   *     A LITE-or-below account must never hold a `CreditAccount` "under any
   *     circumstance". So this line is exactly true, in both states.
   */
  lossesHeading: "What you lost",
  losses: [
    "The editing tools you had are no longer part of your plan.",
    "Refreshes are gone.",
    "Credits are now Pro and Max only. On your current plan you cannot hold or spend credits.",
  ],

  keepsHeading: "What you keep",
  keeps: ["Every Lite feature, at no extra charge for now."],

  /**
   * ═══ RESOLVED 2026-08-15 — OPTION (a). THE COPY BELOW IS UNCHANGED. ════════
   *
   * This block used to carry a ⚠️⚠️ FLAG FOR THE OWNER: the second sentence
   * ("no clock runs out on you") contradicted the branch, because
   * `needsTrialDecision` then fired on EITHER budget, whichever ran out first:
   *   · USAGE: `trialPostsPublished >= TRIAL_FREE_POSTS` (5 videos), OR
   *   · TIME:  `trialEndsAt` in the past (the 7-day window the migration script
   *            stamps as `now + TRIAL_DURATION_MS`).
   * Two resolutions were offered. The owner took the first, verbatim: *"for
   * trial contradctions fix them it should be 5 free psots"*.
   *
   *   (a) COPY IS RIGHT, CODE MUST CHANGE.  ← CHOSEN, and done. The TIME
   *       trigger is gone from `needsTrialDecision` AND from `isTrialFunded`
   *       (lib/trial-gate.ts), for every user rather than only migrated ones,
   *       so this sentence is now simply true.
   *   (b) CODE IS RIGHT, COPY MUST CHANGE.  ← rejected.
   *
   * The copy is therefore left VERBATIM as briefed — nothing was softened to
   * make it fit. The migration script may go on stamping `trialEndsAt`: it is
   * the marker that the account HAS a trial, never an expiry, and nothing
   * compares it to `now`. See `__tests__/v1-migration-comms.test.ts`.
   */
  trialHeading: "What you have now",
  trial: [
    "A trial of 5 videos. It is counted in videos, not days, so no clock runs out on you. When the 5 are used, choose a plan to keep going.",
  ],

  plansHeading: "Plans",
  plans: [
    { name: "Lite", monthly: "$49 per month", yearly: "$528 per year" },
    { name: "Pro", monthly: "$149 per month", yearly: "$1,428 per year" },
    { name: "Max", monthly: "$349 per month", yearly: "$3,108 per year" },
  ] as readonly V1MigrationPlanPrice[],
  plansFootnote: "Credits come with Pro and Max only.",

  seePlansLabel: "See plans",
  dismissLabel: "Dismiss",
} as const;

/** "Lite: $49 per month, or $528 per year." One renderer, both surfaces. */
export function formatV1MigrationPlanLine(plan: V1MigrationPlanPrice): string {
  return `${plan.name}: ${plan.monthly}, or ${plan.yearly}.`;
}
