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
 * With no deal chosen the composer offers no accounts at all. The MCP keeps one
 * deliberate exception (brief 2026-11-18, "with no dealId, keep today's
 * behaviour"): with no dealId it still posts to accounts that are on no deal,
 * and refuses an account on a deal until the caller sends that deal's id.
 *
 * The deal's accounts come from the deal payload (`campaign.connectedAccounts`,
 * as the composer reads them), not from GET /api/accounts, which collapses
 * duplicate live rows into one card.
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
