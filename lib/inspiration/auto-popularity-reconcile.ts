/**
 * DB-only popularity reconcile pass — zero external API calls.
 *
 * Re-derives, for EVERY PublicCreator row, the two denormalized fields the
 * Popular Creators page depends on:
 *
 *   - `maxVideoViews` ← live MAX(PublicCreatorVideo.viewCount)
 *   - `isPopular`     ← deriveAutoIsPopular(source, username, override flags, views)
 *
 * ─── Why this exists (three independent bugs, one fix) ──────────────────────
 *
 * BUG 1 — external creators never auto-promoted. `deriveAutoIsPopular` used
 * to bail for every `source !== "PLATFORM"` row, so the entire admin-curated
 * "External creators" corpus was exempt from the >=10k view bar. The owner
 * hit this directly: an external creator with a 42,195-view video was absent
 * from Popular Creators. That bail is now gone — but fixing the derivation
 * alone is NOT enough to actually promote anyone, which is the whole reason
 * this module exists. The derivation only ever runs as a side effect of a
 * SCRAPE, and the daily-sync target set
 * (POPULAR_OR_LINKED_SELECTION_WHERE) is `isPopular OR campaign-linked OR
 * PLATFORM+autoActive` — an already-not-popular, not-campaign-linked ADMIN
 * row matches none of those arms. Such a creator is only ever touched by the
 * hourly STRAY_ROTATION_WHERE rotation in worker/refresh-orchestrator-tick.ts,
 * which is capped (SiteSettings.inspirationMaxScrapePerRun) and walks the
 * whole stray pool oldest-first, so promotion would trickle in over days and
 * would burn a paid RapidAPI scrape per creator to discover a fact already
 * sitting in our own database.
 *
 * BUG 2 — `maxVideoViews` drifts stale. worker/popular-creator-metric-refresh.ts
 * re-polls per-video view counts on its own 1,000-calls/day budget and writes
 * `PublicCreatorVideo.viewCount` WITHOUT recomputing the denormalized parent
 * column. A 2026-07-26 production probe found 58 of 309 creators-with-videos
 * disagreeing with a live MAX(viewCount) — every single one UNDERSTATED (view
 * counts only climb), and 34 of them stored under the 10k bar while their live
 * max was already over it. That drift corrupts BOTH the "most viral" sort on
 * listPopularCreators AND the promotion decision itself.
 *
 * BUG 3 — `ref:` placeholder stubs auto-promoted. Fixing BUG 1 (source no
 * longer gates the bar) had a side effect nobody intended: a manual-reference
 * paste (lib/posts/reference-from-url.ts) find-or-creates a synthetic
 * `ref:<platform>:<id>` PublicCreator to isolate the pasted video, defaulting
 * to `source: ADMIN`. That row is exactly one real, possibly-high-view video
 * away from clearing the >=10k bar — and once BUG 1's fix went in, ADMIN rows
 * stopped being exempt. A 2026-07-26 production probe found 33 of 44 such
 * stubs already `isPopular: true`, ~20% of the Popular Creators surface,
 * rendering as a broken profile link (no real handle to send a viewer to).
 * Fixed at the source: `deriveAutoIsPopular` now returns `false` for any
 * `isPlaceholderHandle(username)` row BEFORE every other rung, including
 * `promotedByAdmin` — see that function's PRECEDENCE doc. This pass is what
 * actually APPLIES that fix to the 33 rows already sitting `isPopular: true`
 * in production: the very next reconcile tick demotes them with zero extra
 * API calls, the same self-heal mechanism BUG 1/2 rely on.
 *
 * Both BUG 1 and BUG 2 are the same shape of problem — a derived column that
 * only refreshes when something expensive happens — so both get the same
 * fix: a cheap, idempotent, whole-corpus sweep that reads what we already
 * know. BUG 3 rides the same sweep for free once its rung exists in the
 * shared derivation.
 *
 * ─── Cost ──────────────────────────────────────────────────────────────────
 *
 * Two SELECTs (one groupBy over PublicCreatorVideo, one findMany over
 * PublicCreator) plus one UPDATE per row that actually changed. Zero network
 * calls to any provider. At production scale on 2026-07-26 that is ~630
 * creator rows and ~309 groups; after the first converging run, steady-state
 * writes are only the creators whose metrics genuinely moved that day.
 */
import { prisma } from "@/lib/prisma";
import { deriveAutoIsPopular } from "@/lib/inspiration/popular-view-threshold";

export interface AutoPopularityReconcileResult {
  /** Creator rows examined. */
  scanned: number;
  /** Rows whose `maxVideoViews` disagreed with the live MAX and were rewritten. */
  viewsCorrected: number;
  /** Rows flipped isPopular false → true. */
  promoted: number;
  /** Rows flipped isPopular true → false. */
  demoted: number;
  /** Rows written (union of the above — a row can correct views AND flip). */
  updated: number;
}

/**
 * Run one reconcile pass.
 *
 * Idempotent: a second immediate run writes nothing, because every row now
 * agrees with its own derivation. Safe to run concurrently with a scrape —
 * both compute the same value from the same source of truth, so the loser of
 * a race writes an identical result.
 *
 * NOT best-effort internally: a failure propagates so the caller decides. The
 * daily-sync tick wraps it in a try/catch (a reconcile hiccup must never
 * block the scrape tick that follows), while a test or admin one-shot can see
 * the real error.
 */
export async function reconcileAutoPopularity(): Promise<AutoPopularityReconcileResult> {
  // Live MAX(viewCount) per creator, in ONE groupBy. Creators with zero video
  // rows are simply absent from this result and fall through to 0 below —
  // which is correct (`maxVideoViews` defaults to 0 and a creator with no
  // videos cannot clear the bar).
  //
  // No `where` on retiredAt: a creator's ALL-TIME best video is what "gotten a
  // video over 10,000 views" means, matching recomputeAutoPopularity's own
  // unfiltered aggregate. A soft-retired row still counts.
  const grouped = await prisma.publicCreatorVideo.groupBy({
    by: ["creatorId"],
    _max: { viewCount: true },
  });
  const liveMaxByCreator = new Map<string, number>(
    grouped.map((g) => [g.creatorId, g._max.viewCount ?? 0]),
  );

  const creators = await prisma.publicCreator.findMany({
    select: {
      id: true,
      username: true,
      source: true,
      isPopular: true,
      promotedByAdmin: true,
      excludedByAdmin: true,
      autoActive: true,
      maxVideoViews: true,
    },
  });

  const result: AutoPopularityReconcileResult = {
    scanned: creators.length,
    viewsCorrected: 0,
    promoted: 0,
    demoted: 0,
    updated: 0,
  };

  for (const c of creators) {
    const maxVideoViews = liveMaxByCreator.get(c.id) ?? 0;
    const isPopular = deriveAutoIsPopular({
      source: c.source,
      username: c.username,
      promotedByAdmin: c.promotedByAdmin,
      excludedByAdmin: c.excludedByAdmin,
      autoActive: c.autoActive,
      maxVideoViews,
    });

    const viewsChanged = maxVideoViews !== c.maxVideoViews;
    const popularChanged = isPopular !== c.isPopular;
    if (!viewsChanged && !popularChanged) continue;

    // Write ONLY the two derived columns. Notably NOT popularNicheId: an
    // auto-promoted creator gets no niche, exactly like today's PLATFORM
    // auto-promotion path, so it surfaces under the "All" niche filter and
    // under a specific niche only if an admin had already assigned one.
    await prisma.publicCreator.update({
      where: { id: c.id },
      data: { maxVideoViews, isPopular },
    });

    result.updated += 1;
    if (viewsChanged) result.viewsCorrected += 1;
    if (popularChanged) {
      if (isPopular) result.promoted += 1;
      else result.demoted += 1;
    }
  }

  return result;
}
