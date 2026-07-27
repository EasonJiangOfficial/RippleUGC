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
 * Non-expected completions are NOT this batch's concern (FINDING 2)
 * ───────────────────────────────────────────────────────────────
 * The enrich worker's `videoIds` job branch (`worker/popular-creator-enrich.ts`)
 * — the mechanism strays, pasted references, and backfill/sweep rows are
 * enriched through — calls `markVideoCompleted` / `markVideoTerminal`
 * unconditionally for every claimed row, whether or not that row was ever
 * registered in TODAY's `expectedVideoIds`. Both `appendToBatchField` (write
 * side) and `tryTriggerFormatDiscovery` (read side) therefore only ever count
 * an id that is a member of `expectedVideoIds` — a non-expected completion is
 * silently ignored, never recorded, and never inflates `resolved`. Without
 * this, enough non-expected completions (e.g. draining a large stray backfill)
 * could cross `expected.length` and trip the once-per-day atomic flip while
 * the real batch had barely started.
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
 * `completedVideoIds` — but ONLY when that id is actually a member of
 * today's `expectedVideoIds` (see {@link appendToBatchField}). Idempotent —
 * re-adding the same ID is a no-op thanks to the set dedup.
 */
export async function markVideoCompleted(
  videoId: string,
  now: Date = new Date(),
): Promise<void> {
  await appendToBatchField(videoId, "completedVideoIds", now);
}

/**
 * Append a terminally-failed video ID (un-enrichable, OpenAI quota
 * exhausted, persistent ASR failure, etc.) to today's batch's
 * `terminalVideoIds` — subject to the same expected-membership guard as
 * {@link markVideoCompleted}. Counted as "resolved" for the trigger purpose.
 */
export async function markVideoTerminal(
  videoId: string,
  now: Date = new Date(),
): Promise<void> {
  await appendToBatchField(videoId, "terminalVideoIds", now);
}

/**
 * FINDING 2 fix (write side): `enrichClaimedVideo` calls `markVideoCompleted`
 * / `markVideoTerminal` unconditionally for EVERY claimed row, including rows
 * claimed through the explicit-`videoIds` branch — which is exactly how
 * stray/paste/backfill/sweep rows get enriched (see auto-enrich-sweep.ts and
 * reference-from-url.ts). Those rows are almost never part of TODAY's
 * `EnrichmentBatchRun` (they were not registered by `upsertEnrichmentBatch`),
 * so recording them here would let enough stray completions accumulate to
 * cross `expectedVideoIds.length` and trip `tryTriggerFormatDiscovery`'s
 * atomic flip while the real batch had barely started — corrupting
 * format-discovery's input corpus and burning the once-per-day trigger so the
 * legitimate completion can never re-fire it. It would also let
 * `completedVideoIds`/`terminalVideoIds` grow unboundedly across a large
 * stray backfill, even though only the videos in `expectedVideoIds` are ever
 * relevant to this row.
 *
 * Fix: only ever record an id that is ALREADY a member of `expectedVideoIds`.
 * A completion/terminal event for a video that today's batch never expected
 * (or hasn't been registered yet — ordering doesn't matter, membership is
 * what's checked) is silently ignored here, mirroring the existing
 * "no row yet" no-op below — the ledger only ever tracks the videos IT
 * registered. See `tryTriggerFormatDiscovery` for the read-side half of this
 * fix (defense in depth against any legacy/out-of-band data).
 */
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
      select: {
        expectedVideoIds: true,
        [field]: true,
      } as { expectedVideoIds: true } & {
        completedVideoIds?: true;
        terminalVideoIds?: true;
      },
    });
    if (!row) return;
    // Membership guard (FINDING 2) — a video this batch never expected
    // (a stray/paste/backfill/sweep completion) is not this batch's concern.
    const expected = asStringArray(row.expectedVideoIds);
    if (!expected.includes(videoId)) return;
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
 *   `resolved >= expected.length`, where `resolved` is the count of
 *   `expectedVideoIds` members that appear in EITHER `completedVideoIds` OR
 *   `terminalVideoIds`
 * (≥, not ==, because the daily-sync worker could call upsert again later
 * with a SMALLER expected set on a malformed retry — we don't want that to
 * un-trigger the chain.)
 *
 * FINDING 2 fix (read side): `resolved` is intersected against `expected`
 * rather than being the raw `completed.length + terminal.length`. A
 * stray/paste/backfill/sweep row that completes through the explicit-
 * `videoIds` enrich branch is claimed and enriched same as any other row, but
 * it is not necessarily part of TODAY's registered batch — counting it here
 * would let non-expected completions trip the atomic flip while the real
 * batch is still in flight (reproduced: expected = [e1,e2,e3] all unresolved,
 * completed = [stray-a, stray-b, stray-c] used to report `triggered: true`).
 * `appendToBatchField` (the write side) now refuses to record a non-expected
 * id in the first place, so this intersection is normally a no-op — it is
 * kept as a second, independent guard directly at the computation the
 * verifier named, so this function is correct even against stale/legacy rows
 * written before that write-side fix existed.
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
  // Intersect against `expected` — see the FINDING 2 doc note above. A
  // completed/terminal id that is NOT in expected (a stray/paste/backfill/
  // sweep row) must not count toward this batch's resolution.
  const expectedSet = new Set(expected);
  const resolvedCompleted = completed.filter((id) => expectedSet.has(id));
  const resolvedTerminal = terminal.filter((id) => expectedSet.has(id));
  const resolved = resolvedCompleted.length + resolvedTerminal.length;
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
