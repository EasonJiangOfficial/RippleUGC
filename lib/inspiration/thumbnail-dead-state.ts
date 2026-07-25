/**
 * Dead-thumbnail marking — the owner's actual visible complaint: ~195-200
 * TrendVideo / PublicCreatorVideo / TrendingFormatExampleVideo rows are
 * CONFIRMED dead (Instagram's RapidAPI envelope explicitly reports
 * `status: false`; TikTok's oEmbed endpoint returns HTTP 400) and nothing
 * filters them, so they render forever as blank grey tiles.
 *
 * This module owns the PURE decision (no I/O — {@link decideDeadStateUpdate})
 * of what a row's dead-state should become after one fresh recovery attempt,
 * plus the best-effort DB read/write wrapper ({@link recordRecoveryAttempt})
 * that applies it. Consumers: `scripts/backfill-mirror-thumbnails.ts`, which
 * calls {@link recordRecoveryAttempt} once per row per script run using the
 * classification from `lib/inspiration/heal-thumbnail.ts`'s
 * `classifyInstagramRecoveryAttempt` / `classifyTikTokRecoveryAttempt`.
 *
 * Why a row must NEVER be marked dead from a single attempt (all directly
 * observed this session, not theoretical): transient network failures occur,
 * and a cache-bypassing backfill probe found 2 of 9 TrendingFormatExampleVideo
 * rows gave INCONSISTENT signals across separate runs — "confirmed gone"
 * once, "indeterminate" (transient) another time. {@link decideDeadStateUpdate}
 * requires {@link THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED} CONSECUTIVE
 * confirmed-gone signals — any healed or indeterminate result in between
 * resets the streak to 0 — so neither of those rows can ever be marked dead
 * on the strength of one ambiguous run.
 *
 * "A way back": a row already marked dead un-marks itself (thumbnailDeadAt
 * cleared, confirmed count reset to 0) the moment a LATER attempt actually
 * recovers a thumbnail — Instagram posts are known to come back from
 * "temporarily unavailable".
 */
import { prisma } from "@/lib/prisma";
import type { ThumbnailSource } from "@/lib/inspiration/heal-thumbnail";
import type { RecoveryAttemptOutcome } from "@/lib/inspiration/heal-thumbnail";

/**
 * How many independent, SEPARATELY-RUN recovery attempts must each
 * independently get a confirmed-gone signal before a row is actually marked
 * dead. Deliberately > 1 (a single failure must never be enough) with margin
 * above the bare minimum: the measured false-signal rate this session
 * (2 of 9 sampled rows disagreed across just two observations) means a
 * threshold of 2 would still be fragile to one more coincidental flip;
 * requiring 3 consecutive agreeing signals is confidence any single
 * flaky/coincidental provider response can't manufacture.
 */
export const THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED = 3;

/** The dead-state columns as currently stored on a row, read before deciding. */
export interface DeadStateSnapshot {
  thumbnailDeadAt: Date | null;
  thumbnailDeadReason: string | null;
  thumbnailDeadConfirmedCount: number;
}

/** The dead-state columns to persist after applying one attempt's outcome. */
export interface DeadStateUpdate {
  thumbnailDeadAt: Date | null;
  thumbnailDeadReason: string | null;
  thumbnailDeadConfirmedCount: number;
  /** False when nothing about the row's dead-state actually changes — lets
   *  the caller skip a needless write. */
  changed: boolean;
}

/**
 * PURE decision: given a row's current dead-state and the outcome of ONE
 * fresh, independent recovery attempt, compute the next dead-state. No I/O,
 * no dates read from the system clock except `new Date()` at the moment a
 * row FIRST crosses the confirmation threshold (kept out of the pure
 * signature deliberately — see the `now` param below — so this is fully
 * deterministic and unit-testable without faking global time).
 *
 * Rules:
 *   - "skipped"       → no-op. No attempt was actually made (negative-cache
 *     suppressed); this must not affect the confirmation streak either way.
 *   - "healed"        → the row is (or becomes) provably alive: clear
 *     thumbnailDeadAt/reason and reset the confirmed count to 0.
 *   - "indeterminate" → carries no information about the post; reset the
 *     confirmed count to 0 (breaks any in-progress streak) but do NOT touch
 *     an already-set thumbnailDeadAt — an ambiguous result later must never
 *     undo a row that was already properly confirmed dead.
 *   - "confirmed-gone" → increment the confirmed count by 1. Only once it
 *     reaches {@link THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED} does
 *     thumbnailDeadAt actually get stamped (with `now`, only on the attempt
 *     that FIRST crosses the threshold — an already-dead row keeps its
 *     original thumbnailDeadAt timestamp on later confirmations, but the
 *     reason string is refreshed to the latest evidence).
 */
export function decideDeadStateUpdate(
  current: DeadStateSnapshot,
  outcome: RecoveryAttemptOutcome,
  now: Date = new Date(),
): DeadStateUpdate {
  if (outcome.kind === "skipped") {
    return { ...current, changed: false };
  }

  if (outcome.kind === "healed") {
    const changed =
      current.thumbnailDeadAt !== null ||
      current.thumbnailDeadReason !== null ||
      current.thumbnailDeadConfirmedCount !== 0;
    return {
      thumbnailDeadAt: null,
      thumbnailDeadReason: null,
      thumbnailDeadConfirmedCount: 0,
      changed,
    };
  }

  if (outcome.kind === "indeterminate") {
    const changed = current.thumbnailDeadConfirmedCount !== 0;
    return {
      thumbnailDeadAt: current.thumbnailDeadAt,
      thumbnailDeadReason: current.thumbnailDeadReason,
      thumbnailDeadConfirmedCount: 0,
      changed,
    };
  }

  // outcome.kind === "confirmed-gone"
  const nextCount = current.thumbnailDeadConfirmedCount + 1;
  const crossesThreshold = nextCount >= THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED;
  const alreadyDead = current.thumbnailDeadAt !== null;
  return {
    thumbnailDeadAt: alreadyDead ? current.thumbnailDeadAt : crossesThreshold ? now : null,
    thumbnailDeadReason:
      alreadyDead || crossesThreshold ? outcome.reason : current.thumbnailDeadReason,
    thumbnailDeadConfirmedCount: nextCount,
    changed: true,
  };
}

async function loadDeadStateSnapshot(
  id: string,
  source: ThumbnailSource,
): Promise<DeadStateSnapshot | null> {
  const select = {
    thumbnailDeadAt: true,
    thumbnailDeadReason: true,
    thumbnailDeadConfirmedCount: true,
  } as const;
  try {
    if (source === "TREND_VIDEO") {
      return await prisma.trendVideo.findUnique({ where: { id }, select });
    }
    if (source === "TRENDING_FORMAT_EXAMPLE") {
      return await prisma.trendingFormatExampleVideo.findUnique({
        where: { id },
        select,
      });
    }
    if (source === "PUBLIC_CREATOR_VIDEO") {
      return await prisma.publicCreatorVideo.findUnique({ where: { id }, select });
    }
    // PLATFORM_POST has its own, separate heal core (own-token, connected
    // account) and is out of scope for this dead-state tracker.
    return null;
  } catch {
    return null;
  }
}

async function writeDeadStateUpdate(
  id: string,
  source: ThumbnailSource,
  update: DeadStateUpdate,
): Promise<void> {
  const data = {
    thumbnailDeadAt: update.thumbnailDeadAt,
    thumbnailDeadReason: update.thumbnailDeadReason,
    thumbnailDeadConfirmedCount: update.thumbnailDeadConfirmedCount,
  };
  try {
    if (source === "TREND_VIDEO") {
      await prisma.trendVideo.update({ where: { id }, data }).catch(() => {});
    } else if (source === "TRENDING_FORMAT_EXAMPLE") {
      await prisma.trendingFormatExampleVideo
        .update({ where: { id }, data })
        .catch(() => {});
    } else if (source === "PUBLIC_CREATOR_VIDEO") {
      await prisma.publicCreatorVideo.update({ where: { id }, data }).catch(() => {});
    }
  } catch {
    /* best-effort */
  }
}

/**
 * Apply the outcome of ONE fresh recovery attempt to a row's persisted
 * dead-state. Best-effort (read-then-write, not a single atomic statement —
 * matches this whole subsystem's existing best-effort ethos, e.g.
 * `updateRowThumbnail` in heal-thumbnail.ts): a lost race under concurrent
 * writes might occasionally under/over-count by one, which is immaterial
 * given {@link THUMBNAIL_DEAD_CONFIRMATIONS_REQUIRED}'s safety margin. Never
 * throws — a read/write failure just skips this attempt's bookkeeping,
 * exactly like every other best-effort row write in this pipeline.
 */
export async function recordRecoveryAttempt(
  id: string,
  source: ThumbnailSource,
  outcome: RecoveryAttemptOutcome,
): Promise<void> {
  if (outcome.kind === "skipped") return; // no-op, no I/O needed at all
  try {
    const snapshot = await loadDeadStateSnapshot(id, source);
    if (!snapshot) return;
    const update = decideDeadStateUpdate(snapshot, outcome);
    if (!update.changed) return;
    await writeDeadStateUpdate(id, source, update);
  } catch {
    /* best-effort — never block the caller's batch loop */
  }
}
