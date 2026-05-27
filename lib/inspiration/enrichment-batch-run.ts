/**
 * Enrichment Batch Run tracking — post-mortem #8 codex revision.
 *
 * One row per daily enrichment batch keyed by `YYYY-MM-DD` UTC date string.
 * Tracks expected vs completed/terminal video enrichments so the
 * format-discovery worker can fire EXACTLY when every enrichment has
 * resolved one way or another.
 *
 * Why a batch table beats BullMQ `drained` (codex revision)
 * ─────────────────────────────────────────────────────────
 * BullMQ's `drained` event fires when the WAITING queue is empty — it does
 * NOT account for ACTIVE jobs still in flight, and on multi-replica setups
 * one replica can see `drained` while another is still processing. That
 * means listening for `drained` to fire format-discovery would trigger it
 * too early at least some of the time.
 *
 * The batch-run pattern: register the expected work upfront, mark each
 * resolution (success or terminal failure), and trigger only when
 * `completed + terminal >= expected` via a SINGLE atomic flip
 * `formatDiscoveryTriggered: false → true`. Even under concurrent worker
 * replicas resolving their last jobs simultaneously, only one UPDATE whose
 * WHERE `false` matches wins — exactly-once delivery.
 *
 * Helpers
 * ───────
 *   - `todayDateKey()`                — canonical YYYY-MM-DD UTC string
 *   - `upsertEnrichmentBatch()`       — daily-sync worker calls this with
 *                                        the new video IDs BEFORE enqueueing
 *                                        enrich jobs
 *   - `markVideoCompleted()`          — enrich worker on each success
 *   - `markVideoTerminal()`           — enrich worker on un-recoverable failure
 *   - `tryTriggerFormatDiscovery()`   — enrich worker after each resolution;
 *                                        returns true iff THIS call won the
 *                                        atomic flip (caller should enqueue
 *                                        the format-discover job)
 *
 * All helpers are pure I/O against Prisma + safe to call from any worker
 * replica concurrently.
 */
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";

/**
 * Canonical date key for the EnrichmentBatchRun row. UTC so daily-sync ticks
 * across timezone changes land on the same row.
 */
export function todayDateKey(now: Date = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Coerce a JSON Prisma value back to a `string[]`. Returns `[]` on garbage. */
function asStringArray(value: Prisma.JsonValue): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string");
}

/**
 * Upsert today's batch row with the new video IDs APPENDED to
 * `expectedVideoIds`. Called by the daily-sync worker BEFORE enqueuing the
 * enrich jobs.
 *
 * Idempotent: passing the same IDs twice (e.g. an admin manual retry) is a
 * no-op for the ID set thanks to the de-dup. Multiple ticks in the same day
 * (e.g. cron at 03:00 + admin trigger at 14:00) merge their IDs into the
 * same row.
 */
export async function upsertEnrichmentBatch(
  newVideoIds: string[],
  now: Date = new Date(),
): Promise<{ date: string; expectedCount: number }> {
  const date = todayDateKey(now);
  if (newVideoIds.length === 0) {
    // Still ensure the row exists so the enrich worker can find it later.
    const existing = await prisma.enrichmentBatchRun.findUnique({
      where: { date },
      select: { expectedVideoIds: true },
    });
    if (existing) {
      return { date, expectedCount: asStringArray(existing.expectedVideoIds).length };
    }
    const created = await prisma.enrichmentBatchRun.create({
      data: { date, expectedVideoIds: [] },
      select: { expectedVideoIds: true },
    });
    return { date, expectedCount: asStringArray(created.expectedVideoIds).length };
  }

  // Read-modify-write loop — small contention window (the daily-sync worker
  // is serial), so a transaction is enough to avoid the race with another
  // upsert running in parallel.
  return prisma.$transaction(async (tx) => {
    const existing = await tx.enrichmentBatchRun.findUnique({
      where: { date },
      select: { expectedVideoIds: true },
    });
    if (!existing) {
      const created = await tx.enrichmentBatchRun.create({
        data: { date, expectedVideoIds: Array.from(new Set(newVideoIds)) },
        select: { expectedVideoIds: true },
      });
      return {
        date,
        expectedCount: asStringArray(created.expectedVideoIds).length,
      };
    }
    const merged = new Set<string>([
      ...asStringArray(existing.expectedVideoIds),
      ...newVideoIds,
    ]);
    const updated = await tx.enrichmentBatchRun.update({
      where: { date },
      data: { expectedVideoIds: Array.from(merged) },
      select: { expectedVideoIds: true },
    });
    return {
      date,
      expectedCount: asStringArray(updated.expectedVideoIds).length,
    };
  });
}

/**
 * Append a successfully-enriched video ID to today's batch's
 * `completedVideoIds`. Idempotent — re-adding the same ID is a no-op
 * thanks to the set dedup.
 */
export async function markVideoCompleted(
  videoId: string,
  now: Date = new Date(),
): Promise<void> {
  await appendToBatchField(videoId, "completedVideoIds", now);
}

/**
 * Append a terminally-failed video ID (un-enrichable, OpenAI quota
 * exhausted, persistent Deepgram failure, etc.) to today's batch's
 * `terminalVideoIds`. Counted as "resolved" for the trigger purpose.
 */
export async function markVideoTerminal(
  videoId: string,
  now: Date = new Date(),
): Promise<void> {
  await appendToBatchField(videoId, "terminalVideoIds", now);
}

async function appendToBatchField(
  videoId: string,
  field: "completedVideoIds" | "terminalVideoIds",
  now: Date,
): Promise<void> {
  const date = todayDateKey(now);
  // Best-effort: if there's no row yet (e.g. the enrich worker picked up a
  // straggler from before today's batch row existed), silently skip — the
  // trigger only matters for the active daily batch.
  await prisma.$transaction(async (tx) => {
    const row = await tx.enrichmentBatchRun.findUnique({
      where: { date },
      select: { [field]: true } as { completedVideoIds?: true; terminalVideoIds?: true },
    });
    if (!row) return;
    const existing = asStringArray((row as { [k: string]: Prisma.JsonValue })[field]);
    if (existing.includes(videoId)) return;
    const next = [...existing, videoId];
    await tx.enrichmentBatchRun.update({
      where: { date },
      data: { [field]: next },
    });
  });
}

/**
 * Check whether today's batch is fully resolved and, if so, atomically flip
 * `formatDiscoveryTriggered` from false → true. Returns true iff THIS call
 * won the flip and the caller is responsible for enqueuing the
 * format-discover job.
 *
 * The atomic flip is the exactly-once gate: when two worker replicas resolve
 * their last respective enrichments simultaneously, only one `updateMany`
 * whose `where: { formatDiscoveryTriggered: false }` matches succeeds.
 *
 * Resolution criteria:
 *   `completed.length + terminal.length >= expected.length`
 * (≥, not ==, because the daily-sync worker could call upsert again later
 * with a SMALLER expected set on a malformed retry — we don't want that to
 * un-trigger the chain.)
 */
export async function tryTriggerFormatDiscovery(
  now: Date = new Date(),
): Promise<
  | { triggered: false; reason: "no-batch" }
  | { triggered: false; reason: "incomplete"; expected: number; resolved: number }
  | { triggered: false; reason: "already-triggered" }
  | { triggered: true; date: string; expected: number; resolved: number }
> {
  const date = todayDateKey(now);
  const row = await prisma.enrichmentBatchRun.findUnique({
    where: { date },
    select: {
      expectedVideoIds: true,
      completedVideoIds: true,
      terminalVideoIds: true,
      formatDiscoveryTriggered: true,
    },
  });
  if (!row) return { triggered: false, reason: "no-batch" };

  if (row.formatDiscoveryTriggered) {
    return { triggered: false, reason: "already-triggered" };
  }

  const expected = asStringArray(row.expectedVideoIds);
  const completed = asStringArray(row.completedVideoIds);
  const terminal = asStringArray(row.terminalVideoIds);
  const resolved = completed.length + terminal.length;
  if (expected.length === 0 || resolved < expected.length) {
    return {
      triggered: false,
      reason: "incomplete",
      expected: expected.length,
      resolved,
    };
  }

  // Atomic flip: only the call whose updateMany WHERE matches wins. Other
  // concurrent callers see `count === 0` and bail.
  const flipped = await prisma.enrichmentBatchRun.updateMany({
    where: { date, formatDiscoveryTriggered: false },
    data: { formatDiscoveryTriggered: true, completedAt: now },
  });
  if (flipped.count !== 1) {
    return { triggered: false, reason: "already-triggered" };
  }
  return { triggered: true, date, expected: expected.length, resolved };
}
