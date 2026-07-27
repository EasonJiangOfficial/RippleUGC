/**
 * DB-only popularity reconcile pass — zero external API calls.
 *
 * Re-derives, for EVERY PublicCreator row, the two denormalized fields the
 * Popular Creators page depends on:
 *
 *   - `maxVideoViews` ← live MAX(PublicCreatorVideo.viewCount)
 *   - `isPopular`     ← deriveAutoIsPopular(source, override flags)
 *
 * ─── Why this exists ────────────────────────────────────────────────────────
 *
 * `maxVideoViews` drifts stale. worker/popular-creator-metric-refresh.ts
 * re-polls per-video view counts on its own 1,000-calls/day budget and writes
 * `PublicCreatorVideo.viewCount` WITHOUT recomputing the denormalized parent
 * column. A 2026-07-26 production probe found 58 of 309 creators-with-videos
 * disagreeing with a live MAX(viewCount) — every single one UNDERSTATED (view
 * counts only climb), and 34 of them stored under the 10k bar while their live
 * max was already over it. That drift corrupts the "most viral" sort on
 * listPopularCreators AND — since 2026-07-26 — the REVIEW QUEUE, whose
 * predicate is `maxVideoViews >= POPULAR_VIEW_THRESHOLD`: an understated
 * column means a creator the owner should be asked about never surfaces.
 *
 * The fix is a cheap, idempotent, whole-corpus sweep that reads what we
 * already know, rather than paying for a scrape to rediscover it.
 *
 * ─── What this pass no longer does ─────────────────────────────────────────
 *
 * It used to PROMOTE. Until 2026-07-26 `deriveAutoIsPopular` returned true for
 * any row over the 10k view bar, and this sweep was the mechanism that
 * actually applied that to the whole corpus. The owner reversed the ruling
 * ("dont auto put creators with over 10k views per vid as a popular creator,
 * notify me in admin page and I manually get to reject or approve them"), so
 * the derivation now reads `promotedByAdmin` and nothing else. This pass
 * therefore promotes nobody — but it is MORE load-bearing than before, not
 * less: it is what keeps the review queue's input column honest, and it is
 * what enforces a demotion/removal across the corpus without a scrape.
 *
 * The `promoted` / `demoted` counters below still exist and still mean
 * "isPopular flipped", they just can no longer flip on view count alone.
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
      promotedByAdmin: c.promotedByAdmin,
      excludedByAdmin: c.excludedByAdmin,
      autoActive: c.autoActive,
      maxVideoViews,
    });

    const viewsChanged = maxVideoViews !== c.maxVideoViews;
    const popularChanged = isPopular !== c.isPopular;
    if (!viewsChanged && !popularChanged) continue;

    // Write ONLY the two derived columns. Notably NOT popularNicheId or
    // popularCampaignId: those are curation state an admin owns, and a
    // whole-corpus sweep must never clear or invent them.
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
