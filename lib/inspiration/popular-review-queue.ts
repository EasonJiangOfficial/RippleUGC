/**
 * The popular-creator REVIEW QUEUE — the replacement for view-based
 * auto-promotion (owner ruling 2026-07-26):
 *
 *   "dont auto put creators with over 10k views per vid as a popular creator,
 *    notify me in admin page and I manually get to reject or approve them"
 *
 * ─── Zero new columns, on purpose ───────────────────────────────────────────
 *
 * "Pending review" is fully DERIVABLE from state we already store, so there is
 * no `reviewStatus` enum and no `reviewedAt` timestamp to keep in sync with
 * the two override flags. A creator is pending exactly when:
 *
 *   - its best video cleared POPULAR_VIEW_THRESHOLD (it is worth looking at),
 *   - no admin has promoted it (`promotedByAdmin = false`) — approving is what
 *     sets that flag, so an approved row leaves the queue by construction,
 *   - no admin has removed it (`excludedByAdmin = false`) — rejecting sets
 *     THAT flag, so a rejected row leaves the queue permanently and can never
 *     be re-suggested,
 *   - it is not already popular (belt-and-braces: with the derivation above,
 *     popular implies promotedByAdmin, but a row mid-reconcile could briefly
 *     disagree and we must never ask the owner to approve something already
 *     live), and
 *   - for `source: PLATFORM` rows, a live ConnectedAccount still backs it
 *     (`autoActive = true`). A disconnected platform row can never be popular
 *     (see deriveAutoIsPopular arm 1), so queueing it would offer the owner a
 *     decision that does nothing.
 *
 * Because approve and reject are exactly the two durable flags the popularity
 * derivation already reads, both decisions survive every sync and every
 * reconcile for free — there is no second source of truth to drift.
 *
 * ─── Forward-only ───────────────────────────────────────────────────────────
 *
 * The queue was EMPTY at the moment this shipped (production probe 2026-07-26:
 * 0 rows over the bar and not already popular), because everything over the
 * bar had already been auto-promoted under the old rule and was then
 * grandfathered into `promotedByAdmin`. That is correct and expected — the
 * queue fills going forward, as creators newly cross 10k. The admin UI's empty
 * state says so in as many words rather than looking broken.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { POPULAR_VIEW_THRESHOLD } from "@/lib/inspiration/popular-view-threshold";

/**
 * The pending-review predicate, as one reusable Prisma where-shape so the
 * count badge and the list cannot drift apart. See this module's header for
 * why each arm is here.
 */
export const POPULAR_REVIEW_QUEUE_WHERE: Prisma.PublicCreatorWhereInput = {
  maxVideoViews: { gte: POPULAR_VIEW_THRESHOLD },
  promotedByAdmin: false,
  excludedByAdmin: false,
  isPopular: false,
  // PLATFORM rows need a live backing account; ADMIN rows have no such
  // concept (`autoActive` is always true and meaningless for them), so they
  // are admitted unconditionally rather than by relying on the column's
  // default holding.
  OR: [{ source: "ADMIN" }, { source: "PLATFORM", autoActive: true }],
};

/**
 * Hard cap on rows returned. The queue is a human work-list, not a report —
 * if it ever holds more than this, the owner has a backlog problem the UI
 * should surface (`truncated`) rather than a page that renders 900 rows.
 */
export const POPULAR_REVIEW_PAGE_SIZE = 100;

/**
 * A `PublicCreator.username` that is an unresolved placeholder rather than a
 * real handle — `ref:instagram:17841400000000000`, written by the reference-
 * import path when only a numeric IG id was known. There are 44 in production
 * (2026-07-26) and a separate branch is repairing them.
 *
 * Two consequences here, both about not lying to the owner:
 *   - a profile link built from one 404s, so we never render one, and
 *   - the row is flagged so the owner knows the handle is a placeholder and
 *     not something he failed to recognise. He decides by recognition ("Sky
 *     News", "F1"), so an unrecognisable row has to explain itself.
 */
export function isPlaceholderUsername(username: string): boolean {
  return username.startsWith("ref:");
}

/**
 * Public profile URL for a creator, or null when we cannot build one that
 * works. NEVER returns a link for a placeholder username (see above).
 */
export function publicProfileUrl(
  platform: string,
  username: string,
): string | null {
  if (isPlaceholderUsername(username)) return null;
  const handle = username.trim().replace(/^@/, "");
  if (!handle) return null;
  const encoded = encodeURIComponent(handle);
  switch (platform) {
    case "INSTAGRAM":
      return `https://www.instagram.com/${encoded}/`;
    case "TIKTOK":
      return `https://www.tiktok.com/@${encoded}`;
    case "YOUTUBE":
      return `https://www.youtube.com/@${encoded}`;
    default:
      return null;
  }
}

/** One row as the admin review queue renders it. */
export interface PopularReviewCandidate {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  username: string;
  displayName: string | null;
  /** Avatar for sight-identification. Null when never profile-synced. */
  profilePicUrl: string | null;
  followerCount: number | null;
  /** The number that put this creator over the bar. */
  maxVideoViews: number;
  videoCount: number;
  lastScrapedAt: Date | null;
  /** Working profile link, or null when one cannot be built (see above). */
  profileUrl: string | null;
  /** True when `username` is an unresolved `ref:` placeholder. */
  placeholderHandle: boolean;
  /** Provenance chip — connected-through-Ripple vs admin-curated. */
  source: "ADMIN" | "PLATFORM";
}

export interface PopularReviewQueue {
  count: number;
  /** True when `count` exceeded the page size and rows were cut. */
  truncated: boolean;
  candidates: PopularReviewCandidate[];
}

/** How many creators are waiting for a decision. Drives the admin badge. */
export function countPopularReviewQueue(): Promise<number> {
  return prisma.publicCreator.count({ where: POPULAR_REVIEW_QUEUE_WHERE });
}

/**
 * The queue itself, most-viral first — the owner's attention is worth most on
 * the biggest account, and "22 videos / 73,068 top views" is the second thing
 * he reads after the handle.
 *
 * Rows with a placeholder handle sort LAST regardless of views: they cannot be
 * recognised, so they must not sit at the top of a queue whose whole workflow
 * is recognition. (Sorted in JS after the query — the ordering depends on a
 * string prefix Prisma cannot order by, and the result set is capped at
 * POPULAR_REVIEW_PAGE_SIZE rows.)
 */
export async function listPopularReviewQueue(): Promise<PopularReviewQueue> {
  const [count, rows] = await Promise.all([
    countPopularReviewQueue(),
    prisma.publicCreator.findMany({
      where: POPULAR_REVIEW_QUEUE_WHERE,
      orderBy: [{ maxVideoViews: "desc" }, { username: "asc" }],
      take: POPULAR_REVIEW_PAGE_SIZE,
      select: {
        id: true,
        platform: true,
        username: true,
        displayName: true,
        profilePicUrl: true,
        followerCount: true,
        maxVideoViews: true,
        lastScrapedAt: true,
        source: true,
        _count: { select: { videos: true } },
      },
    }),
  ]);

  const candidates: PopularReviewCandidate[] = rows.map((c) => ({
    id: c.id,
    // Safe narrow — the scrape pipeline never creates FACEBOOK PublicCreator
    // rows (see listPopularCreators for the same note).
    platform: c.platform as PopularReviewCandidate["platform"],
    username: c.username,
    displayName: c.displayName,
    profilePicUrl: c.profilePicUrl,
    followerCount: c.followerCount,
    maxVideoViews: c.maxVideoViews,
    videoCount: c._count.videos,
    lastScrapedAt: c.lastScrapedAt,
    profileUrl: publicProfileUrl(c.platform, c.username),
    placeholderHandle: isPlaceholderUsername(c.username),
    source: c.source as PopularReviewCandidate["source"],
  }));

  candidates.sort((a, b) => {
    if (a.placeholderHandle !== b.placeholderHandle) {
      return a.placeholderHandle ? 1 : -1;
    }
    return 0;
  });

  return { count, truncated: count > candidates.length, candidates };
}
