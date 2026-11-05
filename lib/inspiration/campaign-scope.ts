/**
 * Campaign-scoping rules for the "Same-Campaign Creators" inspiration sync.
 *
 * The sync must only surface accounts that are actually USED for a campaign
 * (attached via ConnectedAccount.campaignId or posting via PostTarget →
 * ScheduledPost.campaignId) — never every account a brand member happens to
 * own. These pure helpers define:
 *
 *   - which platforms are syncable (the scraper supports IG + TikTok only,
 *     matching the manual-add form — YouTube/Facebook rows can never fetch),
 *   - which usernames are real handles (Post-for-Me placeholder ids like
 *     "spc_zN5luhJMvD6U" / "sa_..." and display-name strings with spaces are
 *     junk, not scrapeable handles),
 *   - how usernames are normalized (lowercase, like the manual-add route, so
 *     "@Maria" and "@maria" can't become two separate rows),
 *   - which campaigns count as PEERS of a campaign (its master-replica group
 *     when grouped; the whole brand set as a legacy fallback).
 */
import { isProviderPlaceholderUsername } from "@/lib/platform-display";
import type { Platform } from "@prisma/client";

/** Platforms the per-account inspiration scraper actually supports. */
export const SYNCABLE_INSPIRATION_PLATFORMS: Platform[] = [
  "INSTAGRAM",
  "TIKTOK",
];

/**
 * Post-for-Me fallback usernames — when PFM returns no username the webhook
 * stores the provider id prefix (`sa_…` / `spc_…`) as the handle
 * (app/api/webhooks/post-for-me/route.ts). Never sync those. The shared
 * predicate (lib/platform-display.ts isProviderPlaceholderUsername) matches
 * the id's SHAPE, so a real handle like "spc_studio" still syncs.
 */

/** Valid IG/TikTok handle characters: letters, digits, underscore, period. */
const VALID_HANDLE_RE = /^[a-z0-9._]+$/i;

/** Lowercase + strip a leading "@" — matches the manual-add route's shape. */
export function normalizeInspirationUsername(username: string): string {
  return username.trim().replace(/^@/, "").toLowerCase();
}

/**
 * True when a ConnectedAccount username is a real, scrapeable public handle.
 * Rejects empty strings, provider placeholder ids, and display-name-ish
 * strings (spaces / invalid handle characters).
 */
export function isSyncableInspirationUsername(username: string): boolean {
  const u = username.trim().replace(/^@/, "");
  if (!u) return false;
  if (isProviderPlaceholderUsername(u)) return false;
  return VALID_HANDLE_RE.test(u);
}

/** Minimal campaign shape needed to compute peer groups. */
export interface CampaignGroupInfo {
  id: string;
  userId: string;
  masterCampaignId: string | null;
  isMaster: boolean;
}

/**
 * The campaigns that count as the "same campaign" as `campaign`, restricted
 * to the provided candidate set:
 *
 *   - replica rows → their master-replica group (master + all replicas),
 *   - master rows  → themselves + their replicas,
 *   - ungrouped legacy rows → the whole candidate set (brand-level fallback:
 *     pre-master brand campaigns have no tighter grouping signal).
 *
 * Always includes `campaign` itself when present in the set — own-account
 * exclusion happens at the account level, not here.
 */
export function peerCampaignIdsFor(
  campaign: CampaignGroupInfo,
  candidates: readonly CampaignGroupInfo[],
): string[] {
  if (campaign.masterCampaignId) {
    const masterId = campaign.masterCampaignId;
    return candidates
      .filter((c) => c.masterCampaignId === masterId || c.id === masterId)
      .map((c) => c.id);
  }
  if (campaign.isMaster) {
    return candidates
      .filter((c) => c.masterCampaignId === campaign.id || c.id === campaign.id)
      .map((c) => c.id);
  }
  return candidates.map((c) => c.id);
}

// ─── Most-viral-account-per-creator selection ──────────────────────────────
//
// Owner ruling 2026-07-23: "For same campaign creators on the Inspiration
// block, choose an account that's more viral, like has more views." A real
// creator can contribute MORE THAN ONE qualifying account to a campaign's
// "Same-Campaign Creators" set (e.g. an active IG the sync picked up via
// ConnectedAccount AND a private/never-posted TikTok picked up the same way)
// — without this selection, EVERY qualifying account syncs as its own
// InspirationSource row, so the dead/empty sibling shows up right next to
// (or instead of, once a viewer only scrolls the first few) the real one.
// This keeps only the most viral account per creator PER campaign's expected
// set — applied at the sync's account-selection layer (lib/brand-inspiration
// .ts::syncCampaignSetInspiration), not as a display-layer filter, so a
// stale loser account's CampaignRefreshLink also drops out on the next
// removeStale reconcile.

/**
 * Per-account signal used to rank multiple accounts belonging to the SAME
 * real creator.
 */
export interface AccountViewSignal {
  /** True when the account has at least one scraped PublicCreatorVideo row. */
  hasVideos: boolean;
  /** True when the account's PublicCreator.scrapeError is currently set. */
  hasError: boolean;
  /**
   * "How viral" the account is — PublicCreator.maxVideoViews, the
   * denormalized MAX(PublicCreatorVideo.viewCount) already maintained by
   * lib/popular-creator-sync.ts::syncCreator after every video-upsert batch
   * (see that field's schema doc comment — it already drives the "most
   * viral" sort on the popular-creators listing for the same reason: the
   * value is kept fresh by the sync itself, so reading it here is a plain
   * scalar with no extra aggregate query). Chosen over a live SUM(viewCount)
   * for that cost reason — either signal is a reasonable "more viral"
   * definition; this one is what the data model already supports cheaply.
   */
  viewSignal: number;
}

/**
 * Default signal for a candidate with no scrape data (never resolved, or
 * genuinely never scraped) — ranks below any account with real signal, and
 * ties against another equally-blank candidate (broken by encounter order).
 */
export const NO_ACCOUNT_VIEW_SIGNAL: AccountViewSignal = {
  hasVideos: false,
  hasError: false,
  viewSignal: 0,
};

/** True when `a` should outrank `b` as the creator's representative account. */
function isMoreViral(a: AccountViewSignal, b: AccountViewSignal): boolean {
  if (a.hasVideos !== b.hasVideos) return a.hasVideos;
  if (a.hasError !== b.hasError) return !a.hasError;
  return a.viewSignal > b.viewSignal;
}

/**
 * When one creator (same `userId`) contributes more than one qualifying
 * account to the same candidate set, keep only the most viral one. Ranking:
 * has scraped videos beats none; among those, no scrapeError beats one; ties
 * break on `viewSignal` (higher wins). A total tie (e.g. neither account has
 * ever been scraped) keeps whichever came FIRST in `accounts` — stable and
 * deterministic even with zero scrape data available. Creators who
 * contribute only one account pass through unchanged, in their original
 * relative order (this is a pure filter — never reorders survivors).
 */
export function pickMostViralAccountPerCreator<T extends { userId: string }>(
  accounts: readonly T[],
  signalFor: (account: T) => AccountViewSignal,
): T[] {
  const bestIndexByCreator = new Map<string, number>();
  const bestSignalByCreator = new Map<string, AccountViewSignal>();
  for (let i = 0; i < accounts.length; i++) {
    const acc = accounts[i];
    const signal = signalFor(acc);
    const currentBestIdx = bestIndexByCreator.get(acc.userId);
    if (currentBestIdx === undefined) {
      bestIndexByCreator.set(acc.userId, i);
      bestSignalByCreator.set(acc.userId, signal);
      continue;
    }
    if (isMoreViral(signal, bestSignalByCreator.get(acc.userId)!)) {
      bestIndexByCreator.set(acc.userId, i);
      bestSignalByCreator.set(acc.userId, signal);
    }
  }
  const keepIndices = new Set(bestIndexByCreator.values());
  return accounts.filter((_, i) => keepIndices.has(i));
}
