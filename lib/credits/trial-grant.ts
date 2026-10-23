/**
 * ═══ WHAT THE 7-DAY MAX TRIAL IS WORTH, IN CREDITS ═════════════════════════
 *
 * Owner, 2026-10-21, verbatim: *"disable the credits system except for
 * editing"*; credit amounts *"Pro 56 / Max 80 / trial 20"*.
 *
 * Credits now pay for editing only, so the trial is funded for FIVE EDITS and
 * nothing else:
 *
 *     5 edits   5 x EDIT(4)   = 20   = TRIAL_CREDIT_GRANT
 *
 * The 2026-08-31 / 2026-09-06 rulings priced the trial as five edits PLUS five
 * boosted posts across four platforms (30 credits). Boosted posting ended on
 * 2026-10-21, so that half is gone, and so is the trial's included boosted
 * campaign. The constants that described it are kept at 0 so their importers
 * (scripts, tests) keep compiling; nothing adds them to the grant.
 *
 * ═══ ⛔ DERIVED FROM THE RATE TABLE. NEVER A LITERAL. ══════════════════════
 * `lib/credits/rates.ts` is VERSIONED. The figure is computed by
 * `priceCredits` at module load, from {@link CREDIT_RATE_VERSION}, so it moves
 * with the table by construction.
 *
 * PURE: no Prisma, no next/*, so the Railway worker can import it.
 */
import { CREDIT_RATE_VERSION, priceCredits } from "./rates";

/** Videos the trial pays a human editor for. Owner, 2026-08-31: "5 videos edited". */
export const TRIAL_GRANT_EDITS = 5;

/** Videos the trial was promised. The SAME five as the edits. */
export const TRIAL_GRANT_VIDEOS = 5;

/**
 * Boosted platforms each trial video was funded for. 0 since 2026-10-21:
 * boosted posting has ended and posting costs no credits.
 */
export const TRIAL_GRANT_PLATFORMS_PER_VIDEO = 0;

/** Boosted campaigns the trial includes. 0 since 2026-10-21: boosted deals have ended. */
export const TRIAL_INCLUDED_BOOSTED_CAMPAIGNS = 0;

/** Boosted platform-posts the grant funds. 0 since 2026-10-21. */
export const TRIAL_GRANT_PLATFORM_POSTS =
  TRIAL_GRANT_VIDEOS * TRIAL_GRANT_PLATFORMS_PER_VIDEO;

/**
 * The credits a fresh 7-day MAX trial is funded with: five edits.
 *
 * DERIVED, never written down. At v3 this evaluates to **20**. Priced at the
 * CURRENT rate version: a trial granted today is spent today.
 */
export const TRIAL_CREDIT_GRANT = priceCredits("EDIT", TRIAL_GRANT_EDITS, CREDIT_RATE_VERSION);
