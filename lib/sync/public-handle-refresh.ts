/**
 * Posts and views for TRACKING-ONLY accounts (provider PUBLIC_HANDLE: a coach
 * added the student's account by username). A username can never post. It can
 * only be read from the platform's public feed, and this tick does that through
 * the shared public-feed engine (lib/sync/boosted-feed-refresh.ts). The engine
 * writes PlatformPost + PostViewSnapshot under the account, counts only move
 * up, and each new post gets the same pay snapshot a login sync stamps
 * (loadCampaignPaySnapshot, on create only). So earnings, projection and daily
 * targets read these posts exactly like login posts.
 *
 * Per tick: at most 50 accounts, never-synced (or re-scoped) first, then the
 * most overdue. Each account is attempted at most once per 60 minutes. The
 * provider budget gates are the scraper's own (bulk tier, blocked at 80% of the
 * daily limit). A budget, rate-limit or config stop on one platform stops that
 * platform for the rest of the tick; the other platforms carry on.
 *
 * No Post for Me counterpart preference (the PARTNER bridge). A tracking-only
 * row whose student also holds a LIVE login row for the same handle is skipped
 * instead: the login row syncs those posts itself, and reading them twice
 * would count one clip twice.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getSiteSettings } from "@/lib/site-settings";
import { getEffectiveAutoRefreshHour } from "@/lib/refresh-orchestrator-hour";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  PUBLIC_HANDLE_PROVIDER,
  sameRailWhere,
} from "@/lib/connected-account/rails";
import { TRACKABLE_HANDLE_PLATFORMS } from "@/lib/connected-account/handle-format";
import type {
  BoostedFeedPlatform,
  BoostedFeedScraper,
} from "@/lib/scrape/boosted-public-feed";
import {
  readBoostedFeedSyncState,
  refreshBoostedFeedAccount,
  type BoostedFeedAccountRefreshResult,
} from "@/lib/sync/boosted-feed-refresh";
import { syncFollowerCount } from "@/lib/sync/follower-sync";

export const PUBLIC_HANDLE_FEED_ACCOUNTS_PER_TICK = 50;
export const PUBLIC_HANDLE_FEED_INTERVAL_SEC = 60 * 60;
export const PUBLIC_HANDLE_FEED_ATTRIBUTION = "system:public-handle-feed";

/**
 * Live tracking-only rows on no deal, or on a normal (non-BOOSTED) deal that is
 * NOT brand-sponsored (personal deal, or a community replica). The bind routes
 * already refuse a brand-sponsored deal; this is the second wall, so a row that
 * reaches one by any writer is never scraped with that brand's pay snapshot.
 */
export const PUBLIC_HANDLE_FEED_WHERE = {
  provider: PUBLIC_HANDLE_PROVIDER,
  disconnectedAt: null,
  ...sameRailWhere(false),
  platform: { in: [...TRACKABLE_HANDLE_PLATFORMS] },
  OR: [
    { campaignId: null },
    {
      campaign: {
        is: {
          fulfilment: { not: "BOOSTED" },
          OR: [{ brandId: null }, { brand: { is: { orgType: "COMMUNITY" } } }],
        },
      },
    },
  ],
} satisfies Prisma.ConnectedAccountWhereInput;

const ROSTER_SELECT = {
  platform: true,
  id: true,
  userId: true,
  username: true,
  campaignId: true,
  boostedFeedSyncState: true,
  campaign: { select: { viewFreezeDays: true } },
} satisfies Prisma.ConnectedAccountSelect;
type RosterRow = Prisma.ConnectedAccountGetPayload<{ select: typeof ROSTER_SELECT }>;

const ROSTER_PAGE = 500;
async function loadRoster(): Promise<RosterRow[]> {
  const rows: RosterRow[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await prisma.connectedAccount.findMany({
      where: PUBLIC_HANDLE_FEED_WHERE,
      select: ROSTER_SELECT,
      orderBy: { id: "asc" },
      take: ROSTER_PAGE,
      ...(after ? { cursor: { id: after }, skip: 1 } : {}),
    });
    rows.push(...page);
    if (page.length < ROSTER_PAGE) return rows;
    after = page[page.length - 1].id;
  }
}

/**
 * When the row fell due (-Infinity = never synced, or the checkpoint belongs to
 * another deal / handle and the engine will restart the scan), or null when it
 * is not due. `followers` marks a first scan or a finished-history refresh, the
 * two moments worth one follower-count read.
 */
function dueOf(
  row: RosterRow,
  nowMs: number,
  autoRefreshEnabled: boolean,
): { key: number; followers: boolean } | null {
  let state;
  try {
    state = readBoostedFeedSyncState(row.boostedFeedSyncState);
  } catch {
    // A corrupt checkpoint: the engine records the failure and backs off.
    return { key: -Infinity, followers: false };
  }
  if (
    !state ||
    state.campaignId !== row.campaignId ||
    state.handle !== row.username ||
    state.platform !== row.platform
  )
    return { key: -Infinity, followers: true };
  if (state.completedAt && !autoRefreshEnabled) return null;
  if (state.retryAfterAt && Date.parse(state.retryAfterAt) > nowMs) return null;
  const due = Date.parse(state.nextSyncAt);
  return due > nowMs ? null : { key: due, followers: !!state.completedAt };
}

const handleKey = (userId: string, platform: string, username: string) =>
  `${userId}:${platform}:${username.trim().replace(/^@/, "").toLowerCase()}`;

/** Handles these students also hold through a live LOGIN row (D10 window). */
async function handlesHeldByLogin(rows: RosterRow[]): Promise<Set<string>> {
  if (rows.length === 0) return new Set();
  const logins = await prisma.connectedAccount.findMany({
    where: {
      userId: { in: [...new Set(rows.map((r) => r.userId))] },
      disconnectedAt: null,
      ...sameRailWhere(true),
    },
    select: { userId: true, platform: true, username: true },
  });
  return new Set(logins.map((l) => handleKey(l.userId, l.platform, l.username)));
}

export interface PublicHandleFeedTickResult {
  accounts: number;
  pages: number;
  discovered: number;
  updated: number;
  errors: number;
  followers: number;
  /** Platforms stopped for the rest of this tick, and why. */
  stopped: Partial<
    Record<BoostedFeedPlatform, Exclude<BoostedFeedAccountRefreshResult["status"], "ok">>
  >;
}

export async function runPublicHandleFeedRefresh(options: {
  createScraper: (platform: BoostedFeedPlatform) => BoostedFeedScraper;
  now?: () => Date;
}): Promise<PublicHandleFeedTickResult> {
  const now = options.now ?? (() => new Date());
  const result: PublicHandleFeedTickResult = {
    accounts: 0,
    pages: 0,
    discovered: 0,
    updated: 0,
    errors: 0,
    followers: 0,
    stopped: {},
  };
  const settings = await getSiteSettings();
  const autoRefreshHour = getEffectiveAutoRefreshHour(settings);
  const nowMs = now().getTime();
  const due = (await loadRoster())
    .flatMap((row) => {
      const d = dueOf(row, nowMs, settings.autoRefreshEnabled);
      return d ? [{ row, ...d }] : [];
    })
    .sort((a, b) => a.key - b.key || a.row.id.localeCompare(b.row.id));
  const held = await handlesHeldByLogin(due.map((d) => d.row));
  const scrapers = new Map<BoostedFeedPlatform, BoostedFeedScraper>();

  for (const { row, followers } of due) {
    if (result.accounts >= PUBLIC_HANDLE_FEED_ACCOUNTS_PER_TICK) break;
    const platform = row.platform as BoostedFeedPlatform;
    if (result.stopped[platform]) continue;
    if (held.has(handleKey(row.userId, row.platform, row.username))) continue;
    // At most once per hour per account, whatever the cron cadence or a
    // second worker does. Fails closed: no Redis, no paid call.
    const gate = await checkRateLimit(`public-handle-feed:${row.id}`, {
      maxRequests: 1,
      windowSec: PUBLIC_HANDLE_FEED_INTERVAL_SEC,
      failClosed: true,
    });
    if (!gate.allowed) continue;
    result.accounts++;
    let scraper = scrapers.get(platform);
    if (!scraper) {
      scraper = options.createScraper(platform);
      scrapers.set(platform, scraper);
    }
    const one = await refreshBoostedFeedAccount({
      account: { ...row, platform },
      scraper,
      now,
      siteFreezeDays: settings.viewFreezeDays,
      autoRefreshHour,
    });
    result.pages += one.pages;
    result.discovered += one.discovered;
    result.updated += one.updated;
    result.errors += one.errors;
    if (one.status !== "ok") {
      result.stopped[platform] = one.status;
      continue;
    }
    // IG and TikTok only (syncFollowerCount skips YouTube). Its own budget gate.
    if (followers && one.pages > 0) {
      const count = await syncFollowerCount(
        { id: row.id, platform, username: row.username },
        { tier: "bulk" },
      );
      if (count !== null) result.followers++;
    }
  }
  return result;
}
