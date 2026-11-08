import type { ConnectedAccount } from "@prisma/client";
import { hasApiRail } from "@/lib/connected-account/rails";
import { syncPostsForAccount } from "@/lib/providers";
import {
  createPfmBoostedBridgeContext,
  syncPfmBoostedSource,
  type PfmBoostedBridgeContext,
} from "@/lib/sync/pfm-boosted-bridge";

export interface ManualRefreshContext {
  /** One paid PFM feed drain per account for the whole manual request. */
  pfmSyncs: PfmBoostedBridgeContext["syncs"];
}

export function createManualRefreshContext(): ManualRefreshContext {
  return { pfmSyncs: createPfmBoostedBridgeContext().syncs };
}

export interface ManualAccountRefreshResult {
  synced: number;
  errors: number;
  source: "provider" | "provider-reuse" | "public" | "unsupported";
}

/**
 * Refresh one already-authorized account for an interactive/manual caller.
 *
 * ⛔ BOOSTED POSTING HAS ENDED (owner 2026-10-21: "turn off boosted posting
 * across the board for everyone, swello is disconinuiign services"). A PARTNER
 * (boosted-rail) account is no longer routed to the boosted public-feed or
 * Facebook refreshers. It is a no-op skip, never an error, so a manual refresh
 * over a deal that still lists one keeps working for every other account.
 */
export async function refreshManualAccount(
  account: ConnectedAccount,
  options: { context?: ManualRefreshContext; viewFreezeDays?: number; orgRefreshAt?: Date } = {},
): Promise<ManualAccountRefreshResult> {
  if (account.disconnectedAt || !hasApiRail(account)) {
    return { synced: 0, errors: 0, source: "unsupported" };
  }
  const context = options.context ?? createManualRefreshContext();
  const cached = context.pfmSyncs.has(account.id);
  const postWindow = options.orgRefreshAt ? { orgRefreshAt: options.orgRefreshAt } : {};
  const result = account.provider === "POST_FOR_ME"
    ? await syncPfmBoostedSource(
        account,
        { syncs: context.pfmSyncs },
        options.viewFreezeDays,
        options.orgRefreshAt,
      )
    : await syncPostsForAccount(account, { viewFreezeDays: options.viewFreezeDays, ...postWindow });
  return {
    synced: result.synced,
    errors: result.errors,
    source: cached ? "provider-reuse" : "provider",
  };
}
