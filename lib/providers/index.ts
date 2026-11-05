/**
 * Provider abstraction entry point.
 *
 * Import callers should go through these helpers — they accept a
 * ConnectedAccount and pick the right provider implementation based on
 * `account.provider`. No call site should hard-code a provider name.
 */
import type { ConnectedAccount } from "@prisma/client";
import { assertRealPublishAllowed } from "@/lib/publish-kill-switch";
import { assertApiRail, hasApiRail } from "@/lib/connected-account/rails";
import { getProvider } from "./registry";
import { assertProviderSupportsPlatform } from "./platform-support";
import { SyncCancelledBeforeMetrics } from "./sync-cancellation";
import { classifySyncError, recordSyncFailure, recordSyncOk } from "@/lib/sync/sync-health";
import {
  isProviderName,
  isRetiredProvider,
  type PostingProvider,
  type ProviderName,
  type PublishOptions,
  type PublishResult,
  type SyncOptions,
  type SyncResult,
} from "./types";

export type { PostingProvider, ProviderName, PublishOptions, PublishResult, SyncOptions, SyncResult };
export { getProvider, resolveProviderForNewConnection } from "./registry";
export {
  assignedProvider,
  assertProviderSupportsPlatform,
  providerSupportsPlatform,
} from "./platform-support";

function castProviderName(account: ConnectedAccount): ProviderName {
  // isProviderName lives in ./types next to the ProviderName union so a new
  // provider can never be accepted by the registry but rejected here.
  if (isProviderName(account.provider)) return account.provider;
  // Fail CLOSED (architecture/cross-feature P1-1). An unknown/corrupt
  // provider value used to default to META_DIRECT — but this drives real
  // posting: for a non-reviewer that means publishing through an unapproved
  // direct Meta app, and for a TikTok/YouTube account it posts to the wrong
  // platform's API entirely. Never guess a provider for a row that posts —
  // throw so the publish layer surfaces "reconnect this account".
  throw new Error(
    `Account ${account.id} has an unrecognized provider "${account.provider}". Please disconnect and reconnect this account.`,
  );
}

export async function getProviderForAccount(
  account: ConnectedAccount,
): Promise<PostingProvider> {
  // ⚠️ RAIL FIRST, NAME SECOND — the order is the point, not an accident.
  //
  // A token-less row (a boosted/partner-managed handle) carries a provider
  // string that is not an API provider at all, so `castProviderName` throws
  // "unrecognized provider" — technically a refusal, but the WRONG one: it
  // reads as a data-integrity bug in the logs, sends whoever is on call
  // hunting a corrupt row, and would start letting the account through the
  // moment that string ever became castable.
  //
  // Asserting the rail first makes the refusal say what is actually true —
  // this account has no credential, so nothing can be published through it —
  // and keeps that answer stable no matter what the provider column says.
  // api-rail-guard.test.ts pins both the presence AND this ordering.
  assertApiRail(account, `getProviderForAccount:${account.provider}`);
  const name = castProviderName(account);
  // Retired providers (OUTSTAND) still throw their own reconnect error from
  // getProvider. For live providers, refuse a platform the implementation
  // cannot serve — otherwise FACEBOOK/TIKTOK rows on META_DIRECT only fail
  // later inside syncPosts.
  if (!isRetiredProvider(name)) {
    assertProviderSupportsPlatform(name, account.platform, {
      accountId: account.id,
    });
  }
  return getProvider(name);
}

export async function publishForAccount(
  account: ConnectedAccount,
  options: PublishOptions,
): Promise<PublishResult> {
  // Kill switch, checked BEFORE the provider is resolved so a blocked attempt
  // costs nothing and cannot partially execute. This is one of exactly TWO
  // edges that create a post on a real platform; the other is
  // publishBatchPostForMe. Keep them in sync — publish-kill-switch.test.ts
  // fails if a third appears.
  assertRealPublishAllowed(`publishForAccount:${account.provider}`);
  // Rail guard, repeated at the edge rather than inherited from
  // getProviderForAccount. Same reasoning as the kill switch above: this is one
  // of exactly TWO edges that create a post on a real platform, and a guard
  // that only exists one call deeper is a guard a refactor can silently drop.
  // api-rail-guard.test.ts fails if either edge loses it.
  assertApiRail(account, `publishForAccount:${account.provider}`);
  const provider = await getProviderForAccount(account);
  return provider.publish(account, options);
}

/**
 * Sync one account's feed.
 *
 * RETIRED ACCOUNTS ARE NEVER SWEPT (2026-08-20). Every scheduled sweep already
 * filtered `disconnectedAt: null` in its own query, but two INTERACTIVE entry
 * points did not — `app/api/accounts/[id]/sync/route.ts` (findFirst on id +
 * userId) and `app/api/campaigns/[id]/refresh-views/route.ts` (an unfiltered
 * `include: { connectedAccounts: true }`). That is how a creator who had just
 * reconnected watched a card that read "Needs Reconnect" fill a "Syncing
 * posts… 191 so far" progress bar underneath it.
 *
 * The guard lives HERE, at the one seam every sync call routes through, rather
 * than in each caller's `where` clause — a caller added later cannot forget it.
 * `publishForAccount` is deliberately left alone: its two callers
 * (worker/index.ts, lib/posting/batch-publish.ts) already check
 * `account.disconnectedAt` and CANCEL the target, which is a better outcome
 * than a thrown error, and moving that decision here would lose it.
 *
 * `needsReauthAt` is deliberately NOT a skip condition. A flagged account
 * cannot PUBLISH, but its already-live posts are still on the platform and
 * their views still drive earnings and pay cycles — freezing view sync the
 * moment a credential goes stale would quietly under-pay creators for posts
 * that are performing fine. Only an account that has actually been retired or
 * disconnected stops being read.
 */
export async function syncPostsForAccount(
  account: ConnectedAccount,
  options: SyncOptions = {},
): Promise<SyncResult> {
  if (account.disconnectedAt) return { synced: 0, errors: 0 };
  if (options.manualContext) {
    const { refreshManualAccount } = await import("@/lib/sync/manual-account-refresh");
    const result = await refreshManualAccount(account, {
      context: options.manualContext,
      viewFreezeDays: options.viewFreezeDays,
    });
    return { synced: result.synced, errors: result.errors };
  }
  // A PARTNER-RAIL (BOOSTED) HANDLE IS NOT A FAILED SYNC — IT IS NOT OURS TO
  // FETCH. It has no credential at all (`accessToken: ""`), so
  // `getProviderForAccount` throws `NoApiRailError` for it. At a PUBLISH edge
  // that refusal is exactly right. On a READ it is not: every view-refresh
  // caller wraps this call in a try/catch that turns a throw into a counted
  // error string, so one boosted handle on a campaign made the creator's
  // "Refresh Views" report a sync failure naming an account they can never
  // reconnect, and the payday cron + auto-refresh tick logged the same thing
  // once per boosted handle per run. On a MIXED deal that noise sat beside the
  // normal-rail accounts that had synced perfectly.
  //
  // Boosted posts are refreshed on their own rail, by
  // worker/partner-analytics-refresh.ts, which joins on the post link a staff
  // member pastes into the handoff Sheet. Until that link exists there is no
  // PlatformPost to refresh, which is "not published yet", not an error.
  // Returning "nothing synced" says exactly that, writes nothing, and cannot
  // touch a platform. The publish edges keep asserting the rail and keep
  // throwing (lib/__tests__/api-rail-guard.test.ts).
  if (!hasApiRail(account)) return { synced: 0, errors: 0 };
  // SYNC HEALTH (lib/sync/sync-health.ts): recorded HERE, once per real sync,
  // and nowhere else on this path. The manual branch above re-enters this
  // function without `manualContext` (directly, or via the PFM bridge), so it
  // is recorded by that inner call; the two early returns are not a sync.
  // Best-effort: the helpers swallow their own write errors, so the sync's
  // result or error is returned unchanged. A shutdown cancel is not a failure.
  let result: SyncResult;
  try {
    const provider = await getProviderForAccount(account);
    result = await provider.syncPosts(account, options);
  } catch (err) {
    if (!(err instanceof SyncCancelledBeforeMetrics)) {
      await recordSyncFailure(account.id, classifySyncError(err));
    }
    throw err;
  }
  await recordSyncOk(account.id);
  return result;
}
