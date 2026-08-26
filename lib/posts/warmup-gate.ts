/**
 * lib/posts/warmup-gate.ts — the TOMBSTONE of the in-app warmup product, plus
 * one unrelated general helper that many modules already import from here.
 *
 * ═══ WHAT WAS DELETED, AND WHY IT MUST NOT COME BACK ══════════════════════════
 *
 * RippleUGC once shipped an IN-APP WARMUP PRODUCT in three layers:
 *
 *   1. An AUTOMATED BROWSER BOT (Patchright Chromium) that liked / followed /
 *      commented / scrolled on a creator's Instagram + TikTok accounts around
 *      each publish. Gated by `WARMUP_FEATURE_ENABLED` + `isWarmupEligibleAccount`
 *      + `shouldScheduleWarmupAtCreation` (all of which lived in THIS FILE),
 *      `ConnectedAccount.autoWarmup` / `browserCookies`, the
 *      `ScheduledPost.warmupScheduled` column, the `warmup-session` BullMQ queue,
 *      and a per-day plan cap. Its engine was stripped 2026-07-12 (owner: "VAs do
 *      warmups, not a bot" — it was the highest ban-risk surface in the product);
 *      the gates, the flag, the queue and the columns went 2026-08-08.
 *
 *   2. A HUMAN VA WARMUP QUEUE — `WarmupTask` (one row per connected account per
 *      UTC day, worked off `/va/warmup`) and `VaWarmupTask` (PRE `[T−10, T]` +
 *      POST `[T, T+5]` blocks per managed post, worked off the `/va/today`
 *      runsheet and a subscribable iCal feed), with a MISSED sweep, claim/complete
 *      routes, reassignment transfers, QA and reminders.
 *
 *   3. A PAID ADD-ON — `WarmupEntitlement`, its own Stripe subscription
 *      (`STRIPE_WARMUP_PRICE_ID`), a checkout route, webhook activate/deactivate,
 *      and a leader-facing bot opt-in toggle.
 *
 * ALL THREE WERE DELETED ON 2026-08-08, on the owner's instruction ("the old
 * autowarmup feature … should be eliminated for good"). Verified read-only
 * against PRODUCTION that same day, immediately before the deletion:
 *
 *     WarmupEntitlement   0 rows   (active paid add-ons: 0)
 *     WarmupTask          0 rows
 *     VaWarmupTask        0 rows
 *
 * Zero users, zero revenue, zero data. Nothing was migrated, nobody was notified,
 * no refund was owed.
 *
 * ═══ "WARMUP" NOW MEANS SOMETHING ELSE ENTIRELY ══════════════════════════════
 *
 * Warming an account is now done by the PARTNER'S PHONE FARM: external, human,
 * off-platform fulfilment. It has NO code in this repo and no in-app tasks,
 * queues, entitlements or tables. It is coupled with posting as ONE action on
 * the premium credit rail — see lib/credits/rates.ts ("1 credit = 1 post +
 * warmup"). If you are here because you need to bill, schedule or report on
 * warmup, that is the rail you want; do NOT rebuild any of layer 1–3 above.
 *
 * The one thing DELIBERATELY LEFT STANDING is `warmupPreMin` / `warmupPostMin`
 * on the VA SCHEDULE profile (lib/va/schedule/types.ts). Those still shape the
 * VA posting grid's slot spacing and capacity — that is scheduling, not the
 * deleted product.
 */

import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { WARMUP_FEATURE_ENABLED } from "@/lib/feature-flags";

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
