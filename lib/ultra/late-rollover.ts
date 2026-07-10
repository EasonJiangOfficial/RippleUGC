/**
 * lib/ultra/late-rollover.ts — Ultra LATE rollover + admin backlog alert (Inc 5b).
 *
 * An unfilmed Ultra script row (a `ultraScriptDroppedAt` planner row with no
 * footage attached — `videoId = null`) whose scheduled film day has ENDED in the
 * assigned VA's timezone becomes LATE:
 *   (a) MARK  — flip `isLate = true` (a batch updateMany, no read-then-write).
 *   (b) DEFICIT — the script-drop deficit count already EXCLUDES `isLate = true`
 *       (see lib/ultra/script-drop.ts) so yesterday's misses never consume
 *       today's quota.
 *   (c) FILL   — a LATE row still fills when footage arrives (the Drive READY
 *       attach path matches it and re-slots at VA approval; `isLate` is left as
 *       historical provenance). No change needed here.
 *   (d) ALERT  — a per-creator admin backlog alert fires at ≥3 LATE-unfilmed
 *       rows, fingerprint-deduped across the 5-min sweep.
 *
 * PRISMA READS/WRITES ONLY — safe to import into the Next.js app AND the worker
 * (never the reverse: this file must not import worker code).
 */

import { prisma } from "@/lib/prisma";
import { recordAlert, resolveAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import {
  addCalendarDays,
  instantToLocal,
  localMinToUtc,
} from "@/lib/va/schedule";
import { DEFAULT_VA_TIMEZONE } from "@/lib/drive/va-working-hours";

/** Statuses a still-open (unfilmed) script row can be in while awaiting footage. */
const OPEN_SCRIPT_STATUS = "SCHEDULED" as const;

/** Fire the admin backlog alert once a creator hits this many LATE-unfilmed rows. */
export const LATE_BACKLOG_ALERT_THRESHOLD = 3;

export interface UltraLateRolloverSummary {
  /** Candidate unfilmed rows inspected this tick. */
  readonly inspected: number;
  /** Rows newly flipped to isLate this tick. */
  readonly markedLate: number;
  /** Distinct creators whose backlog crossed the threshold (alerts fired). */
  readonly alertsFired: number;
}

/**
 * The VA-tz end-of-day boundary (UTC instant) for a row's scheduled film day.
 * A row is LATE once `now >= endOfLocalDay(scheduledAt)`. Pure + exported so the
 * DST off-by-one is unit-testable without a DB.
 */
export function endOfLocalDayUtc(scheduledAt: Date, timezone: string): Date {
  const { cal } = instantToLocal(scheduledAt, timezone);
  const nextDay = addCalendarDays(cal, 1);
  try {
    return localMinToUtc(nextDay, 0, timezone);
  } catch {
    // Next-day midnight is a spring-forward gap (extremely rare) — 01:00 local.
    return localMinToUtc(nextDay, 60, timezone);
  }
}

/** Whether an unfilmed row's scheduled film day has ended in the VA timezone. */
export function isRowLate(
  scheduledAt: Date,
  now: Date,
  timezone: string,
): boolean {
  return now.getTime() >= endOfLocalDayUtc(scheduledAt, timezone).getTime();
}

/** Human age of the oldest backlog item (e.g. "3d", "5h", "12m"). */
export function formatAge(ms: number): string {
  const mins = Math.max(0, Math.floor(ms / 60_000));
  if (mins >= 1440) return `${Math.floor(mins / 1440)}d`;
  if (mins >= 60) return `${Math.floor(mins / 60)}h`;
  return `${mins}m`;
}

interface CandidateRow {
  readonly id: string;
  readonly userId: string;
  readonly scheduledAt: Date;
}

/** Resolve each creator's VA timezone (VaProfile.timezone), defaulting when absent. */
async function resolveCreatorTimezones(
  creatorIds: readonly string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (creatorIds.length === 0) return out;

  const assignments = await prisma.vaAssignment.findMany({
    where: { creatorUserId: { in: [...creatorIds] } },
    select: { creatorUserId: true, vaUserId: true },
  });
  const vaByCreator = new Map(
    assignments.map((a) => [a.creatorUserId, a.vaUserId]),
  );
  const vaUserIds = [...new Set(assignments.map((a) => a.vaUserId))];

  const profiles =
    vaUserIds.length > 0
      ? await prisma.vaProfile.findMany({
          where: { vaUserId: { in: vaUserIds } },
          select: { vaUserId: true, timezone: true },
        })
      : [];
  const tzByVa = new Map(profiles.map((p) => [p.vaUserId, p.timezone]));

  for (const creatorId of creatorIds) {
    const vaUserId = vaByCreator.get(creatorId);
    const tz = (vaUserId && tzByVa.get(vaUserId)) || DEFAULT_VA_TIMEZONE;
    out.set(creatorId, tz);
  }
  return out;
}

/**
 * (a) Mark unfilmed Ultra script rows LATE once their VA-tz film day has ended,
 * then (d) fire a per-creator admin backlog alert at ≥3 LATE-unfilmed rows.
 *
 * Idempotent + safe to run every few minutes: only `isLate = false` rows are
 * marked, and the alert dedupes on the (source, code, user, creatorId)
 * fingerprint so repeat ticks bump occurrenceCount instead of spamming.
 */
export async function runUltraLateRollover(
  now: Date = new Date(),
): Promise<UltraLateRolloverSummary> {
  // Candidate unfilmed, not-yet-LATE script rows whose film day is already past
  // (scheduledAt < now is a cheap pre-filter; the exact VA-tz boundary is
  // checked in JS below). ultraScriptDroppedAt != null ⇒ ULTRA provenance.
  const candidates: CandidateRow[] = await prisma.scheduledPost.findMany({
    where: {
      ultraScriptDroppedAt: { not: null },
      videoId: null,
      isLate: false,
      status: OPEN_SCRIPT_STATUS,
      scheduledAt: { lt: now },
    },
    select: { id: true, userId: true, scheduledAt: true },
  });

  // D2: the marking work is GUARDED on having fresh candidates, but the alert
  // lifecycle (fire + auto-resolve) MUST run on EVERY tick. The old
  // `if (candidates.length === 0) return summary` bailed before
  // `fireBacklogAlerts`, so once every backlog row was already marked LATE (no
  // fresh candidates), a `recordAlert` failure on the marking tick was NEVER
  // retried and the backlog went permanently unalerted — and a recovered
  // creator's alert never auto-resolved (D3). Only the mark is conditional now.
  let markedLate = 0;
  if (candidates.length > 0) {
    const creatorIds = [...new Set(candidates.map((r) => r.userId))];
    const tzByCreator = await resolveCreatorTimezones(creatorIds);

    const lateIds: string[] = [];
    for (const row of candidates) {
      const tz = tzByCreator.get(row.userId) ?? DEFAULT_VA_TIMEZONE;
      if (isRowLate(row.scheduledAt, now, tz)) lateIds.push(row.id);
    }

    if (lateIds.length > 0) {
      // TOCTOU guard: between the findMany scan above and this write, a
      // ready-import can atomically attach a video and flip the row to
      // PENDING_APPROVAL. Re-check the four fields that can legally change in
      // that window (ultraScriptDroppedAt is immutable provenance, so it is
      // not repeated) so a row that stopped being an open unfilmed candidate
      // is never stamped isLate. `scheduledAt` need not be repeated — it never
      // changes, and the JS boundary check above already refined it.
      const res = await prisma.scheduledPost.updateMany({
        where: {
          id: { in: lateIds },
          ultraScriptDroppedAt: { not: null },
          videoId: null,
          isLate: false,
          status: OPEN_SCRIPT_STATUS,
        },
        data: { isLate: true },
      });
      markedLate = res.count;
    }
  }

  const alertsFired = await fireBacklogAlerts(now);

  return {
    inspected: candidates.length,
    markedLate,
    alertsFired,
  };
}

/**
 * Count LATE-unfilmed rows per creator across ALL ticks (isLate=true set by this
 * or a prior sweep) and fire the admin alert for each creator at/above the
 * threshold. A LATE row that later got footage has videoId set → excluded, so
 * the backlog shrinks naturally.
 *
 * D3 — LIFECYCLE, not just fire: a creator whose backlog has since dropped BELOW
 * the threshold (including to zero, in which case they no longer appear in the
 * LATE-row scan at all) has their OPEN `ULTRA_LATE_BACKLOG` alert AUTO-RESOLVED,
 * so a later genuine backlog reopens as a fresh incident (recordAlert's ON
 * CONFLICT clears resolvedAt + bumps reopenCount) instead of being mistaken for
 * the same still-open one. Still-firing creators (≥ threshold) keep their row
 * open; recordAlert's fingerprint dedupe collapses the repeat into
 * occurrenceCount so a still-open incident never spams.
 */
async function fireBacklogAlerts(now: Date): Promise<number> {
  const lateRows = await prisma.scheduledPost.findMany({
    where: {
      isLate: true,
      videoId: null,
      ultraScriptDroppedAt: { not: null },
      status: OPEN_SCRIPT_STATUS,
    },
    select: { userId: true, campaignId: true, scheduledAt: true },
  });

  interface Backlog {
    count: number;
    oldest: Date;
    campaignIds: Set<string>;
  }
  const byCreator = new Map<string, Backlog>();
  for (const row of lateRows) {
    const existing = byCreator.get(row.userId);
    if (existing) {
      existing.count += 1;
      if (row.scheduledAt.getTime() < existing.oldest.getTime()) {
        existing.oldest = row.scheduledAt;
      }
      if (row.campaignId) existing.campaignIds.add(row.campaignId);
    } else {
      byCreator.set(row.userId, {
        count: 1,
        oldest: row.scheduledAt,
        campaignIds: new Set(row.campaignId ? [row.campaignId] : []),
      });
    }
  }

  // Creators with a currently-OPEN backlog alert — so any that have since
  // recovered (dropped below threshold, or vanished from the scan entirely) can
  // be resolved. Queried unconditionally: a creator recovered to ZERO has no
  // LATE rows and thus never appears in `byCreator`.
  const openAlerts = await prisma.systemAlert.findMany({
    where: {
      source: ALERT_SOURCES.CRON_ULTRA_LATE_BACKLOG,
      code: ALERT_CODES.ULTRA_LATE_BACKLOG,
      resolvedAt: null,
    },
    select: { entityId: true },
  });

  let alertsFired = 0;
  const firedCreators = new Set<string>();
  for (const [creatorUserId, backlog] of byCreator) {
    if (backlog.count < LATE_BACKLOG_ALERT_THRESHOLD) continue;
    const ageMs = now.getTime() - backlog.oldest.getTime();
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.CRON_ULTRA_LATE_BACKLOG,
      code: ALERT_CODES.ULTRA_LATE_BACKLOG,
      message:
        `${backlog.count} late unfilmed Ultra script${backlog.count === 1 ? "" : "s"} ` +
        `for creator ${creatorUserId} (oldest ${formatAge(ageMs)})`,
      entityType: "user",
      entityId: creatorUserId,
      context: {
        creatorUserId,
        campaignIds: [...backlog.campaignIds],
        count: backlog.count,
        oldestScheduledAt: backlog.oldest.toISOString(),
      },
    });
    firedCreators.add(creatorUserId);
    alertsFired += 1;
  }

  // D3 auto-resolve: close each open incident whose creator is NOT still firing
  // (their current backlog is below threshold or gone). Idempotent — resolveAlert
  // only flips rows that are still open.
  for (const alert of openAlerts) {
    const creatorUserId = alert.entityId;
    if (!creatorUserId) continue;
    if (firedCreators.has(creatorUserId)) continue;
    await resolveAlert({
      source: ALERT_SOURCES.CRON_ULTRA_LATE_BACKLOG,
      code: ALERT_CODES.ULTRA_LATE_BACKLOG,
      entityType: "user",
      entityId: creatorUserId,
      resolvedBy: "cron/ultra-late-backlog",
    });
  }

  return alertsFired;
}
