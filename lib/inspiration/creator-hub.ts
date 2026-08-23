/**
 * Creators hub — grouping, sorting and tag derivation for the consolidated
 * "All creators" section on the Inspiration page.
 *
 * This module is deliberately PURE (no React, no prisma, no fetch) for the
 * same reason lib/admin/admin-tabs.ts is: the decisions that actually matter
 * — which group a creator belongs to, what order the refresh queue is in,
 * which tags a row carries — are testable as plain functions, while the
 * component around them stays a thin renderer.
 *
 * Owner ask (2026-07-24): the admin "Public Creators (50)" list and the
 * Inspiration page's creator sections "are basically the same … it should not
 * be on two separate pages". The admin list is absorbed here; this module is
 * the shared vocabulary the absorbed surface needs.
 */
import { isScrapablePlatform } from "@/lib/platform-display";

// ─── Grouping ───────────────────────────────────────────────────────────────

/**
 * The two kinds of creator in the corpus, as the owner described them:
 *
 *  - `connected` — an account somebody connected THROUGH RippleUGC. The
 *    reconciler auto-sources one PublicCreator per ConnectedAccount
 *    (lib/inspiration/connected-account-popular-sync.ts) and stamps
 *    `source = PLATFORM`. These post from us.
 *  - `external` — an account an admin curated into the inspiration library by
 *    handle. `source = ADMIN`. Nobody here owns it; we only study it.
 */
export type CreatorHubGroup = "connected" | "external";

/** Human labels for the two groups — one place so UI and copy can't drift. */
export const CREATOR_GROUP_LABEL: Record<CreatorHubGroup, string> = {
  connected: "Connected through Ripple",
  external: "External creators",
};

export const CREATOR_GROUP_DESCRIPTION: Record<CreatorHubGroup, string> = {
  connected:
    "Social accounts connected through RippleUGC. Auto-sourced into the corpus when the account is linked, and refreshed on the normal rotation.",
  external:
    "Accounts curated into the inspiration library by handle. Nobody here owns them — we only study their videos.",
};

/** The fields the group decision reads. Narrow on purpose. */
export interface CreatorGroupInput {
  source: string;
  sourcedFromConnectedAccountId?: string | null;
}

/**
 * Which group a creator belongs to.
 *
 * `source === "PLATFORM"` is the authoritative signal — the reconciler owns
 * that field and never sets it on an admin-curated row. The FK is checked as
 * a SECOND, defensive signal: `sourcedFromConnectedAccountId` is
 * `onDelete: SetNull`, so it can go null on a row that is still genuinely
 * platform-sourced, but the reverse (an id present on a true ADMIN row) would
 * mean the row was auto-sourced and later mislabelled. Grouping such a row as
 * `connected` shows it next to the accounts it actually came from instead of
 * hiding it among the curated handles.
 */
export function creatorGroup(creator: CreatorGroupInput): CreatorHubGroup {
  if (creator.source === "PLATFORM") return "connected";
  if (creator.sourcedFromConnectedAccountId) return "connected";
  return "external";
}

// ─── Row shape ──────────────────────────────────────────────────────────────

/**
 * One creator as the hub renders it — the API projection of PublicCreator
 * plus the two derived counts. Dates arrive as ISO strings (JSON), so the
 * sort compares strings, not Dates.
 */
export interface CreatorHubRow {
  id: string;
  platform: string;
  username: string;
  displayName: string | null;
  source: string;
  sourcedFromConnectedAccountId: string | null;
  autoActive: boolean;
  isPopular: boolean;
  excludedByAdmin: boolean;
  /** Durable admin promotion — the only input that makes a creator popular. */
  promotedByAdmin: boolean;
  maxVideoViews: number;
  videoCount: number;
  usedByCampaigns: number;
  /** ISO timestamp, or null when the creator has never been scraped. */
  lastScrapedAt: string | null;
  scrapeError: string | null;
  nicheName: string | null;
}

// ─── Sorting ────────────────────────────────────────────────────────────────

/**
 * The sort options offered above the list. These exist to drive REFRESHING,
 * not browsing: the "Refresh top N" action takes the first N rows in the
 * current order, so the sort IS the refresh queue. `stalest` is the default
 * because it matches how the workers already pick work
 * (`orderBy: { lastScrapedAt: "asc" }` in worker/refresh-orchestrator-tick.ts
 * and the admin bulk POST).
 */
export const CREATOR_SORTS = [
  {
    key: "stalest",
    label: "Least recently refreshed",
    hint: "Refresh priority order — never-scraped creators first.",
  },
  {
    key: "freshest",
    label: "Recently refreshed",
    hint: "Most recently scraped first.",
  },
  {
    key: "views",
    label: "Most viral",
    hint: "Highest single-video view count first.",
  },
  { key: "videos", label: "Most videos", hint: "Largest corpus first." },
  {
    key: "errors",
    label: "Errors first",
    hint: "Creators whose last scrape failed, then the rest.",
  },
  { key: "handle", label: "Handle (A–Z)", hint: "Alphabetical by @handle." },
] as const;

export type CreatorSortKey = (typeof CREATOR_SORTS)[number]["key"];

export const DEFAULT_CREATOR_SORT: CreatorSortKey = "stalest";

/** Type guard for a sort key arriving from the URL or an API query param. */
export function isCreatorSortKey(value: unknown): value is CreatorSortKey {
  return CREATOR_SORTS.some((s) => s.key === value);
}

/**
 * Tiebreak used by EVERY sort so the order is total and therefore stable:
 * two creators can share a scrape time, a view count, or an error state, but
 * never a (username, id) pair. Without this the list reshuffles between
 * renders and "refresh the top 20" would target a different 20 each click.
 */
function tiebreak(a: CreatorHubRow, b: CreatorHubRow): number {
  const byName = a.username.localeCompare(b.username);
  return byName !== 0 ? byName : a.id.localeCompare(b.id);
}

/**
 * Compares two nullable ISO timestamps oldest-first, treating null as
 * INFINITELY OLD. A creator that has never been scraped is the most urgent
 * refresh candidate, so it must sort ahead of one scraped a year ago — the
 * same `nulls: "first"` semantics the rotation query relies on.
 */
function byStaleness(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return a < b ? -1 : 1;
}

/**
 * Returns a NEW array ordered by the given key. Never mutates the input —
 * the caller holds the fetched list in state and re-sorts it on every option
 * change.
 */
export function sortCreators(
  rows: readonly CreatorHubRow[],
  key: CreatorSortKey,
): CreatorHubRow[] {
  const out = [...rows];
  switch (key) {
    case "stalest":
      return out.sort(
        (a, b) => byStaleness(a.lastScrapedAt, b.lastScrapedAt) || tiebreak(a, b),
      );
    case "freshest":
      // Exact mirror of `stalest`, which puts never-scraped rows LAST here.
      return out.sort(
        (a, b) => byStaleness(b.lastScrapedAt, a.lastScrapedAt) || tiebreak(a, b),
      );
    case "views":
      return out.sort((a, b) => b.maxVideoViews - a.maxVideoViews || tiebreak(a, b));
    case "videos":
      return out.sort((a, b) => b.videoCount - a.videoCount || tiebreak(a, b));
    case "errors":
      // Failing creators first; within each bucket, stalest first — that is
      // the order you actually want to retry in.
      return out.sort((a, b) => {
        const aErr = a.scrapeError ? 0 : 1;
        const bErr = b.scrapeError ? 0 : 1;
        if (aErr !== bErr) return aErr - bErr;
        return byStaleness(a.lastScrapedAt, b.lastScrapedAt) || tiebreak(a, b);
      });
    case "handle":
      return out.sort(tiebreak);
  }
}

// ─── Tags ───────────────────────────────────────────────────────────────────

/**
 * Tag tones, named after the Manage tab's affiliation pills so the shared
 * chip keeps ONE palette. `danger` is the only semantic (non-decorative) tone.
 */
export type CreatorTagTone = "deep" | "accent" | "warn" | "danger" | "neutral";

export interface CreatorTag {
  /** Stable key for React — the label can repeat across tones. */
  key: string;
  label: string;
  tone: CreatorTagTone;
  /** Hover explanation, same convention as the Manage tab's pills. */
  title: string;
}

/**
 * The tags a creator row carries, in render order.
 *
 * Deliberately derived, never stored: `PublicCreator` has no tag relation, so
 * every tag here restates a field an admin would otherwise have to open the
 * row to see. Ordered most-actionable first — a scrape error or a
 * missing-scraper platform is why you came to this list.
 */
export function creatorTags(creator: CreatorHubRow): CreatorTag[] {
  const tags: CreatorTag[] = [];

  if (creator.scrapeError) {
    tags.push({
      key: "error",
      label: "Error",
      tone: "danger",
      title: `Last scrape failed: ${creator.scrapeError}`,
    });
  }

  // Carried over from the platform-badge fix: YouTube and Facebook rows have
  // no worker scraper, so refreshing them can only ever fail.
  if (!isScrapablePlatform(creator.platform)) {
    tags.push({
      key: "no-scraper",
      label: "No scraper",
      tone: "neutral",
      title:
        "The scrape worker has no backend for this platform yet — the row is kept for curation, but it can't be refreshed.",
    });
  }

  if (creator.excludedByAdmin) {
    tags.push({
      key: "excluded",
      label: "Removed",
      tone: "danger",
      title:
        "Removed from Popular Creators by an admin. It will never be suggested for review again — promoting it here is the only way back.",
    });
  }

  if (creator.isPopular) {
    tags.push({
      key: "popular",
      label: "Popular",
      tone: "warn",
      title: "Shown in the Popular Creators section of the Inspiration page.",
    });
  }

  // Only meaningful for connected rows — an ADMIN row's autoActive is always
  // true and says nothing.
  if (creatorGroup(creator) === "connected" && !creator.autoActive) {
    tags.push({
      key: "disconnected",
      label: "Disconnected",
      tone: "neutral",
      title:
        "The account behind this row was disconnected. Its videos are kept, but it is no longer refreshed as a live account.",
    });
  }

  if (creator.usedByCampaigns > 0) {
    tags.push({
      key: "campaigns",
      label: `${creator.usedByCampaigns} UGC deal${creator.usedByCampaigns === 1 ? "" : "s"}`,
      tone: "accent",
      title: "Linked as a refresh source on this many UGC deals.",
    });
  }

  if (creator.nicheName) {
    tags.push({
      key: "niche",
      label: creator.nicheName,
      tone: "deep",
      title: `Curated into the ${creator.nicheName} niche.`,
    });
  }

  return tags;
}

// ─── Refresh eligibility ────────────────────────────────────────────────────

/**
 * Whether a refresh can be requested for this creator at all.
 *
 * Platform is the ONLY restriction. Group is NOT: the old admin list showed
 * the 50 most-recently-scraped rows and nothing else, so most connected
 * accounts were simply unreachable. Any creator in the corpus — connected or
 * external, popular or not — is refreshable here as long as the worker has a
 * scraper for its platform.
 */
export function canRefreshCreator(creator: { platform: string }): boolean {
  return isScrapablePlatform(creator.platform);
}

/**
 * The ids the "Refresh top N" action should send, given the CURRENT order.
 * Skips rows nothing can be done for, so a screenful of YouTube creators
 * doesn't silently eat the whole batch budget.
 */
export function refreshableIds(
  rows: readonly CreatorHubRow[],
  limit: number,
): string[] {
  const ids: string[] = [];
  for (const row of rows) {
    if (ids.length >= limit) break;
    if (canRefreshCreator(row)) ids.push(row.id);
  }
  return ids;
}

// ─── Promotion (owner ask 2026-07-26) ───────────────────────────────────────

/**
 * Whether the per-row "Promote to Popular" control applies to this creator.
 *
 * Owner ask: "for all creators section in admin add but in the row of each
 * creator to promote them to popular creator manually if I want". The control
 * is hidden — not disabled — for rows that are ALREADY popular, since
 * promoting them is a no-op and an inert button on a third of the list is
 * noise on a screen the owner already called confusing.
 *
 * An `excludedByAdmin` row DOES get the control: promoting clears the
 * exclusion server-side, which is exactly how an admin undoes a removal.
 */
export function canPromoteCreator(creator: {
  isPopular: boolean;
  promotedByAdmin: boolean;
}): boolean {
  return !creator.isPopular && !creator.promotedByAdmin;
}

/**
 * Why promoting this creator would produce a dead card, or null when it
 * wouldn't.
 *
 * A Creator Card renders the creator's scraped videos. A creator on a platform
 * the worker has no scraper for (YouTube, Facebook — see `isScrapablePlatform`)
 * that ALSO has zero videos today can never acquire any, so promoting it puts
 * a permanently empty card on the public Inspiration page. The owner must not
 * be able to create one of those by accident, so the UI confirms with this
 * exact reason rather than silently accepting the click.
 *
 * Returns null (no warning) when the creator has videos — an unscrapable row
 * with a back catalogue still renders a real card, it just never grows.
 */
export function promotionEmptyCardWarning(creator: {
  platform: string;
  videoCount: number;
}): string | null {
  if (isScrapablePlatform(creator.platform)) return null;
  if (creator.videoCount > 0) return null;
  return `${creator.platform} has no scraper yet and this creator has 0 videos, so its Creator Card would be permanently empty.`;
}
