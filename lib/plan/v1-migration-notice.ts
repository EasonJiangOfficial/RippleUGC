/**
 * ═══ THE V1 → V2 MIGRATION NOTICE: TWO COHORTS, TWO COPY DECKS ═════════════
 *
 * The V2 change shipped uncommunicated. `migratedFromV1At != null` now names
 * TWO groups, because the cohort marker was decoupled from the trial grant:
 *
 *   · PAYER  — migrated AND a live `stripeSubscriptionId` (or the client-safe
 *     `hasPaidSubscription` stand-in). They are paying NOW. A grant stamp from
 *     an earlier trial does not change that. A loss-and-trial deck is a lie.
 *   · TRIAL  — migrated, not paying, AND `creatorTrialGrantedAt != null`.
 *     They received the 5-video trial. The loss-and-trial deck is for them.
 *   · Also PAYER  — migrated, not paying, AND never granted. ~60 paying legacy
 *     PRO/MAX subscribers who were marked but never granted a trial. Same
 *     reassurance deck.
 *
 * ⛔ Do NOT use `plan` as the discriminator. A granted row is also `plan='MAX'`.
 * A live subscription beats a leftover grant stamp. Only then does the grant
 * timestamp tell a non-paying trial row from a never-granted payer.
 *
 * ⚠️ THE COPY LIVES HERE, ONCE, ON PURPOSE. The in-app notice
 * (components/plan/V1MigrationNotice.tsx) and the email (lib/email/v1-migration.ts)
 * both render FROM THE DECK `v1MigrationCopyFor(user)` returns. Two
 * hand-maintained copies of an apology drift.
 * `__tests__/v1-migration-comms.test.ts` asserts each deck on RENDERED output
 * of both surfaces, so sanding a trial apology onto a payer (or the reverse)
 * fails the suite rather than shipping.
 *
 * Copy rule (owner mandate, repo-wide): NO em dashes or en dashes anywhere in
 * user-visible strings. Use a period, a comma, or a colon.
 */
import { PRICING, SOLD_TIERS, TIER_SHORT_NAME } from "@/lib/pricing-display";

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
  /**
   * WHEN this account was granted the creator trial. Null = never granted.
   * Used only after a live subscription has been ruled out: migrated + granted
   * + not paying = trial cohort; migrated + not granted = payer cohort.
   */
  creatorTrialGrantedAt: Date | string | null;
  /**
   * Live Stripe (or sentinel) subscription id. Server/email only — the profile
   * route never puts the raw id on the wire. Any truthy value = payer.
   */
  stripeSubscriptionId?: string | null;
  /**
   * Client-safe stand-in for a live subscription. Profile ships this BOOLEAN
   * instead of the id. `true` = payer, same as a truthy `stripeSubscriptionId`.
   */
  hasPaidSubscription?: boolean;
}

/** Prisma `select` for the three marker columns. Reused by every reader. */
export const V1_MIGRATION_NOTICE_SELECT = {
  migratedFromV1At: true,
  v1NoticeDismissedAt: true,
  creatorTrialGrantedAt: true,
} as const;

/**
 * IS THIS A MIGRATED LEGACY USER? The entire migrated-set definition, and the
 * only one: `migratedFromV1At IS NOT NULL`.
 *
 * This is NOT the copy-deck discriminator. Both cohorts are migrated. Use
 * `v1MigrationCohort` to pick a deck.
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
 * The email sweep WHERE. Migrated set only. `creatorTrialGrantedAt` is a
 * copy-deck input, never a filter. Re-adding a grant clause would drop the
 * payer cohort this module exists to tell.
 */
export const V1_MIGRATION_EMAIL_SWEEP_WHERE = {
  migratedFromV1At: { not: null },
} as const;

/** Which copy deck a migrated user is owed. Null if they were never migrated. */
export type V1MigrationCohort = "trial" | "payer";

/**
 * A live subscription (or the client-safe boolean) means they are paying NOW.
 * Same truthiness test `isLegacyPayer` / `needsTrialDecision` use.
 */
export function isV1MigrationPayer(
  user: Pick<V1MigrationNoticeUser, "stripeSubscriptionId" | "hasPaidSubscription">,
): boolean {
  return Boolean(user.stripeSubscriptionId) || user.hasPaidSubscription === true;
}

/**
 * Live subscription = payer, even if a leftover grant stamp exists.
 * Else migrated + granted = trial. Migrated + not granted = payer.
 * Never inspects `plan`.
 */
export function v1MigrationCohort(
  user: V1MigrationNoticeUser,
): V1MigrationCohort | null {
  if (!isMigratedFromV1(user)) return null;
  if (isV1MigrationPayer(user)) return "payer";
  return user.creatorTrialGrantedAt != null ? "trial" : "payer";
}

/**
 * SHOULD THIS USER SEE THE NOTICE? Migrated AND not yet dismissed.
 *
 * The dismissal half is a SERVER column rather than localStorage precisely so
 * this answer survives a new device, a new browser and a new session. A user who
 * has read the notice once must never be shown it again.
 *
 * Both cohorts see a notice. The DECK is what changes, not the gate.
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

const usd = (amount: number) => `$${amount.toLocaleString("en-US")}`;

/**
 * Shared lineup. Both decks quote these exact strings. Derived from the ONE
 * display price source (lib/pricing-display.ts), so the notice can never quote
 * a price /pricing does not show: the tiers on sale (Pro and Max since owner
 * 2026-10-21, "Old plans exactly"; Lite is off sale) at their restored prices.
 */
export const V1_MIGRATION_PLANS: readonly V1MigrationPlanPrice[] = SOLD_TIERS.map((tier) => ({
  name: TIER_SHORT_NAME[tier],
  monthly: `${usd(PRICING[tier].monthly)} per month`,
  yearly: `${usd(PRICING[tier].yearlyTotal)} per year`,
}));

/**
 * One deck shape, two fillings. Optional sections are omitted (not emptied) so
 * a renderer that skips missing headings cannot accidentally print a blank
 * "What you lost" over a payer.
 */
export interface V1MigrationCopyDeck {
  readonly subject: string;
  readonly heading: string;
  readonly intro: string;
  readonly lossesHeading?: string;
  readonly losses?: readonly string[];
  readonly changedHeading?: string;
  readonly changed?: readonly string[];
  readonly keepsHeading: string;
  readonly keeps: readonly string[];
  readonly trialHeading?: string;
  readonly trial?: readonly string[];
  readonly plansHeading: string;
  readonly plans: readonly V1MigrationPlanPrice[];
  readonly plansFootnote: string;
  readonly seePlansLabel: string;
  readonly dismissLabel: string;
}

/**
 * ═══ THE TRIAL-COHORT COPY DECK ════════════════════════════════════════════
 * Honest by construction: the losses are a required, ordered section, not a
 * footnote under the gains. Read the section order once and the intent is
 * obvious. What you lost, then what you keep, then what you have now, then what
 * it costs. Never the reverse.
 *
 * This deck is ONLY true for the trial cohort. A payer must never see it.
 */
export const V1_MIGRATION_COPY: V1MigrationCopyDeck = {
  subject: "Your Ripple account moved to V2, and some things are gone",

  heading: "Your account moved to Ripple V2",

  intro:
    "We rebuilt Ripple. Your account moved automatically. Some things you had before are gone, and we would rather tell you plainly than let you find out.",

  /**
   * ⚠️ THE LOSSES. Verified against this branch, not assumed:
   *   · CREDITS — `isCreditMeteredUser` (lib/credits/plans.ts) returns FALSE for
   *     a trial-funded account, and `CREDIT_METERED_PLANS` is Pro and Max only.
   *     A LITE-or-below account must never hold a `CreditAccount` "under any
   *     circumstance". So this line is exactly true, in both states.
   *
   *   Editing and refreshes are deliberately NOT in this list. They used to be,
   *   and both lines became false:
   *   · EDITING — `EDITING_SURFACE_HIDDEN_PLANS` is now `[]`
   *     (lib/editor/editing-surface.ts). The self-serve editing UI is on the
   *     plan they land on.
   *   · REFRESHES — `PLAN_LIMITS.lite.refreshesPerDay` is 1, not 0
   *     (lib/plan-features.ts, raised 2026-08-15). "Refreshes are gone" is a lie.
   */
  lossesHeading: "What you lost",
  losses: [
    "Credits are now Pro and Max only. On your current plan you cannot hold or spend credits.",
  ],

  keepsHeading: "What you keep",
  keeps: ["Your account, your UGC deals and your posts."],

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
  // ⚠️ SUPERSEDED 2026-10-21: the trial is 7 days again (owner: "Trial: 7
  // days, unchanged"), so the old "counted in videos, not days" line was false.
  trial: [
    "A 7 day trial. When it ends, choose Pro or Max to keep going.",
  ],

  plansHeading: "Plans",
  plans: V1_MIGRATION_PLANS,
  plansFootnote: "Credits come with Pro and Max only.",

  seePlansLabel: "See plans",
  dismissLabel: "Dismiss",
};

/**
 * ═══ THE PAYER-COHORT COPY DECK ════════════════════════════════════════════
 * A reassurance, not a loss notice. These people are still paying. Their
 * subscription, price, editing, refreshes and credits did not move.
 *
 * `trialHeading` / `trial` are absent: they received no trial.
 * `lossesHeading` / `losses` are absent: they lost nothing.
 * `keeps` names the paid plan they already have, never Lite.
 * `plans` stays: the new lineup, if they ever want to move.
 */
export const V1_MIGRATION_PAYER_COPY: V1MigrationCopyDeck = {
  subject: "Your Ripple account moved to V2. Your plan did not.",

  heading: "Your account moved to Ripple V2",

  intro:
    "We rebuilt Ripple. Your account moved automatically. Your subscription and your price are unchanged. Nothing about your plan moved.",

  changedHeading: "What changed around you",
  changed: [
    "The product around you is now V2. New tools, and credits for Ripple editors for people who want them.",
  ],

  keepsHeading: "What you keep",
  keeps: ["Your paid subscription, at the price you already pay."],

  plansHeading: "Plans",
  plans: V1_MIGRATION_PLANS,
  plansFootnote:
    "These are the plans if you ever want to move. Your current plan and price stay as they are.",

  seePlansLabel: "See plans",
  dismissLabel: "Dismiss",
};

/** The deck this user is owed, or null if they were never migrated. */
export function v1MigrationCopyFor(
  user: V1MigrationNoticeUser,
): V1MigrationCopyDeck | null {
  const cohort = v1MigrationCohort(user);
  if (cohort === "trial") return V1_MIGRATION_COPY;
  if (cohort === "payer") return V1_MIGRATION_PAYER_COPY;
  return null;
}

/** Every user-visible string in a deck, for the no-dash guard. */
export function v1MigrationCopyStrings(copy: V1MigrationCopyDeck): string[] {
  return [
    copy.subject,
    copy.heading,
    copy.intro,
    copy.lossesHeading,
    ...(copy.losses ?? []),
    copy.changedHeading,
    ...(copy.changed ?? []),
    copy.keepsHeading,
    ...copy.keeps,
    copy.trialHeading,
    ...(copy.trial ?? []),
    copy.plansHeading,
    copy.plansFootnote,
    copy.seePlansLabel,
    copy.dismissLabel,
    ...copy.plans.flatMap((plan) => [plan.name, plan.monthly, plan.yearly]),
  ].filter((value): value is string => value != null);
}

/** "Lite: $49 per month, or $528 per year." One renderer, both surfaces. */
export function formatV1MigrationPlanLine(plan: V1MigrationPlanPrice): string {
  return `${plan.name}: ${plan.monthly}, or ${plan.yearly}.`;
}
