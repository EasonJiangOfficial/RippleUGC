import { accountIsStale } from "@/lib/accounts/client-health";
import { isPartnerRailAccount, isTrackingOnlyAccount } from "./rails";
import { selectablePlatform } from "./selectable-platform";

/**
 * ⛳ WHICH ACCOUNTS A DEAL OFFERS FOR A NEW POST — the composer's rule, written once.
 *
 * NewVideoComposer (`availableAccounts` + `composerAccountCanPost`) and
 * PlannerSlideout (`campaignAccounts`) offer, for a chosen deal, that deal's own
 * `connectedAccounts` (`ConnectedAccount.campaignId`; one deal per account), on
 * the normal rail: never a tracking-only (PUBLIC_HANDLE) row, never a partner
 * (Boosted) handle, never Snapchat (Boosted posting ended), never a stale token.
 * With no deal chosen the composer offers no accounts at all.
 *
 * Display/selection only, like the predicates it composes. What stops a publish
 * is still `hasApiRail` / `sameRailWhere` in POST /api/posts.
 */
export type PostingBlock = "disconnected" | "tracking_only" | "needs_reconnect";

export interface PostingAccount {
  platform?: string | null;
  provider?: string | null;
  trackingOnly?: boolean | null;
  tokenExpired?: boolean | null;
  tokenExpiresAt?: string | null;
  disconnectedAt?: unknown;
}

/** Why the composer would not offer this account as a target now, or null. */
export function postingBlock(account: PostingAccount): PostingBlock | null {
  if (account.disconnectedAt) return "disconnected";
  if (account.trackingOnly === true || isTrackingOnlyAccount(account) || isPartnerRailAccount(account)
    || !selectablePlatform(account.platform ?? "", "NORMAL")) return "tracking_only";
  if (accountIsStale(account)) return "needs_reconnect";
  return null;
}

/** An account belongs to a deal only through its own campaignId. */
export function onDeal(account: { campaignId?: string | null; campaign?: { id?: string | null } | null }, dealId: string): boolean {
  return (account.campaignId ?? account.campaign?.id ?? null) === dealId;
}
