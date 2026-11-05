/**
 * Shared campaign pay-rate snapshot helper.
 *
 * RippleUGC snapshots the campaign's pay rate onto each PlatformPost at sync
 * CREATE time (paymentPerVideoSnapshot, basePayMinViewsSnapshot,
 * viewBonusesSnapshot, viewBonusModeSnapshot + the cpm*Snapshot fields) so a
 * later rate change does not retroactively rewrite the dollar value of
 * already-posted videos.
 *
 * This used to be a private copy inside instagram-sync.ts and tiktok-sync.ts
 * only — the Post for Me provider's syncPosts never wrote the snapshot fields,
 * so every PFM-synced post had a null snapshot and silently recomputed at the
 * campaign's CURRENT rate (cross-feature P0-1). Extracting it here lets the
 * PFM provider use the exact same logic.
 *
 * ── Per-creator overrides (brand campaigns) ────────────────────────────────
 * When the account's campaign is brand-linked (brandId set), any
 * CreatorPaymentOverride the brand configured for this creator is resolved
 * here, PER FIELD (override.field ?? campaign.field — lib/pay-overrides.ts),
 * and the RESOLVED values are what get snapshotted. Because the snapshot is
 * CREATE-only, an override edit affects only posts synced AFTER it — history
 * never reprices. The override is looked up by (creatorId, campaign.brandId)
 * rather than the account's campaignId because a brand campaign exists as
 * two rows (the brand's master copy + the creator's replicated copy) and the
 * account may be attached to either; the brand UI keys overrides on its
 * master campaign row.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  resolveEffectivePayFields,
  type CampaignPayFields,
} from "@/lib/pay-overrides";

export interface CampaignPaySnapshot {
  // Decimal columns — copied straight through from the (override-resolved)
  // Campaign Decimal fields. No float round-trip (audit P1-8).
  paymentPerVideoSnapshot: Prisma.Decimal | null;
  basePayMinViewsSnapshot: number;
  viewBonusesSnapshot: Prisma.InputJsonValue | typeof Prisma.JsonNull;
  viewBonusModeSnapshot: string;
  cpmRateSnapshot: Prisma.Decimal | null;
  cpmViewUnitSnapshot: number;
  cpmCapViewsSnapshot: number | null;
  cpmTiersSnapshot: Prisma.InputJsonValue | typeof Prisma.JsonNull;
  cpmModeSnapshot: string;
  cpmMinViewsSnapshot: number | null;
  tierEvaluationModeSnapshot: string;
  /**
   * Stack 2 — NOT a snapshot column: the account's campaign's LIVE
   * viewFreezeDays (null = inherit the site setting), rode along on the same
   * query so the sync paths resolve their counting window without a second
   * connectedAccount lookup. Callers MUST destructure it off before spreading
   * the rest into a PlatformPost create block (it is not a Prisma column).
   */
  campaignViewFreezeDays: number | null;
}

const EMPTY_SNAPSHOT: CampaignPaySnapshot = {
  paymentPerVideoSnapshot: null,
  basePayMinViewsSnapshot: 0,
  viewBonusesSnapshot: Prisma.JsonNull,
  viewBonusModeSnapshot: "REPLACE",
  cpmRateSnapshot: null,
  cpmViewUnitSnapshot: 1000,
  cpmCapViewsSnapshot: null,
  cpmTiersSnapshot: Prisma.JsonNull,
  cpmModeSnapshot: "ADD",
  cpmMinViewsSnapshot: null,
  tierEvaluationModeSnapshot: "PER_VIDEO",
  campaignViewFreezeDays: null,
};

/** JSON column → InputJsonValue/JsonNull for writing back into a snapshot. */
function toJsonSnapshot(
  value: Prisma.JsonValue | null | undefined,
): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  return value === null || value === undefined
    ? Prisma.JsonNull
    : (value as Prisma.InputJsonValue);
}

/**
 * The CreatorPaymentOverride that applies to `creatorId` on `campaign`, or
 * null. Overrides are a brand-side feature; creator-own campaigns (brandId
 * null) never have one.
 *
 * SCOPED lookup (verification-sweep HIGH): brands can now own SEVERAL
 * masters (admin Campaigns tab / group flow), so the old brand-wide match
 * could stamp master A's override onto master B's posts. Resolution order:
 *   1. exact chain — an override on THIS campaign row or its master;
 *   2. legacy replicas without a master link — the brand's same-name master;
 *   3. brand-wide ONLY when the brand still has a single master (the
 *      pre-multi-master invariant, where brand-wide was always correct).
 *
 * Shared by the sync snapshot below and the coach's read-only view of a
 * brand deal's terms (lib/org/member-account-edit.ts coachActiveDeals), so
 * the coach sees the pay this creator is actually snapshotted at.
 */
export async function findCreatorPayOverride(
  client: typeof prisma | Prisma.TransactionClient,
  creatorId: string,
  campaign: { id: string; name: string; brandId: string | null; masterCampaignId: string | null },
) {
  if (!campaign.brandId) return null;
  const brandId = campaign.brandId;
  const chainIds = [campaign.id, campaign.masterCampaignId].filter((v): v is string => Boolean(v));
  const exact = await client.creatorPaymentOverride.findFirst({
    where: { creatorId, campaignId: { in: chainIds } },
    orderBy: { createdAt: "asc" },
  });
  if (exact) return exact;
  const byName = await client.creatorPaymentOverride.findFirst({
    where: {
      creatorId,
      campaign: { brandId, userId: brandId, name: campaign.name },
    },
    orderBy: { createdAt: "asc" },
  });
  if (byName) return byName;
  const masterCount = await client.campaign.count({
    where: { brandId, userId: brandId, archivedAt: null },
  });
  if (masterCount > 1) return null;
  return client.creatorPaymentOverride.findFirst({
    where: { creatorId, campaign: { brandId } },
    orderBy: { createdAt: "asc" },
  });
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
  client: typeof prisma | Prisma.TransactionClient = prisma,
): Promise<CampaignPaySnapshot> {
  const account = await client.connectedAccount.findUnique({
    where: { id: connectedAccountId },
    select: {
      userId: true,
      campaign: {
        select: {
          id: true,
          name: true,
          brandId: true,
          masterCampaignId: true,
          paymentPerVideo: true,
          basePayMinViews: true,
          viewBonuses: true,
          viewBonusMode: true,
          cpmRate: true,
          cpmViewUnit: true,
          cpmCapViews: true,
          cpmTiers: true,
          cpmMode: true,
          cpmMinViews: true,
          tierEvaluationMode: true,
          // Stack 2 ride-along (NOT snapshotted — see CampaignPaySnapshot).
          viewFreezeDays: true,
        },
      },
    },
  });

  const campaign = account?.campaign;
  if (!campaign) return { ...EMPTY_SNAPSHOT };

  // Brand campaigns only: this creator's override (if any), resolved per field.
  const override = await findCreatorPayOverride(client, account.userId, campaign);

  const effective: CampaignPayFields = resolveEffectivePayFields(
    {
      paymentPerVideo: campaign.paymentPerVideo,
      basePayMinViews: campaign.basePayMinViews,
      viewBonuses: campaign.viewBonuses ?? null,
      viewBonusMode: campaign.viewBonusMode,
      // Defensive ?? for partially-mocked campaigns in tests / legacy shapes.
      cpmRate: campaign.cpmRate ?? null,
      cpmViewUnit: campaign.cpmViewUnit ?? 1000,
      cpmCapViews: campaign.cpmCapViews ?? null,
      cpmTiers: campaign.cpmTiers ?? null,
      cpmMode: campaign.cpmMode ?? "ADD",
      cpmMinViews: campaign.cpmMinViews ?? null,
      tierEvaluationMode: campaign.tierEvaluationMode ?? "PER_VIDEO",
    },
    override,
  );

  return {
    paymentPerVideoSnapshot: effective.paymentPerVideo,
    basePayMinViewsSnapshot: effective.basePayMinViews,
    viewBonusesSnapshot: toJsonSnapshot(effective.viewBonuses),
    viewBonusModeSnapshot: effective.viewBonusMode,
    cpmRateSnapshot: effective.cpmRate,
    cpmViewUnitSnapshot: effective.cpmViewUnit,
    cpmCapViewsSnapshot: effective.cpmCapViews,
    cpmTiersSnapshot: toJsonSnapshot(effective.cpmTiers),
    cpmModeSnapshot: effective.cpmMode ?? "ADD",
    cpmMinViewsSnapshot: effective.cpmMinViews ?? null,
    tierEvaluationModeSnapshot: effective.tierEvaluationMode ?? "PER_VIDEO",
    // LIVE campaign policy (never override-resolved, never snapshotted):
    // `?? null` guards partially-mocked campaigns without the column.
    campaignViewFreezeDays: campaign.viewFreezeDays ?? null,
  };
}
