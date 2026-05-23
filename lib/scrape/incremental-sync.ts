/**
 * Incremental-sync cutoff for paginated scrapers.
 *
 * Why this exists
 * ───────────────
 * For an established creator we already have most of their old content
 * stored. Walking the platform's entire feed every refresh just to re-fetch
 * posts whose metadata is stable wastes RapidAPI / PFM quota (and risks
 * 429s on the providers that meter by call). This helper provides a single
 * predicate the scrapers consult to decide whether to SKIP an upsert.
 *
 * The cutoff rule
 * ───────────────
 * For each post:
 *
 *   if (post.postedAt < now - 30d && knownPlatformPostIds.has(post.id)) {
 *     // Already-synced old row — skip the upsert.
 *     continue;
 *   }
 *
 * Both conditions matter:
 *
 *   - "older than 30d"      — A post < 30d old MIGHT have updated likes /
 *                              views / comments; always rescrape to refresh.
 *   - "already in our DB"   — A post > 30d old that we DON'T have yet is a
 *                              backfill gap (rare, but happens after a long
 *                              outage). Scrape it so we close the gap.
 *
 * So the precise skip condition is `older-than-30d AND already-known`.
 * Anything else gets upserted as usual.
 *
 * Why filter-only (no early break)
 * ────────────────────────────────
 * The original design said "break pagination on the cutoff hit". That's
 * unsafe for any provider that doesn't guarantee strict newest-first
 * order on its feed — and the two providers we wire this into (PFM
 * `/social-account-feeds/` and IG `get_ig_user_posts.php`) do NOT
 * promise it. If we broke on the first known-old item, a recent upload
 * that the provider happened to place after it would be silently lost.
 *
 * For PFM the cost of NOT breaking is page-count: we still drain the
 * cursor, we just skip the upsert work. For IG RapidAPI the response is
 * a single POST so "break" never saved any API calls anyway — only DB
 * write work. Filter-only is strictly safer and the call-count savings
 * are identical for the IG path.
 *
 * Edge cases
 * ──────────
 * - First-ever sync (empty `knownPlatformPostIds`): the AND-known branch
 *   never triggers, so the scraper drains the whole feed (initial backfill).
 *
 * - Clock skew: `now - 30d` uses {@link Date.now} (UTC ms). Boundary is
 *   exclusive of "exactly 30d" — a post that's *exactly* 30d old is NOT
 *   yet "older than 30d" and is still rescraped.
 *
 * - Re-edited posts: a post might re-appear with a newer `editedAt` but
 *   the same platform id. We dedupe by id only, so the post is treated as
 *   known and the cutoff still skips on its original `postedAt`.
 */

/** Default age cutoff: posts older than this AND known are skipped. */
export const DEFAULT_CUTOFF_DAYS = 30;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Options accepted by paginated scrapers that support incremental sync.
 *
 * The `knownPlatformPostIds` set is the canonical "what's already in our
 * DB?" — callers should compute it from the table they're writing into,
 * e.g.:
 *
 *   const rows = await prisma.publicCreatorVideo.findMany({
 *     where: { creatorId },
 *     select: { platformVideoId: true },
 *   });
 *   const known = new Set(rows.map((r) => r.platformVideoId));
 */
export interface IncrementalSyncOptions {
  /** Set of platform IDs we already have stored for this surface. */
  knownPlatformPostIds: ReadonlySet<string>;
  /** Cutoff age — posts older than this AND known are the stop signal. */
  cutoffDays?: number;
  /** Soft cap as a final safety net. Each scraper has its own default. */
  maxPages?: number;
}

/**
 * Returns the Date boundary used for the cutoff: posts with `postedAt`
 * strictly BEFORE this Date are "older than cutoff". Exported for tests
 * + diagnostic logging.
 */
export function cutoffDateFor(
  cutoffDays: number = DEFAULT_CUTOFF_DAYS,
  now: Date = new Date(),
): Date {
  return new Date(now.getTime() - cutoffDays * MS_PER_DAY);
}

/**
 * Apply the cutoff rule to a single post. Returns true ONLY when the
 * scraper should SKIP this post (i.e., the post is BOTH older than the
 * cutoff AND already in our DB).
 *
 * Anything else — including "older than cutoff but unknown" (a backfill
 * gap) or "known but recent" (always rescrape for fresh metrics) — returns
 * false so the post is upserted as normal.
 *
 * The historical name `shouldStopAtPost` predates the move from "break
 * loop on cutoff hit" to "filter only" semantics — see the long comment
 * at the top of this file for why filter-only is now the correct
 * behavior for both wired providers.
 */
export function shouldStopAtPost(
  postedAt: Date,
  platformPostId: string,
  knownPlatformPostIds: ReadonlySet<string>,
  cutoff: Date,
): boolean {
  // Defensive: if postedAt is invalid (NaN from a bad parse), don't stop.
  // We'd rather over-scrape than silently truncate on a parsing bug.
  const t = postedAt.getTime();
  if (!Number.isFinite(t)) return false;
  const isOlder = t < cutoff.getTime();
  if (!isOlder) return false;
  return knownPlatformPostIds.has(platformPostId);
}
