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
import type { Platform } from "@prisma/client";

/** Platforms the per-account inspiration scraper actually supports. */
export const SYNCABLE_INSPIRATION_PLATFORMS: Platform[] = [
  "INSTAGRAM",
  "TIKTOK",
];

/**
 * Post-for-Me fallback usernames — when PFM returns no username the webhook
 * stores the provider id prefix (`sa_…` / `spc_…`) as the handle
 * (app/api/webhooks/post-for-me/route.ts). Never sync those.
 */
const PLACEHOLDER_USERNAME_RE = /^(sa|spc)_/i;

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
  if (PLACEHOLDER_USERNAME_RE.test(u)) return false;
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
