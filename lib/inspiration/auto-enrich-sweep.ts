/**
 * Stray-creator enrichment sweep — the self-healing half of FINDING 1's fix
 * (post-#1103 repair).
 *
 * ## The gap this closes
 *
 * `lib/posts/reference-from-url.ts` enqueues phase-2 enrichment for a pasted
 * reference exactly ONCE, at paste time (`enqueueAutoEnrich`, best-effort,
 * <=1s). If that single enqueue is lost — an ASR budget deferral, a
 * transient Groq/OpenAI error, a Redis outage tripping
 * `AUTO_ENRICH_ENQUEUE_TIMEOUT_MS`, or a worker restart mid-batch — nothing
 * else was ever going to re-reach the row:
 *
 *   - `worker/popular-creator-enrich.ts`'s recurring 15-minute poll (the
 *     no-`videoIds` branch) is scoped to `isPopular = true OR
 *     campaign-linked` creators, and pasted references are DELIBERATELY
 *     under a synthetic, never-popular, never-campaign-linked creator (see
 *     `lib/posts/reference-from-url.ts`'s pollution-guard doc) — so a stray
 *     row structurally can never match that scope.
 *   - Re-pasting the same URL does NOT help either: `findExistingReference`
 *     hits on the existing row and returns before `enqueueAutoEnrich` is
 *     ever reached again.
 *   - `scripts/backfill-auto-enrich.ts` covers exactly this population, but
 *     is a human-run CLI script wired into no worker, cron, or queue — "the
 *     next producer run picks it up" was false for this row unless someone
 *     manually ran it.
 *
 * ## The fix
 *
 * A LOW-FREQUENCY (see `STRAY_SWEEP_INTERVAL_MS`) repeatable tick —
 * registered from `worker/popular-creator-enrich.ts`, alongside its existing
 * 15-minute repeatable poll — that runs exactly the same selection
 * (`pendingEnrichmentWhere(straysOnly=true, now)`, already unit-tested by
 * `auto-enrich-backfill.test.ts` and used by the manual backfill script) and
 * the same enqueue path (`enqueueAutoEnrich`, chunked by platform) the manual
 * script used, but automatically and without a human. This makes the
 * safety-net comments in `auto-enrich.ts` / `reference-from-url.ts`
 * (corrected alongside this fix) actually true.
 *
 * ## Why this can't multiply metered spend / can't break once-per-video
 *
 * This module does not touch the enrich worker's guards at all — it only
 * decides WHICH already-owed rows to enqueue, via the exact same
 * `videoIds`-branch code path a paste or the manual backfill already used.
 * That branch's WHERE clause (`enrichedAt IS NULL AND unEnrichable = false`
 * + the claim sentinel + `asrDeferredUntil`) is untouched by this file and
 * is what actually enforces once-per-video — see
 * `worker/popular-creator-enrich.ts`. On top of that:
 *
 *   - `enqueueAutoEnrich`'s jobId is `<prefix>-<UTC date>-<hash(sorted
 *     ids)>` (see `auto-enrich-policy.ts` "Rule 3"), so re-sweeping the same
 *     un-finished backlog within the same UTC day collapses to the SAME
 *     BullMQ job — no duplicate enqueue, no request storm.
 *   - The selector itself excludes anything already `enrichedAt` non-null,
 *     `unEnrichable`, still `asrDeferredUntil`-parked, or off the
 *     `isEnrichablePlatform` gate (YouTube/Facebook), so a completed row
 *     naturally drops out of the NEXT tick's query — nothing is ever
 *     re-enrolled once resolved.
 *
 * The only genuinely metered step anywhere downstream is Groq ASR, already
 * capped by the shared daily budget (`lib/inspiration/asr-budget.ts`) — this
 * sweep adds zero provider calls of its own; it is one bounded `findMany`
 * plus one Redis `add()` per platform per tick.
 *
 * Deliberately scoped to STRAYS ONLY (`straysOnly: true`): popular /
 * campaign-linked creators are already reachable every 15 minutes via the
 * default poll, so re-discovering them here would just be redundant DB
 * scanning for rows the other poll already owns.
 */
import { prisma } from "@/lib/prisma";
import { enqueueAutoEnrich } from "@/lib/inspiration/auto-enrich";
import { pendingEnrichmentWhere } from "@/lib/inspiration/auto-enrich-backfill";

/**
 * Rows scanned per tick. Bounds DB cost per sweep — the population this
 * targets (strays: pasted references + rotation-discovered stray creators)
 * is a slow-growing backlog, not an unbounded stream, so a single bounded
 * page per tick drains it within a handful of ticks and then settles to
 * "a few new pastes since last tick" in steady state.
 */
export const STRAY_SWEEP_BATCH_LIMIT = 500;

export interface StraySweepResult {
  /** Rows the sweep's query matched this tick (bounded by the limit above). */
  scanned: number;
  /** Rows successfully handed to `enqueueAutoEnrich` (Redis accepted). */
  enqueued: number;
  /** Rows the enqueue rejected or timed out for — picked up next tick. */
  notEnqueued: number;
}

/**
 * Find un-enriched STRAY `PublicCreatorVideo` rows (via
 * {@link pendingEnrichmentWhere}, same selector the manual backfill script
 * uses) and enqueue phase-2 enrichment for them, chunked by platform so a
 * mixed-platform page never has to be waved through `enqueueAutoEnrich`
 * unchecked (each platform is validated against `isEnrichablePlatform`
 * independently).
 *
 * Safe to call repeatedly / concurrently: every guarantee (once-per-video,
 * platform gate, idempotent jobId) is enforced downstream by
 * `enqueueAutoEnrich` / the enrich worker's claim query, not by this
 * function — this function only decides which ids to pass in.
 */
export async function sweepStrayEnrichment(
  now: Date = new Date(),
  logPrefix = "[auto-enrich-sweep]",
): Promise<StraySweepResult> {
  const where = pendingEnrichmentWhere(/* straysOnly */ true, now);

  const rows = await prisma.publicCreatorVideo.findMany({
    where,
    orderBy: { id: "asc" },
    take: STRAY_SWEEP_BATCH_LIMIT,
    select: { id: true, creator: { select: { platform: true } } },
  });

  if (rows.length === 0) {
    return { scanned: 0, enqueued: 0, notEnqueued: 0 };
  }

  // One enqueue per platform: enqueueAutoEnrich (via planAutoEnrich) is
  // gated on a single `platform` value, so a mixed-platform page must be
  // split rather than waved through with one platform label.
  const byPlatform = new Map<string, string[]>();
  for (const r of rows) {
    const platform = r.creator?.platform ?? "UNKNOWN";
    const bucket = byPlatform.get(platform) ?? [];
    bucket.push(r.id);
    byPlatform.set(platform, bucket);
  }

  let enqueued = 0;
  let notEnqueued = 0;
  for (const [platform, videoIds] of byPlatform) {
    const res = await enqueueAutoEnrich({
      jobName: "stray-sweep-enrich",
      logPrefix,
      jobIdPrefix: `stray-sweep-${platform}`,
      platform,
      videoIds,
    });
    if (res.enqueued) {
      enqueued += videoIds.length;
    } else {
      notEnqueued += videoIds.length;
      console.warn(
        `${logPrefix} NOT enqueued (${videoIds.length} ${platform} stray video(s)): ` +
          `${res.decision.enqueue ? (res.enqueueError ?? "unknown") : res.decision.reason} — will retry next sweep`,
      );
    }
  }

  return { scanned: rows.length, enqueued, notEnqueued };
}
