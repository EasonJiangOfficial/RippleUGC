/**
 * Shared campaign pay-rate snapshot helper.
 *
 * RippleUGC snapshots the campaign's pay rate onto each PlatformPost at sync
 * CREATE time (paymentPerVideoSnapshot, basePayMinViewsSnapshot,
 * viewBonusesSnapshot, viewBonusModeSnapshot) so a later rate change does not
 * retroactively rewrite the dollar value of already-posted videos.
 *
 * This used to be a private copy inside instagram-sync.ts and tiktok-sync.ts
 * only — the Post for Me provider's syncPosts never wrote the snapshot fields,
 * so every PFM-synced post had a null snapshot and silently recomputed at the
 * campaign's CURRENT rate (cross-feature P0-1). Extracting it here lets the
 * PFM provider use the exact same logic.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

interface ViewBonus {
  views: number;
  bonus: number;
}

export interface CampaignPaySnapshot {
  // Decimal column — copied straight through from Campaign.paymentPerVideo
  // (also a Decimal). No float round-trip (audit P1-8).
  paymentPerVideoSnapshot: Prisma.Decimal | null;
  basePayMinViewsSnapshot: number;
  viewBonusesSnapshot: Prisma.InputJsonValue | typeof Prisma.JsonNull;
  viewBonusModeSnapshot: string;
}

/**
 * Look up the campaign pay rate for a connected account at sync time.
 * Returned values must be written into a PlatformPost's snapshot fields on
 * CREATE only — re-syncs must never overwrite an existing snapshot, or the
 * "rate locked at sync time" guarantee breaks.
 *
 * When the account has no campaign, returns a null/empty snapshot — the
 * earnings layer treats that as "legacy row" and falls back to the campaign's
 * current rate (which is the only sensible behavior for an unattached post).
 */
export async function loadCampaignPaySnapshot(
  connectedAccountId: string,
): Promise<CampaignPaySnapshot> {
  const account = await prisma.connectedAccount.findUnique({
    where: { id: connectedAccountId },
    select: {
      campaign: {
        select: {
          paymentPerVideo: true,
          basePayMinViews: true,
          viewBonuses: true,
          viewBonusMode: true,
        },
      },
    },
  });

  const campaign = account?.campaign;
  if (!campaign) {
    return {
      paymentPerVideoSnapshot: null,
      basePayMinViewsSnapshot: 0,
      viewBonusesSnapshot: Prisma.JsonNull,
      viewBonusModeSnapshot: "REPLACE",
    };
  }

  const viewBonuses = (campaign.viewBonuses as ViewBonus[] | null) ?? null;
  return {
    paymentPerVideoSnapshot: campaign.paymentPerVideo,
    basePayMinViewsSnapshot: campaign.basePayMinViews,
    viewBonusesSnapshot:
      viewBonuses === null
        ? Prisma.JsonNull
        : (viewBonuses as unknown as Prisma.InputJsonValue),
    viewBonusModeSnapshot: campaign.viewBonusMode,
  };
}
