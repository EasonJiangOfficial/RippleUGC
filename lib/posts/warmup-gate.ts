/**
 * Pure warmup-gating helpers — the single source of truth for every warmup
 * decision in the post lifecycle. Extracted so the API route, the publish
 * worker, and the planner JSX all share ONE implementation that can be unit
 * tested directly (rather than each maintaining a private copy of the rule).
 *
 * NOTE (2026-07-12): the automated warmup BOT was removed (owner decision: VAs
 * do warmups, not a bot). The publish worker no longer enqueues warmup sessions
 * at publish time, so `shouldEnqueueWarmupAtPublish` was deleted. The helpers
 * below (`isWarmupEligibleAccount`, `shouldScheduleWarmupAtCreation`) are
 * retained for the creation route, which still reads/writes
 * `ScheduledPost.warmupScheduled`; that column is now inert data pending a
 * schema-drop follow-up. `isBrandSponsoredCampaign` below is unrelated to
 * warmup and stays as a general helper.
 *
 * Tier B cleanup (this commit) removed `showCancelWarmupButton` and the
 * `POST /api/posts/[id]/cancel-warmup` route it gated — the planner's "Cancel
 * warmup" button had already been hidden (its only call site was commented
 * out) with no live path back to either.
 *
 * Historical creation-path flow (still live, now bot-free):
 *   1. Creation route (POST /api/posts) records the per-post decision in
 *      `ScheduledPost.warmupScheduled` — true iff the user left warmup on
 *      (`runWarmup`) AND at least one selected account is warmup-eligible.
 *   2. Turning runWarmup off at creation clears `warmupScheduled`.
 */

import { WARMUP_FEATURE_ENABLED } from "@/lib/feature-flags";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

/**
 * `isBotWarmupAllowed(user)` USED TO LIVE HERE and is deliberately GONE.
 *
 * Its entire body was `effectivePlan(user) !== "ULTRA"` — a RESTRICTION, not a
 * grant: ULTRA creators were warmed by a human VA, so the bot had to stay off
 * for them. Spec Q17 deleted the ULTRA tier, and §1 is explicit about what that
 * means here: "Deleting ULTRA deletes the restriction. PRO/MAX keep the warmup
 * bot. Do NOT 'fold' this — folding it would disable the warmup bot for all 139
 * MAX users. Just remove the ULTRA branch."
 *
 * With the branch gone the predicate was a constant `true`, so it is removed
 * outright rather than left as a plausible-looking gate a future reader would
 * assume still gates something. The REAL entitlement check is unchanged and
 * lives where it always did: `PLAN_LIMITS[plan].warmupsPerDay > 0`, which is 10
 * for PRO and 25 for MAX, and 0 for FREE and LITE.
 *
 * ⚠️ Do NOT reinstate this as a roster-membership check either. It is tempting
 * ("a VA still warms rostered creators by hand"), but that is a different rule
 * than the one Q17 §1 decided, and inventing it here would silently disable the
 * bot for the first creator an operator puts on the roster.
 */

/** The minimal account shape the warmup-eligibility predicate needs. */
export interface WarmupEligibleAccountInput {
  readonly autoWarmup: boolean;
  /** Encrypted browser cookies — null/empty means no bot session is possible. */
  readonly browserCookies: string | null;
  readonly platform: string;
}

/** Platforms that run through the browser-bot warmup flow. YouTube is API-only. */
const WARMUP_PLATFORMS = ["INSTAGRAM", "TIKTOK"] as const;

/**
 * Is this single account eligible for a warmup session?
 * Used identically by the creation route (to set warmupScheduled) and the
 * publish worker (to pick which accounts to enqueue).
 */
export function isWarmupEligibleAccount(
  account: WarmupEligibleAccountInput,
): boolean {
  // Feature shelved: no account is eligible while warmup is disabled. This is
  // the single backend kill-switch — it cascades into
  // shouldScheduleWarmupAtCreation, so the creation route never marks a post
  // warmup-scheduled, regardless of the account's stored autoWarmup flag.
  // NOTE (2026-07-12): the automated warmup bot that consumed these decisions
  // at publish time was removed (owner decision: VAs do warmups). This helper
  // and shouldScheduleWarmupAtCreation are retained but no longer drive any
  // bot; warmupScheduled is now inert data pending a schema follow-up.
  if (!WARMUP_FEATURE_ENABLED) return false;
  return (
    account.autoWarmup &&
    !!account.browserCookies &&
    (WARMUP_PLATFORMS as readonly string[]).includes(account.platform)
  );
}

/**
 * Creation-route gate: should this post be MARKED as warmup-scheduled?
 * True iff the per-post runWarmup override is on AND at least one selected
 * account is eligible. This is the value written to
 * `ScheduledPost.warmupScheduled`.
 */
export function shouldScheduleWarmupAtCreation(
  runWarmup: boolean,
  accounts: readonly WarmupEligibleAccountInput[],
): boolean {
  return runWarmup && accounts.some(isWarmupEligibleAccount);
}

/**
 * Brand-sponsored campaign predicate — a GENERAL helper (NOT warmup-specific;
 * the warmup feature above is shelved). Used by the campaign leaderboard, the
 * brand dashboard, and the Auto Feedback gate to decide whether a campaign is a
 * real brand-sponsored one. Kept in this module so those importers stay stable.
 *
 * Brand-sponsored ⇔ `brandId != null` AND the brand's `orgType !== "COMMUNITY"`.
 * FAIL-CLOSED: if the brand relation/orgType isn't loaded we can't prove it's a
 * non-community brand, so deny (callers MUST select campaign.brand.orgType).
 */
export interface BrandSponsoredCampaignInput {
  readonly brandId?: string | null;
  readonly brand?: { readonly orgType?: string | null } | null;
}

export function isBrandSponsoredCampaign(
  campaign: BrandSponsoredCampaignInput | null | undefined,
): boolean {
  if (!campaign || campaign.brandId == null || campaign.brand?.orgType == null) {
    return false;
  }
  return campaign.brand.orgType !== COMMUNITY_ORG_TYPE;
}
