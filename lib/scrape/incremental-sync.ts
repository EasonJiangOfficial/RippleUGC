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

/**
 * The inspiration library's DISCOVERY window, in days. Owner directive: "for
 * inspiration library creators when scraping that it should be default 14
 * days".
 *
 * ⚠️ DISCOVERY, NOT REFRESH — the distinction is the whole design
 * ──────────────────────────────────────────────────────────────
 * The owner asked for two things that sound contradictory:
 *
 *   1. scrape the library back 14 days by default; and
 *   2. "if youre trying to refresh that creator in inspo library then it
 *      would be useful to see up to date views on more older videos".
 *
 * They only conflict if 14 days is read as an age bound on the whole library.
 * It is not. It bounds how far back we go looking for posts we do NOT already
 * have, so a routine re-scrape does not re-crawl years of history. A video
 * already in the library is refreshed at ANY age, so a 90-day-old row keeps
 * getting a current view count. {@link shouldTakeForInspiration} is the one
 * predicate that expresses both halves.
 *
 * Why this is NOT {@link DEFAULT_CUTOFF_DAYS}
 * ───────────────────────────────────────────
 * `DEFAULT_CUTOFF_DAYS` (30) governs a DIFFERENT surface and a different
 * table: the creator's OWN posts synced off Post-for-Me into `PlatformPost`
 * (lib/providers/post-for-me.ts), which is accounting and feeds payouts.
 * `PublicCreatorVideo` is research. Shortening the accounting window is a
 * behaviour change on a money path nobody asked for, so the two numbers are
 * deliberately separate and MUST stay separate. Guarded by
 * `lib/scrape/__tests__/inspiration-window.test.ts`.
 */
export const INSPIRATION_DISCOVERY_DAYS = 14;

/**
 * A creator with FEWER than this many stored library videos is still being
 * backfilled: every post a scrape returns is kept at any age, and both scrape
 * engines ask the provider for {@link INSPIRATION_BACKFILL_FETCH} posts.
 *
 * Owner 2026-10-17: "some creators only have 2 vids? ... it should at least
 * have 30 per creator". The old rule was "first scrape = no stored videos",
 * so a creator row seeded from ONE pasted video (lib/posts/reference-from-url.ts)
 * or one partial scrape counted as already backfilled, and every later scrape
 * kept only the last 14 days. "Done" is derived from the stored count, never a
 * flag, so a failed or short scrape can never mark a creator done: the next
 * scrape is still a backfill scrape.
 */
export const INSPIRATION_BACKFILL_TARGET = 30;

/** Posts a backfill scrape asks for — above the target so it lands at 30+. */
export const INSPIRATION_BACKFILL_FETCH = 50;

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
  /**
   * Cutoff age — posts older than this AND known are the stop signal.
   *
   * `null` DISABLES the skip entirely: every post the provider handed back is
   * upserted regardless of age. That is what the inspiration library passes,
   * because skipping a known old post is exactly how its view counts went
   * stale — see {@link INSPIRATION_DISCOVERY_DAYS}. Leaving it `undefined`
   * keeps the historical {@link DEFAULT_CUTOFF_DAYS} behaviour, which is what
   * the own-posts sync in lib/providers/post-for-me.ts relies on.
   */
  cutoffDays?: number | null;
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

/**
 * The inspiration library's take/drop rule, applied to whatever a source
 * (RapidAPI scrape, tiktok-api23, YouTube Data API, or already-synced
 * `PlatformPost` rows) handed back for ONE creator. Returns true to KEEP.
 *
 * This is deliberately the INVERSE shape of {@link shouldStopAtPost}, because
 * the library wants the opposite trade to the own-posts sync:
 *
 *   - ALREADY KNOWN → always keep, at ANY age. This is the refresh half. The
 *     owner's complaint was that library rows go stale, so an old row we
 *     already show must still take the provider's current view count. On all
 *     three platforms the provider call is a single fixed-size page that is
 *     already paid for by the time this runs, so keeping an old known post
 *     costs one DB upsert and zero provider calls.
 *
 *   - NEW and inside the discovery window → keep. Normal discovery.
 *
 *   - NEW and older than the window → drop. This is the 14-day half: we do
 *     not walk a stranger's back catalogue on every routine re-scrape.
 *
 *   - BACKFILL (fewer than {@link INSPIRATION_BACKFILL_TARGET} known posts)
 *     → keep everything, so a library entry fills with a usable backlog
 *     instead of the handful of posts from the last two weeks. This used to
 *     be "known set empty", which let one seeded video end the backfill.
 *
 *   - Unparseable `postedAt` → keep. Over-taking costs one upsert; dropping
 *     loses a real video.
 */
export function shouldTakeForInspiration(
  postedAt: Date,
  platformPostId: string,
  knownPlatformPostIds: ReadonlySet<string>,
  discoveryCutoff: Date,
): boolean {
  if (knownPlatformPostIds.size < INSPIRATION_BACKFILL_TARGET) return true;
  if (knownPlatformPostIds.has(platformPostId)) return true;
  const t = postedAt.getTime();
  if (!Number.isFinite(t)) return true;
  return t >= discoveryCutoff.getTime();
}
