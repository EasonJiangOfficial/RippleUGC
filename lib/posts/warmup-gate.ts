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

/**
 * Minimal campaign shape needed to decide brand-sponsorship. Mirrors the
 * `Campaign.brandId` FK + the related brand `User.orgType`. Both `campaign`
 * and `campaign.brand` may be absent (own campaign, or an account with no
 * campaign at all), so every field is nullable/optional — the predicate
 * fails CLOSED when the relation isn't loaded.
 */
export interface BrandSponsoredCampaignInput {
  /** FK to the partnering brand user; null on own/creator-only campaigns. */
  readonly brandId?: string | null;
  /** Related brand user. orgType distinguishes a real BRAND from a COMMUNITY. */
  readonly brand?: { readonly orgType?: string | null } | null;
}

/**
 * True iff this campaign is a *brand-sponsored* campaign — a real partnering
 * brand, NOT an own/creator-only campaign and NOT a metrics-only community org.
 *
 * Brand-sponsored ⇔ `brandId != null` AND the brand's `orgType !== "COMMUNITY"`
 * (i.e. orgType is BRAND). Own campaigns (`brandId == null`) and community orgs
 * are excluded.
 *
 * Single source of truth — used by the toggle API, the publish worker, the
 * warmup-eligibility predicate, and the UI render gates so the "brand-only"
 * rule has exactly ONE definition.
 */
export function isBrandSponsoredCampaign(
  campaign: BrandSponsoredCampaignInput | null | undefined,
): boolean {
  // FAIL-CLOSED: a non-null brandId is necessary but NOT sufficient — we must be
  // able to confirm the brand is NOT a community. If the brand relation/orgType
  // isn't loaded we cannot prove that, so DENY (callers MUST select
  // campaign.brand.orgType). Own campaigns (brandId null) are excluded too. This
  // keeps a community campaign (or an unloaded relation) from slipping through.
  if (!campaign || campaign.brandId == null || campaign.brand?.orgType == null) {
    return false;
  }
  return campaign.brand.orgType !== COMMUNITY_ORG_TYPE;
}

/** The minimal account shape the warmup-eligibility predicate needs. */
export interface WarmupEligibleAccountInput {
  readonly autoWarmup: boolean;
  /** Encrypted browser cookies — null/empty means no bot session is possible. */
  readonly browserCookies: string | null;
  readonly platform: string;
  /**
   * The account's campaign (`ConnectedAccount.campaignId → Campaign`), with the
   * brand relation. Warmup is brand-only: an account must be on a
   * brand-sponsored campaign to be eligible. Absent/own/community → ineligible.
   */
  readonly campaign?: BrandSponsoredCampaignInput | null;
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
  // Brand-only: warmup is available ONLY for accounts on a brand-sponsored
  // campaign. An own-campaign / community-org / no-campaign account is NEVER
  // eligible, even if it has a stale autoWarmup=true. Defense-in-depth: this
  // is enforced here AND at the toggle API and worker query layers.
  if (!isBrandSponsoredCampaign(account.campaign)) return false;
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
 * Publish-worker gate: should the worker enqueue warmup for this post NOW?
 * True iff the per-post decision (`warmupScheduled`) is still set AND at least
 * one target account is eligible. `warmupScheduled === false` (runWarmup off at
 * creation, or "Cancel warmup" / cancel paths) hard-stops ALL warmup here.
 */
export function shouldEnqueueWarmupAtPublish(
  warmupScheduled: boolean,
  accounts: readonly WarmupEligibleAccountInput[],
): boolean {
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
