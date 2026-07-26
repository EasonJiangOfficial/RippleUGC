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
 * The per-account resolver is called INSIDE each direct sync path
 * (lib/sync/instagram-sync.ts, tiktok-sync.ts, youtube-sync.ts) so every
 * caller — the refresh orchestrator, dashboard refresh, brand roster sync,
 * campaign refresh-views, and the OAuth reconnect resyncs — gets the
 * campaign-over-site window without each one re-implementing the lookup.
 */
import { prisma } from "@/lib/prisma";

// Re-exported from the PURE module so client components (PayStructureForm's
// "Freeze after (days)" prefill) can read the constant without pulling
// PrismaClient — imported above — into the browser bundle. Single source of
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

/**
 * Resolve the effective counting window for one connected account: its
 * campaign's override, else `siteDays` (the caller's already-loaded
 * SiteSettings value), else 30.
 *
 * DEFENSIVE on lookup failure: a DB error (or a legacy test fixture whose
 * prisma mock has no `connectedAccount`) falls back to the site value — a
 * slightly-off window is strictly better than a failed sync, and the
 * fallback is exactly the pre-stack-2 behavior.
 */
export async function resolveViewFreezeDaysForAccount(
  connectedAccountId: string,
  siteDays: number | null | undefined,
): Promise<number> {
  try {
    const account = await prisma.connectedAccount.findUnique({
      where: { id: connectedAccountId },
      select: { campaign: { select: { viewFreezeDays: true } } },
    });
    return resolveViewFreezeDays(
      account?.campaign?.viewFreezeDays ?? null,
      siteDays,
    );
  } catch {
    return resolveViewFreezeDays(null, siteDays);
  }
}
