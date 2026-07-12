/**
 * Pure warmup-gating helpers — the single source of truth for every warmup
 * decision in the post lifecycle. Extracted so the API route, the publish
 * worker, and the planner JSX all share ONE implementation that can be unit
 * tested directly (rather than each maintaining a private copy of the rule).
 *
 * NOTE (2026-07-12): the automated warmup BOT was removed (owner decision: VAs
 * do warmups, not a bot). The publish worker no longer enqueues warmup sessions
 * at publish time, so `shouldEnqueueWarmupAtPublish` was deleted. The helpers
 * below (`isWarmupEligibleAccount`, `shouldScheduleWarmupAtCreation`,
 * `showCancelWarmupButton`) are retained for the creation route + planner UI,
 * which still read/write `ScheduledPost.warmupScheduled`; that column is now
 * inert data pending a schema-drop follow-up. `isBrandSponsoredCampaign` below
 * is unrelated to warmup and stays as a general helper.
 *
 * Historical creation-path flow (still live, now bot-free):
 *   1. Creation route (POST /api/posts) records the per-post decision in
 *      `ScheduledPost.warmupScheduled` — true iff the user left warmup on
 *      (`runWarmup`) AND at least one selected account is warmup-eligible.
 *   2. Turning runWarmup off at creation, or clicking "Cancel warmup", clears
 *      `warmupScheduled`.
 */

import { WARMUP_FEATURE_ENABLED } from "@/lib/feature-flags";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { effectivePlan, type EffectivePlanUser } from "@/lib/plan";

/**
 * Is the automated engagement bot allowed for this user?
 * ULTRA creators are warmed by a human VA — the bot must never run for them.
 * Uses `effectivePlan` (ULTRA/ADMIN pass through before the trial branch).
 */
export function isBotWarmupAllowed(user: EffectivePlanUser): boolean {
  return effectivePlan(user) !== "ULTRA";
}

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
  user?: EffectivePlanUser,
): boolean {
  if (user && !isBotWarmupAllowed(user)) return false;
  return runWarmup && accounts.some(isWarmupEligibleAccount);
}

/**
 * Planner JSX gate: should the "Cancel warmup" button be shown?
 * Single source of truth for the button-visibility rule in
 * components/posts/PlannerSlideout.tsx.
 */
export function showCancelWarmupButton({
  warmupScheduled,
  status,
  scheduledAt,
  warmupCancelled,
  now = new Date(),
}: {
  warmupScheduled: boolean;
  status: string;
  scheduledAt: string | Date;
  warmupCancelled: boolean;
  now?: Date;
}): boolean {
  return (
    warmupScheduled &&
    status === "SCHEDULED" &&
    new Date(scheduledAt) > now &&
    !warmupCancelled
  );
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
