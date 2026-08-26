/**
 * Top-video picker for account-driven portfolio example videos.
 *
 * PURE module — no prisma, no server-only imports. It is shared by:
 *   - the public live endpoint (`app/api/portfolio/live/[publicId]`),
 *   - the form's preview route (`app/api/portfolio/connected/top-videos`),
 *   - the worker's brief build (`worker/portfolio.ts` → `lib/portfolio/brief.ts`),
 * so the deployed site's build-time snapshot and its client-side hydration
 * are guaranteed to agree on what "the top videos" means.
 *
 * ── The pick, documented ────────────────────────────────────────────────────
 *
 * 1. ELIGIBILITY — a candidate post must be:
 *      - Instagram or TikTok (the only platforms the feature covers),
 *      - viewCount > 0 (a zero-view tile is anti-proof),
 *      - thumbnail present (the tile cannot render without one),
 *      - not marked irrelevant by a brand (`markedIrrelevantAt` honored —
 *        the brand has disowned the post; it must not headline a portfolio).
 *
 * 2. DEDUP (per UnifiedVideo) — the same clip posted to IG + TikTok (or to
 *    several accounts) is ONE piece of work. Posts are grouped by their
 *    UnifiedVideo group id (posts with no group are their own singleton),
 *    and each group is represented by its single highest-viewed post —
 *    that post's platform, thumbnail and verbatim view count are shown.
 *    Views are NOT summed across the group: the tile says "this post got
 *    X views", which is honest and matches what a brand can verify.
 *    Ties: newer `postedAt` wins, then lexicographic post id (determinism).
 *
 * 3. FAIR BRAND SPREAD — representatives are bucketed by brand (the brand
 *    behind the post's campaign; posts on creator-only / detached campaigns
 *    fall into one "organic" bucket). Buckets are ordered by their best
 *    video's views (desc) and picked ROUND-ROBIN: every brand gets its #1
 *    video before any brand gets its #2, and so on until `max` (8) picks.
 *    A creator working with 4 brands therefore always shows ≥1 video per
 *    brand (when available) instead of one viral brand crowding out the
 *    rest — while a single-brand creator still just gets their top 8.
 *
 * 4. DISPLAY ORDER — the final picks are re-sorted by views desc, so the
 *    grid reads top-down as "best first" even though selection was
 *    round-robin.
 */

export const LIVE_EXAMPLES_MAX = 8;

export type LiveExamplePlatform = "INSTAGRAM" | "TIKTOK";

/** A candidate post, already brand-attributed by the DB layer. */
export interface LiveExampleCandidate {
  /** PlatformPost row id — stable hydration key on the deployed site. */
  postId: string;
  platform: string;
  viewCount: number;
  thumbnailUrl: string | null;
  caption: string | null;
  postedAt: Date | string;
  /** Brand disowned the post — never showcase it. */
  markedIrrelevant: boolean;
  /** UnifiedVideo group id, or null when the post is ungrouped. */
  unifiedVideoId: string | null;
  /** Stable brand grouping key (brand user id), or null for organic posts. */
  brandKey: string | null;
  /** Brand display name, or null for organic posts. */
  brandName: string | null;
}

/** One picked tile — the money-free shape both snapshot + endpoint serve. */
export interface LiveExamplePick {
  postId: string;
  platform: LiveExamplePlatform;
  views: number;
  /** Compact display string, e.g. "1.2M" / "880K" / "950". */
  viewsDisplay: string;
  thumbnailUrl: string;
  caption: string | null;
  postedAt: string;
  brand: string | null;
}

/** Compact "1.2M" / "880K" / "950" formatting for synced view counts. */
export function formatViewsDisplay(views: number): string {
  const fmt = (value: number, suffix: string): string =>
    `${value.toFixed(1).replace(/\.0$/, "")}${suffix}`;
  // Thresholds sit at the ROUNDING boundary, not the raw divisor: picking the
  // unit off `views >= div` and rounding afterwards printed "1000K" for
  // 999,950. Same rule as formatCompactCount (lib/format-views.ts); the ladder
  // stays local because `fmt` strips a trailing ".0" ("1M", not "1.0M").
  if (views >= 1_000_000_000 * 0.99995) return fmt(views / 1_000_000_000, "B");
  if (views >= 1_000_000 * 0.99995) return fmt(views / 1_000_000, "M");
  if (views >= 1_000 * 0.99995) return fmt(views / 1_000, "K");
  return `${views}`;
}

/**
 * Build the public live-data URL for a portfolio's saved selection.
 * Kept here (pure module) so the brief builder, the route and tests all
 * pin the exact same shape.
 */
export function buildLiveExamplesUrl(
  publicId: string,
  baseUrl: string = process.env.NEXTAUTH_URL ?? "https://rippleugc.com",
): string {
  const base = baseUrl.replace(/\/+$/, "");
  return `${base}/api/portfolio/live/${encodeURIComponent(publicId)}`;
}

const PLATFORMS: ReadonlySet<string> = new Set(["INSTAGRAM", "TIKTOK"]);

function toTime(value: Date | string): number {
  const t = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(t) ? t : 0;
}

/** views desc → newer postedAt → post id asc. Fully deterministic. */
function byBest(a: LiveExampleCandidate, b: LiveExampleCandidate): number {
  if (b.viewCount !== a.viewCount) return b.viewCount - a.viewCount;
  const dt = toTime(b.postedAt) - toTime(a.postedAt);
  if (dt !== 0) return dt;
  return a.postId < b.postId ? -1 : a.postId > b.postId ? 1 : 0;
}

/**
 * Pick the top-viewed videos across the creator's brands. See the module
 * doc comment for the full, documented rules.
 */
export function pickTopLiveExamples(
  candidates: readonly LiveExampleCandidate[],
  max: number = LIVE_EXAMPLES_MAX,
): LiveExamplePick[] {
  // 1. Eligibility.
  const eligible = candidates.filter(
    (c) =>
      PLATFORMS.has(c.platform) &&
      c.viewCount > 0 &&
      typeof c.thumbnailUrl === "string" &&
      c.thumbnailUrl.length > 0 &&
      !c.markedIrrelevant,
  );

  // 2. Dedup per UnifiedVideo — keep each group's best post.
  const groups = new Map<string, LiveExampleCandidate>();
  for (const c of eligible) {
    const key = c.unifiedVideoId ?? `post:${c.postId}`;
    const current = groups.get(key);
    if (!current || byBest(c, current) < 0) groups.set(key, c);
  }

  // 3. Fair brand spread — bucket by brand, order buckets by best video,
  //    then round-robin.
  const buckets = new Map<string, LiveExampleCandidate[]>();
  for (const rep of groups.values()) {
    const key = rep.brandKey ?? "__organic__";
    const bucket = buckets.get(key) ?? [];
    buckets.set(key, [...bucket, rep]);
  }
  const orderedBuckets = [...buckets.values()]
    .map((list) => list.slice().sort(byBest))
    .sort((a, b) => byBest(a[0], b[0]));

  const picked: LiveExampleCandidate[] = [];
  for (let round = 0; picked.length < max; round += 1) {
    let took = false;
    for (const bucket of orderedBuckets) {
      if (picked.length >= max) break;
      const next = bucket[round];
      if (!next) continue;
      picked.push(next);
      took = true;
    }
    if (!took) break; // every bucket exhausted
  }

  // 4. Display order — best first.
  return picked.sort(byBest).map((c) => ({
    postId: c.postId,
    platform: c.platform as LiveExamplePlatform,
    views: c.viewCount,
    viewsDisplay: formatViewsDisplay(c.viewCount),
    thumbnailUrl: c.thumbnailUrl as string,
    caption: c.caption,
    postedAt: new Date(toTime(c.postedAt)).toISOString(),
    brand: c.brandName,
  }));
}
