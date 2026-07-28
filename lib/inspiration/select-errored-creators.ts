/**
 * Selection logic for the errored/stale public-creator re-scrape backfill.
 *
 * Extracted from scripts/backfill-rescrape-errored-creators.ts so the
 * where-clause / filter that decides WHICH creators get re-scraped is a pure,
 * unit-testable function (mock the prisma surface; assert the selected set).
 *
 * A creator qualifies for re-scrape when ALL of:
 *   - platform != "YOUTUBE"   (YouTube scraping is intentionally disabled —
 *     syncCreator() skips it with skipReason="youtube-not-implemented", so
 *     re-scraping a YouTube creator is a guaranteed no-op; we exclude them
 *     up-front to avoid wasting an iteration on a known skip)
 *   - for TIKTOK rows only: the username passes isValidTikTokUsername()
 *     (lib/scrape/tiktok-username.ts) — production has junk TikTok rows
 *     (display names with spaces, `ref:tiktok:<id>` placeholders) that can
 *     never resolve to a real profile; scrapeTikTokInspiration() rejects
 *     them before spending a strategy call, so re-selecting them for the
 *     backfill would only re-produce the same "invalid username" scrapeError
 *     forever. Instagram/other platforms are unaffected by this filter.
 *   AND one of:
 *     (a) scrapeError is non-null  — the last scrape failed and left an error
 *     (b) the creator has 0 PublicCreatorVideo rows posted in the last
 *         STALE_WINDOW_DAYS (default 30) — "0 recent videos", which covers
 *         both never-successfully-scraped creators and ones whose scrape
 *         silently returned nothing.
 *
 * We additionally scope to isPopular = true to match the daily sync's own
 * target set (only popular/inspiration creators are surfaced + worth the API
 * spend). syncCreator() itself also guards on isPopular, so an un-popular
 * creator would be skipped anyway — scoping here just avoids the wasted call.
 *
 * The "(a) OR (b)" split is intentionally done with TWO queries rather than a
 * single Prisma `OR` that mixes a scalar filter with a relation `none`:
 * mixing those in one OR is awkward to read and to mock, and the union is
 * trivially de-duplicated by id in memory. Both queries share the same
 * non-YouTube + popular base filter.
 */
import { Platform } from "@prisma/client";
import { isValidTikTokUsername } from "@/lib/scrape/tiktok-username";
import { HANDLE_ALIVE_WHERE } from "@/lib/inspiration/handle-dead-state";

/** Default window for "recent" videos — a creator with zero in this window is stale. */
export const DEFAULT_STALE_WINDOW_DAYS = 30;

/** Shape of a selected creator — the minimum the script needs to re-scrape + log. */
export interface SelectedCreator {
  id: string;
  username: string;
  platform: Platform;
  scrapeError: string | null;
  lastScrapedAt: Date | null;
  /** Why it was selected — "errored" (scrapeError set) or "stale" (0 recent videos). */
  reason: "errored" | "stale";
}

/**
 * The narrow slice of PrismaClient this selector touches. Declaring it as an
 * interface (rather than importing the full PrismaClient type) keeps the unit
 * test's mock tiny and makes the exact queries explicit.
 *
 * METHOD syntax (not a property-typed arrow) is load-bearing: methods are
 * exempt from strictFunctionTypes' contravariant parameter check, so the real
 * PrismaClient — whose findMany takes a narrower generic args type than
 * `unknown` — stays assignable. The arrow form broke `next build`.
 */
export interface CreatorSelectorPrisma {
  publicCreator: {
    findMany(args: unknown): Promise<
      Array<{
        id: string;
        username: string;
        platform: Platform;
        scrapeError: string | null;
        lastScrapedAt: Date | null;
      }>
    >;
  };
}

export interface SelectErroredCreatorsOptions {
  /** Days back that count as "recent" for the stale check (default 30). */
  staleWindowDays?: number;
  /** Reference "now" — injectable for deterministic tests. */
  now?: Date;
  /**
   * Cap the total number of creators returned (errored first, then stale).
   * Applied AFTER de-duplication AND the TikTok-username-validity filter, so
   * `--limit N` always yields ≤ N distinct, actually-scrapeable creators.
   * Undefined / non-positive means no cap.
   */
  limit?: number;
}

/**
 * Base where-clause shared by both the errored and stale queries: popular,
 * non-YouTube creators. Exported so the script and the test can assert the
 * exact filter without duplicating the literal.
 */
export function baseCreatorWhere() {
  return {
    isPopular: true,
    platform: { not: Platform.YOUTUBE },
    ...HANDLE_ALIVE_WHERE,
  } as const;
}

/**
 * Select the popular, non-YouTube creators that need a re-scrape:
 * those with a scrapeError set (errored) OR with zero videos posted in the
 * last `staleWindowDays` (stale). Errored creators take precedence in the
 * `reason` label when a creator qualifies under both.
 *
 * Pure w.r.t. its inputs — all DB access goes through the injected `prisma`
 * surface, so the unit test drives it with a mock and asserts the resulting
 * set + the where-clauses passed to Prisma.
 */
export async function selectErroredCreatorIds(
  prisma: CreatorSelectorPrisma,
  options: SelectErroredCreatorsOptions = {},
): Promise<SelectedCreator[]> {
  const staleWindowDays = options.staleWindowDays ?? DEFAULT_STALE_WINDOW_DAYS;
  const now = options.now ?? new Date();
  const staleCutoff = new Date(
    now.getTime() - staleWindowDays * 24 * 60 * 60 * 1000,
  );

  const select = {
    id: true,
    username: true,
    platform: true,
    scrapeError: true,
    lastScrapedAt: true,
  } as const;

  // (a) errored — scrapeError explicitly set by syncCreator's catch path.
  // In the normal scrape-failure paths, `lastScrapedAt` is always stamped in
  // the SAME update as `scrapeError` (see lib/scrape/refresh-public-creator.ts
  // and lib/popular-creator-sync.ts), so a row matching `scrapeError: { not:
  // null }` should already carry a non-null `lastScrapedAt`. One narrow edge
  // case breaks that invariant though: app/api/admin/inspiration/route.ts's
  // PUT handler stamps `scrapeError` on a BRAND-NEW creator (lastScrapedAt
  // still null) when `scrapeQueue.add()` throws right after creation. NULLS
  // FIRST costs nothing when no null exists and closes that edge case when
  // it does, so both queries use it for consistency.
  const errored = await prisma.publicCreator.findMany({
    where: {
      ...baseCreatorWhere(),
      scrapeError: { not: null },
    },
    select,
    orderBy: { lastScrapedAt: { sort: "asc", nulls: "first" } },
  });

  // (b) stale — zero PublicCreatorVideo rows with postedAt in the recent
  // window. `videos: { none: { postedAt: >= cutoff } }` matches creators with
  // NO recent video, which includes creators with no videos at all — i.e.
  // this query's result set CAN and DOES contain `lastScrapedAt: null` rows
  // (never-scraped creators). Postgres's `ASC` default sorts NULLs LAST,
  // which would push exactly those never-scraped rows to the back of the
  // list — the one group `--limit` should prioritize, not starve.
  const stale = await prisma.publicCreator.findMany({
    where: {
      ...baseCreatorWhere(),
      videos: { none: { postedAt: { gte: staleCutoff } } },
    },
    select,
    orderBy: { lastScrapedAt: { sort: "asc", nulls: "first" } },
  });

  // Union, de-duplicated by id. Errored wins the `reason` label and ordering
  // precedence — an errored creator is the clearer signal of a fixable failure.
  const seen = new Set<string>();
  const result: SelectedCreator[] = [];

  for (const c of errored) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    result.push({ ...c, reason: "errored" });
  }
  for (const c of stale) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    result.push({ ...c, reason: "stale" });
  }

  // Drop TikTok rows whose username can never be scraped (spaces, `ref:`
  // placeholders, etc.) — see isValidTikTokUsername's doc comment. These
  // leaked in from an upstream id-resolution failure and would otherwise
  // burn a rescrape attempt for a guaranteed repeat failure. Instagram/other
  // platforms pass through unfiltered — TikTok's naming rules don't apply.
  const scrapeable = result.filter(
    (c) => c.platform !== Platform.TIKTOK || isValidTikTokUsername(c.username),
  );

  if (options.limit && options.limit > 0) {
    return scrapeable.slice(0, options.limit);
  }
  return scrapeable;
}
