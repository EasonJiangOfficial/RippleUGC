/**
 * Refresh system Phase 2 — idempotent backfill from InspirationSource (+ optional
 * ConnectedAccount targets). Safe to re-run; uses dedupKey upserts throughout.
 */
import { prisma } from "@/lib/prisma";
import type { InspirationOrigin } from "@prisma/client";
import {
  assignTagToTarget,
  ensureConnectedAccountTarget,
  ensurePublicCreatorTarget,
  ensureRefreshTag,
  linkTargetToCampaign,
  DEFAULT_REFRESH_TAG_NAMES,
  tagNameForOrigin,
} from "@/lib/refresh/targets";

export interface BackfillRefreshTargetsOptions {
  readonly dryRun: boolean;
  /** When true, also create CONNECTED_ACCOUNT targets tagged "My accounts". */
  readonly includeConnectedAccounts?: boolean;
}

export interface BackfillRefreshTargetsResult {
  readonly inspirationSourcesProcessed: number;
  readonly targetsUpserted: number;
  readonly campaignLinksUpserted: number;
  readonly tagsCreated: number;
  readonly tagAssignments: number;
  readonly connectedAccountsProcessed: number;
}

export async function backfillRefreshTargets(
  options: BackfillRefreshTargetsOptions,
): Promise<BackfillRefreshTargetsResult> {
  const result = {
    inspirationSourcesProcessed: 0,
    targetsUpserted: 0,
    campaignLinksUpserted: 0,
    tagsCreated: 0,
    tagAssignments: 0,
    connectedAccountsProcessed: 0,
  };

  const sources = await prisma.inspirationSource.findMany({
    where: { publicCreatorId: { not: null } },
    select: {
      id: true,
      campaignId: true,
      origin: true,
      publicCreatorId: true,
      publicCreator: { select: { platform: true, username: true } },
      campaign: { select: { userId: true } },
    },
  });

  for (const source of sources) {
    result.inspirationSourcesProcessed++;
    const pc = source.publicCreator;
    if (!pc || !source.publicCreatorId) continue;

    if (options.dryRun) {
      result.targetsUpserted++;
      result.campaignLinksUpserted++;
      result.tagAssignments++;
      continue;
    }

    const targetId = await ensurePublicCreatorTarget(
      source.publicCreatorId,
      pc.platform,
      pc.username,
    );
    result.targetsUpserted++;

    await linkTargetToCampaign(source.campaignId, targetId, source.origin);
    result.campaignLinksUpserted++;

    const tagName = tagNameForOrigin(source.origin);
    const tagId = await ensureRefreshTag(source.campaign.userId, tagName);
    result.tagsCreated++;
    await assignTagToTarget(tagId, targetId);
    result.tagAssignments++;
  }

  if (options.includeConnectedAccounts) {
    const accounts = await prisma.connectedAccount.findMany({
      where: { disconnectedAt: null },
      select: { id: true, userId: true },
    });
    for (const account of accounts) {
      result.connectedAccountsProcessed++;
      if (options.dryRun) {
        result.targetsUpserted++;
        result.tagAssignments++;
        continue;
      }
      const targetId = await ensureConnectedAccountTarget(account.id);
      result.targetsUpserted++;
      const tagId = await ensureRefreshTag(
        account.userId,
        DEFAULT_REFRESH_TAG_NAMES.MY_ACCOUNTS,
      );
      result.tagsCreated++;
      await assignTagToTarget(tagId, targetId);
      result.tagAssignments++;
    }
  }

  return result satisfies BackfillRefreshTargetsResult;
}
