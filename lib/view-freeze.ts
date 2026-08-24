/**
 * Per-campaign view counting window (stack 2).
 *
 * `Campaign.viewFreezeDays` overrides `SiteSettings.viewFreezeDays` for the
 * campaign's connected accounts: a post older than the resolved window stops
 * counting its views — display and pay freeze TOGETHER (the post's
 * `viewsFrozen` flag stops the sync paths from rewriting `viewCount`).
 *
 * Resolution order (owner ruling): campaign override → caller-supplied site
 * value → the 14-day default. null campaign value = inherit (byte-identical
 * for every pre-existing campaign). New brand campaigns are created with 14
 * (lib/brand-campaign.ts). Bounds clamp to the admin's 1-365.
 *
 * This module is PURE resolution and does NOT read the DB. Each direct sync
 * path (lib/sync/instagram-sync.ts, tiktok-sync.ts, youtube-sync.ts) loads
 * the campaign's override itself via loadCampaignPaySnapshot and passes it
 * in, so every caller — the refresh orchestrator, dashboard refresh, brand
 * roster sync, campaign refresh-views, and the OAuth reconnect resyncs —
 * gets the campaign-over-site window through one shared resolver.
 */

// Re-exported from the PURE module so client components (PayStructureForm's
// "Freeze after (days)" prefill) can read the constant. Single source of
// truth still: lib/view-freeze-defaults.ts.
export { DEFAULT_VIEW_FREEZE_DAYS } from "@/lib/view-freeze-defaults";
import { DEFAULT_VIEW_FREEZE_DAYS } from "@/lib/view-freeze-defaults";

/**
 * Pure resolution: campaign override (1-365) → site setting → 14. Invalid or
 * out-of-low-bound campaign values (null, undefined, <1, NaN) inherit; values
 * above 365 clamp to 365 (the admin bound).
 */
export function resolveViewFreezeDays(
  campaignDays: number | null | undefined,
  siteDays: number | null | undefined,
): number {
  if (
    typeof campaignDays === "number" &&
    Number.isFinite(campaignDays) &&
    campaignDays >= 1
  ) {
    return Math.min(365, Math.floor(campaignDays));
  }
  if (
    typeof siteDays === "number" &&
    Number.isFinite(siteDays) &&
    siteDays >= 1
  ) {
    // Clamp the site value to the admin's 1-365 bound too — a SiteSettings row
    // carrying an out-of-range value (e.g. a stale write predating the bound)
    // must not leak an unclamped window here where the campaign branch clamps.
    return Math.min(365, Math.floor(siteDays));
  }
  return DEFAULT_VIEW_FREEZE_DAYS;
}
