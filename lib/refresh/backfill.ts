/**
 * Refresh system Phase 2 — idempotent backfill for optional ConnectedAccount targets.
 * Legacy InspirationSource backfill removed in Phase 5 (#177).
 */
import { prisma } from "@/lib/prisma";
import {
  assignTagToTarget,
  ensureConnectedAccountTarget,
  ensureRefreshTag,
  DEFAULT_REFRESH_TAG_NAMES,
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
