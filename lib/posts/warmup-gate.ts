/**
 * Pure warmup-gating helpers — the single source of truth for every warmup
 * decision in the post lifecycle. Extracted so the API route, the publish
 * worker, and the planner JSX all share ONE implementation that can be unit
 * tested directly (rather than each maintaining a private copy of the rule).
 *
 * Warmup flow (single-sourced):
 *   1. Creation route (POST /api/posts) records the per-post decision in
 *      `ScheduledPost.warmupScheduled` — true iff the user left warmup on
 *      (`runWarmup`) AND at least one selected account is warmup-eligible.
 *      It does NOT enqueue warmup jobs itself.
 *   2. The publish worker (worker/index.ts) is the SINGLE authoritative
 *      enqueue site. At publish time it enqueues warmup ONLY when
 *      `warmupScheduled` is still true, using postId-scoped jobIds that
 *      cancelWarmupJobs() can remove.
 *   3. Turning runWarmup off at creation, or clicking "Cancel warmup", clears
 *      `warmupScheduled`, so the worker enqueues nothing — the user's choice
 *      is honored end-to-end.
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
  // the single backend kill-switch — it cascades into both
  // shouldScheduleWarmupAtCreation and shouldEnqueueWarmupAtPublish, so the
  // creation route never marks a post warmup-scheduled and the worker never
  // enqueues a session, regardless of the account's stored autoWarmup flag.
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
 * Publish-worker gate: should the worker enqueue warmup for this post NOW?
 * True iff the per-post decision (`warmupScheduled`) is still set AND at least
 * one target account is eligible. `warmupScheduled === false` (runWarmup off at
 * creation, or "Cancel warmup" / cancel paths) hard-stops ALL warmup here.
 */
export function shouldEnqueueWarmupAtPublish(
  warmupScheduled: boolean,
  accounts: readonly WarmupEligibleAccountInput[],
  user?: EffectivePlanUser,
): boolean {
  if (user && !isBotWarmupAllowed(user)) return false;
  return warmupScheduled && accounts.some(isWarmupEligibleAccount);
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
