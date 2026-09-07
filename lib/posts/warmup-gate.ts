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

/**
 * Brand-sponsored campaign predicate — a GENERAL helper, NOT warmup-specific.
 * Used by the campaign leaderboard, the brand dashboard, and the Auto Feedback
 * gate to decide whether a campaign is a real brand-sponsored one. It kept this
 * (now historical) home so its importers stay stable.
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
