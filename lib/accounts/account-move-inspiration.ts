/**
 * After a ConnectedAccount moves between UGC deals: keep the "Same-Campaign
 * Creators" inspiration links in step with it.
 *
 *   - the deal it is on now: sync this creator into its brand's (or its
 *     master group's) links;
 *   - that deal also LOST an account (a Facebook Page switch unbound the Page
 *     that held the slot): reconcile it;
 *   - the deal it left: reconcile it, so its peers drop the account.
 *
 * The ONE copy of this step, shared by the student's own attach
 * (POST /api/campaigns/[id]/accounts) and a coach's assign, bind and remove
 * (lib/org/member-account-edit.ts). Moved here verbatim from that route.
 *
 * Best-effort: the lib/brand-inspiration helpers swallow their own errors and
 * report `ok`; a failed cleanup comes back as a warning sentence and the daily
 * reconcile converges the stale links later.
 */
import { prisma } from "@/lib/prisma";
import {
  reconcileBrandInspiration,
  reconcileGroupInspiration,
  syncBrandInspirationForCreator,
  syncGroupInspirationForCreator,
} from "@/lib/brand-inspiration";

type DealScope = { brandId: string | null; masterCampaignId: string | null };

export async function syncInspirationAfterAccountMove(args: {
  creatorId: string;
  /** The deal the account is on now; null when it was taken off or removed. */
  target: DealScope | null;
  /** The target also lost an account (a Page switch unbound its holder). */
  targetLostAccount?: boolean;
  /** The deal it was on before, when that is a different deal. */
  previousCampaignId: string | null;
}): Promise<string[]> {
  const { creatorId, target } = args;
  // Awaited because fire-and-forget is dropped on serverless.
  if (target?.brandId) {
    await syncBrandInspirationForCreator(target.brandId, creatorId);
  } else if (target?.masterCampaignId) {
    await syncGroupInspirationForCreator(target.masterCampaignId, creatorId);
  }

  const warnings: string[] = [];
  if (target && args.targetLostAccount) {
    const result = target.brandId
      ? await reconcileBrandInspiration(target.brandId)
      : target.masterCampaignId
        ? await reconcileGroupInspiration(target.masterCampaignId)
        : { ok: true };
    if (!result.ok) {
      warnings.push(
        "Inspiration cleanup failed. Stale Same-Campaign Creators may remain until the daily reconcile.",
      );
    }
  }

  // An account that still has posts targeting the old deal keeps qualifying
  // there via PostTarget; the sync above is add-only, so this is needed even
  // when both deals share a brand.
  if (args.previousCampaignId) {
    const previous = await prisma.campaign.findUnique({
      where: { id: args.previousCampaignId },
      select: { brandId: true, masterCampaignId: true },
    });
    if (previous?.brandId) {
      const result = await reconcileBrandInspiration(previous.brandId);
      if (!result.ok) {
        warnings.push(
          "Inspiration cleanup for the previous UGC deal failed — stale Same-Campaign Creators may remain until the daily reconcile.",
        );
      }
    } else if (previous?.masterCampaignId) {
      const result = await reconcileGroupInspiration(previous.masterCampaignId);
      if (!result.ok) {
        warnings.push(
          "Inspiration cleanup for the previous UGC deal group failed — stale Same-Campaign Creators may remain until the daily reconcile.",
        );
      }
    }
  }
  return warnings;
}
