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
 *
 * The same per-account step also runs alone ({@link refreshOnePublicHandleAccount}):
 * the first scrape right after a coach adds or re-points a username (queued on
 * the enrich worker), and a coach's manual refresh of one student. Same
 * eligibility, same login-held skip, same hourly gate key (so the early read
 * IS that hour's attempt and the next tick skips the row), same scraper and
 * budget tiers. Every attempt logs one line naming the account and outcome.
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
  BoostedFeedScraperError,
  createBoostedFeedScraper,
} from "@/lib/scrape/boosted-public-feed";
import {
  readBoostedFeedSyncState,
  refreshBoostedFeedAccount,
  type BoostedFeedAccountRefreshResult,
} from "@/lib/sync/boosted-feed-refresh";
import { syncFollowerCount } from "@/lib/sync/follower-sync";
import {
  healthBackoffActive,
  recordSyncFailure,
  recordSyncOk,
  type SyncErrorKind,
} from "@/lib/sync/sync-health";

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
  // Sync health: the tick's repeated-failure back-off (backingOff).
  syncErrorAt: true,
  syncErrorKind: true,
  syncFailCount: true,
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

/**
 * What happened to one account. `not-found` = the handle did not resolve on the
 * platform (the scraper's resolve step refused it; a private Instagram profile
 * can land here too, the providers do not tell the two apart). The `error:*`
 * kinds are the scraper's own error kinds; `error:persistence` is a database
 * failure after the provider answered.
 */
export type PublicHandleOutcome =
  | "ok"
  | "skipped"
  | "not-found"
  | "rate-limited"
  | "budget"
  | "config"
  | "error:transient"
  | "error:payload"
  | "error:persistence"
  | "not-eligible"
  | "already-scraped"
  | "held-by-login"
  | "rate-gated"
  | "backing-off"
  | "platform-stopped"
  | "over-cap";

type ScraperFailure = {
  stage: "resolve" | "posts";
  kind: BoostedFeedScraperError["kind"];
  /** Short token naming why (`http-503`, `timeout`, `unexpected:TypeError`). */
  cause?: string;
};

/** The same scraper, remembering the last error it threw (the engine swallows it). */
function watchScraper(scraper: BoostedFeedScraper) {
  let failure: ScraperFailure | null = null;
  const note = (stage: ScraperFailure["stage"], err: unknown) => {
    // A non-scraper error (e.g. a TypeError inside a page parser) is a transient
    // failure whose class name is the cause. A bare `Error` says nothing, so it
    // gets none.
    const name = err instanceof Error ? err.name : "";
    failure =
      err instanceof BoostedFeedScraperError
        ? { stage, kind: err.kind, ...(err.cause ? { cause: err.cause } : {}) }
        : {
            stage,
            kind: "transient",
            ...(name && name !== "Error" ? { cause: `unexpected:${name}` } : {}),
          };
  };
  const watched: BoostedFeedScraper = {
    platform: scraper.platform,
    resolve: (handle) =>
      scraper.resolve(handle).catch((err) => {
        note("resolve", err);
        throw err;
      }),
    posts: (identity, cursor, startDate) =>
      scraper.posts(identity, cursor, startDate).catch((err) => {
        note("posts", err);
        throw err;
      }),
  };
  return { scraper: watched, failure: () => failure as ScraperFailure | null };
}

function outcomeOf(
  one: BoostedFeedAccountRefreshResult,
  failure: ScraperFailure | null,
): PublicHandleOutcome {
  if (one.errors === 0) return one.skipped ? "skipped" : "ok";
  if (!failure) return "error:persistence";
  if (failure.stage === "resolve" && failure.kind === "payload") return "not-found";
  if (failure.kind === "rate-limit") return "rate-limited";
  if (failure.kind === "budget" || failure.kind === "config") return failure.kind;
  return failure.kind === "payload" ? "error:payload" : "error:transient";
}

/** One line per account. The handle is public; no token, no other field. */
function logAccount(
  source: string,
  row: { id: string; platform: string; username: string } | { id: string },
  outcome: PublicHandleOutcome,
  one?: BoostedFeedAccountRefreshResult,
  reason?: string,
  cause?: string,
) {
  const who =
    "platform" in row ? ` platform=${row.platform} handle=@${row.username.replace(/^@/, "")}` : "";
  const counts = one ? ` pages=${one.pages} discovered=${one.discovered} updated=${one.updated}` : "";
  console.info(
    `[public-handle-feed] source=${source} account=${row.id}${who} outcome=${outcome}${reason ? ` reason=${reason}` : ""}${cause ? ` cause=${cause.replace(/[^\w:.-]/g, "").slice(0, 60)}` : ""}${counts}`,
  );
}

/** Transient (provider) failures back off 15 min x 2^(n-1), capped at 2 h. */
export const TRANSIENT_BACKOFF_BASE_MS = 15 * 60 * 1000;
export const TRANSIENT_BACKOFF_CAP_MS = 2 * 60 * 60 * 1000;
export function transientBackoffMs(failCount: number): number {
  return Math.min(
    TRANSIENT_BACKOFF_CAP_MS,
    TRANSIENT_BACKOFF_BASE_MS * 2 ** (Math.max(failCount, 1) - 1),
  );
}

/**
 * The tick's repeated-failure back-off. A dead or wrong handle (`payload`,
 * `not-found`, or an unrecorded kind) keeps the 24 h three-strikes rule of
 * sync-health. An intermittent provider (`provider`, the scraper's transient
 * kind) does not deserve 24 h: it waits 15 min x 2^(n-1) after the n-th failure,
 * at most 2 h. (The hourly gate in attemptAccount still floors every retry at 1 h.)
 */
function healthBackingOff(row: RosterRow, nowMs: number): boolean {
  if (row.syncErrorKind !== "provider") return healthBackoffActive(row, nowMs);
  const fails = row.syncFailCount ?? 0;
  if (fails < 1 || !row.syncErrorAt) return false;
  return new Date(row.syncErrorAt).getTime() + transientBackoffMs(fails) > nowMs;
}

/**
 * The row's checkpoint, for its CURRENT deal + handle + platform, holds a
 * provider back-off that has not passed yet: the engine's own skip rule. A
 * checkpoint for another scope is reset by the engine, so it never backs off.
 *
 * `health` (the tick only): the row also backs off for 24 h after its 3rd
 * failure in a row (lib/sync/sync-health.ts). The engine stores no back-off for
 * a handle that never resolves (its state stays null), so without this a dead
 * handle was read every hour forever (@quadhustles, `payload`, 2026-11-05). A
 * coach's first scrape after re-pointing the handle, or a manual refresh, still
 * goes: the hourly gate bounds those.
 */
function backingOff(row: RosterRow, nowMs: number, health = false): boolean {
  if (health && healthBackingOff(row, nowMs)) return true;
  try {
    const state = readBoostedFeedSyncState(row.boostedFeedSyncState);
    if (!state || state.campaignId !== row.campaignId || state.handle !== row.username || state.platform !== row.platform)
      return false;
    return !!state.retryAfterAt && Date.parse(state.retryAfterAt) > nowMs;
  } catch {
    return false; // a corrupt checkpoint: the engine records it and backs off
  }
}

/**
 * Cross-platform grouping for the users whose accounts just gained posts.
 * Owner, 2026-11-05: "Why aren't these videos grouping? They're obviously the
 * same video." Matching (scheduled-post links, hashes, captions) used to run
 * only in the nightly view-sync pass and after a login connect or refresh, so
 * posts this feed imported stayed ungrouped until the next night.
 *
 * The SAME job the PFM reconcile enqueues (`match-after-oauth`, `matchJobId`):
 * one per user, and repeated imports inside a minute collapse onto it. A queue
 * error is logged and dropped; the nightly pass still covers the user.
 */
async function enqueueMatchFor(userIds: Iterable<string>, source: string): Promise<void> {
  const users = [...new Set(userIds)];
  if (users.length === 0) return;
  let queue: typeof import("@/lib/queue");
  try {
    queue = await import("@/lib/queue");
  } catch (err) {
    console.error(`[public-handle-feed] source=${source} match enqueue unavailable:`, err instanceof Error ? err.message : String(err));
    return;
  }
  for (const userId of users) {
    try {
      await queue.matchQueue.add("match-after-oauth", { userId }, { jobId: queue.matchJobId(userId) });
    } catch (err) {
      console.error(
        `[public-handle-feed] source=${source} match enqueue failed (the nightly pass covers it):`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}

export const createPublicHandleScraper = (platform: BoostedFeedPlatform) =>
  createBoostedFeedScraper(platform, { attributionKey: PUBLIC_HANDLE_FEED_ATTRIBUTION });

/**
 * The per-account step shared by the tick and the one-account runs: the hourly
 * gate (fail closed: no Redis, no paid call), the engine, then one follower read
 * on a first scan or a finished-history refresh. The caller has already applied
 * eligibility and the login-held skip.
 */
async function attemptAccount(
  row: RosterRow,
  ctx: {
    scraper: BoostedFeedScraper;
    siteFreezeDays: number | null;
    autoRefreshHour: number;
    now: () => Date;
    followers: boolean;
    force?: boolean;
    /** The cron tick: also honour the repeated-failure back-off. */
    healthBackoff?: boolean;
    source: string;
  },
): Promise<{ outcome: PublicHandleOutcome; one: BoostedFeedAccountRefreshResult | null; followerRead: boolean }> {
  const platform = row.platform as BoostedFeedPlatform;
  // The engine skips a row inside its provider back-off (retryAfterAt) even
  // under `force`. Ask first, so a no-op never burns the hour's gate.
  if (backingOff(row, ctx.now().getTime(), ctx.healthBackoff)) return { outcome: "backing-off", one: null, followerRead: false };
  // At most once per hour per account, whatever the cron cadence, a second
  // worker, or an early first scrape does. Fails closed: no Redis, no paid call.
  const gate = await checkRateLimit(`public-handle-feed:${row.id}`, {
    maxRequests: 1,
    windowSec: PUBLIC_HANDLE_FEED_INTERVAL_SEC,
    failClosed: true,
  });
  if (!gate.allowed) return { outcome: "rate-gated", one: null, followerRead: false };
  const watched = watchScraper(ctx.scraper);
  const one = await refreshBoostedFeedAccount({
    account: { ...row, platform },
    scraper: watched.scraper,
    now: ctx.now,
    siteFreezeDays: ctx.siteFreezeDays,
    autoRefreshHour: ctx.autoRefreshHour,
    ...(ctx.force ? { force: true } : {}),
  });
  const outcome = outcomeOf(one, watched.failure());
  const failure = watched.failure();
  logAccount(ctx.source, row, outcome, one, undefined, failure?.cause);
  await recordHealth(row.id, outcome, one, ctx.now());
  let followerRead = false;
  // IG and TikTok only (syncFollowerCount skips YouTube). Its own budget gate.
  if (one.status === "ok" && ctx.followers && one.pages > 0) {
    const count = await syncFollowerCount(
      { id: row.id, platform, username: row.username },
      { tier: "bulk" },
    );
    followerRead = count !== null;
  }
  return { outcome, one, followerRead };
}

/**
 * Sync health (lib/sync/sync-health.ts), from the account's own result only. A
 * budget, config or rate-limit stop is the platform's (it stops every row on it
 * for the tick), never this handle's health, so it records nothing; nor does a
 * skip or a scan that read no page. `not-found` is the scraper's `payload`
 * error at the resolve step (the providers cannot tell a missing handle from a
 * bad answer), so it is recorded as the kind the scraper threw.
 */
const HEALTH_KIND: Partial<Record<PublicHandleOutcome, SyncErrorKind>> = {
  "not-found": "payload",
  "error:payload": "payload",
  "error:transient": "provider",
  "error:persistence": "unknown",
};

async function recordHealth(
  accountId: string,
  outcome: PublicHandleOutcome,
  one: BoostedFeedAccountRefreshResult,
  at: Date,
) {
  const kind = HEALTH_KIND[outcome];
  if (kind) await recordSyncFailure(accountId, kind, at);
  else if (outcome === "ok" && one.pages > 0) await recordSyncOk(accountId, at);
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
  /** Users with at least one newly imported post: one match job each. */
  const matchUsers = new Set<string>();

  for (const { row, followers } of due) {
    const platform = row.platform as BoostedFeedPlatform;
    // Every due row the tick does not read still gets its one line.
    if (result.accounts >= PUBLIC_HANDLE_FEED_ACCOUNTS_PER_TICK) {
      logAccount("tick", row, "over-cap");
      continue;
    }
    if (result.stopped[platform]) {
      logAccount("tick", row, "platform-stopped", undefined, result.stopped[platform]);
      continue;
    }
    if (held.has(handleKey(row.userId, row.platform, row.username))) {
      logAccount("tick", row, "held-by-login");
      continue;
    }
    let scraper = scrapers.get(platform);
    if (!scraper) {
      scraper = options.createScraper(platform);
      scrapers.set(platform, scraper);
    }
    const attempt = await attemptAccount(row, {
      scraper,
      siteFreezeDays: settings.viewFreezeDays,
      autoRefreshHour,
      now,
      followers,
      healthBackoff: true,
      source: "tick",
    });
    const one = attempt.one;
    if (!one) {
      // rate-gated (this hour's attempt already happened) or backing off.
      logAccount("tick", row, attempt.outcome);
      continue;
    }
    result.accounts++;
    result.pages += one.pages;
    result.discovered += one.discovered;
    result.updated += one.updated;
    result.errors += one.errors;
    if (one.discovered > 0) matchUsers.add(row.userId);
    if (attempt.followerRead) result.followers++;
    if (one.status !== "ok") result.stopped[platform] = one.status;
  }
  await enqueueMatchFor(matchUsers, "tick");
  return result;
}

export interface PublicHandleAccountRun {
  outcome: PublicHandleOutcome;
  discovered: number;
  updated: number;
}

/**
 * Run the tick's per-account step for ONE tracking-only account, now.
 *
 * `first-scrape` (the default; the enrich worker's job after an add or a
 * re-point): only an account the engine has never scanned for its current
 * deal + handle. Anything already scanned is left to the cron.
 * `manual` (a coach's refresh of one student): any eligible account, past the
 * cadence timestamp (`force`), but never past the hourly gate, the engine's
 * own retry back-off, or the provider budgets. No follower read: the caller
 * runs its own, as the creator's dashboard refresh does.
 *
 * Never throws for a missing, ineligible or held account: it logs and returns.
 */
export async function refreshOnePublicHandleAccount(
  accountId: string,
  options: {
    mode?: "first-scrape" | "manual";
    source?: string;
    createScraper?: (platform: BoostedFeedPlatform) => BoostedFeedScraper;
    now?: () => Date;
  } = {},
): Promise<PublicHandleAccountRun> {
  const mode = options.mode ?? "first-scrape";
  const source = options.source ?? mode;
  const now = options.now ?? (() => new Date());
  const none = (outcome: PublicHandleOutcome): PublicHandleAccountRun => ({ outcome, discovered: 0, updated: 0 });

  // Same eligibility as the tick: never a brand-sponsored or BOOSTED deal,
  // never a login row, never a disconnected one.
  const row = await prisma.connectedAccount.findFirst({
    where: { id: accountId, ...PUBLIC_HANDLE_FEED_WHERE },
    select: ROSTER_SELECT,
  });
  if (!row) {
    logAccount(source, { id: accountId }, "not-eligible");
    return none("not-eligible");
  }
  const settings = await getSiteSettings();
  const due = dueOf(row, now().getTime(), settings.autoRefreshEnabled);
  if (mode === "first-scrape" && due?.key !== -Infinity) {
    logAccount(source, row, "already-scraped");
    return none("already-scraped");
  }
  const held = await handlesHeldByLogin([row]);
  if (held.has(handleKey(row.userId, row.platform, row.username))) {
    logAccount(source, row, "held-by-login");
    return none("held-by-login");
  }
  const attempt = await attemptAccount(row, {
    scraper: (options.createScraper ?? createPublicHandleScraper)(row.platform as BoostedFeedPlatform),
    siteFreezeDays: settings.viewFreezeDays,
    autoRefreshHour: getEffectiveAutoRefreshHour(settings),
    now,
    followers: mode === "first-scrape" && (due?.followers ?? false),
    force: mode === "manual",
    source,
  });
  if (!attempt.one) logAccount(source, row, attempt.outcome);
  if ((attempt.one?.discovered ?? 0) > 0) await enqueueMatchFor([row.userId], source);
  return {
    outcome: attempt.outcome,
    discovered: attempt.one?.discovered ?? 0,
    updated: attempt.one?.updated ?? 0,
  };
}
