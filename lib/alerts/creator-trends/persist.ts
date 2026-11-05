/**
 * Creator trend alerts — persistence planner + thin executor (R9).
 *
 * Two layers of dedupe:
 *  - the composite unique `(brandId, creatorId, alertType, period)` gives
 *    row-level idempotency (upsert, never insert-duplicate);
 *  - `cooldownUntil` gives re-fire suppression — a candidate landing inside
 *    the window is skipped ENTIRELY (zero writes), which is what makes
 *    same-UTC-day cron re-runs no-ops after the first run.
 *
 * Inverse pairs: a MOMENTUM_SURGE fire auto-dismisses an active
 * MOMENTUM_DECLINE row (and vice versa); same for the ENGAGEMENT pair. The
 * dismissal applies even when the firing side's own write is cooldown-skipped
 * (the contradiction must still clear), and is itself idempotent because an
 * already-dismissed row is never re-dismissed.
 *
 * `planWrites` is PURE (unit-testable); `executeTrendWritePlan` is the only
 * function that touches Prisma. Same-key candidates within one run are
 * pre-deduped (strongest wins) so a plan never carries two writes to the same
 * row; the executor's update is GUARDED on the cooldown at write time so a
 * user dismiss landing between the cron's read and write is never undone.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { TREND_ALERT_INVERSE } from "./catalog";
import type { CandidateAlert } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The lean projection of an org's existing rows the planner needs. */
export interface ExistingTrendAlertRow {
  id: string;
  creatorId: string;
  alertType: string;
  period: string;
  cooldownUntil: Date;
  dismissedAt: Date | null;
}

/** One planned upsert — the candidate plus its computed cooldown horizon. */
export interface PlannedUpsert {
  candidate: CandidateAlert;
  cooldownUntil: Date;
}

export interface TrendWritePlan {
  upserts: PlannedUpsert[];
  /** Active inverse-pair or recovered cadence rows to stamp `dismissedAt: now`. */
  autoDismissIds: string[];
  /** Candidates suppressed because their row is inside `cooldownUntil`. */
  skippedInCooldown: number;
}

function rowKey(creatorId: string, alertType: string, period: string): string {
  return `${creatorId}\u0000${alertType}\u0000${period}`;
}

/**
 * Relative strength of a candidate, used ONLY to pick a winner among
 * same-key duplicates within one run: the first numeric signal in priority
 * order (|deltaPct| → multiplier → streakDays → daysSinceLast). Ties (and
 * candidates with none of these, e.g. CADENCE_COLLAPSE) keep the EARLIER
 * candidate — deterministic either way.
 */
function candidateStrength(c: CandidateAlert): number {
  for (const key of [
    "deltaPct",
    "multiplier",
    "streakDays",
    "daysSinceLast",
  ] as const) {
    const v = c.context[key];
    if (typeof v === "number" && Number.isFinite(v)) return Math.abs(v);
  }
  return 0;
}

/**
 * Collapse same-key candidates (same creator + type + period) to the single
 * strongest one, preserving first-seen order. Defensive: one evaluation pass
 * shouldn't produce duplicates, but the plan must never upsert the same row
 * twice within a run regardless of upstream behavior.
 */
function dedupeCandidates(
  candidates: readonly CandidateAlert[],
): CandidateAlert[] {
  const strongest = new Map<string, CandidateAlert>();
  for (const c of candidates) {
    const key = rowKey(c.creatorId, c.alertType, c.period);
    const prev = strongest.get(key);
    if (!prev || candidateStrength(c) > candidateStrength(prev)) {
      strongest.set(key, c);
    }
  }
  return [...strongest.values()];
}

/**
 * Decide writes for one org's evaluation run. Pure: no I/O, no mutation of
 * inputs. Candidates are pre-deduped per key (strongest wins) before any
 * cooldown/inverse decision.
 */
export function planWrites(
  existingRows: readonly ExistingTrendAlertRow[],
  candidates: readonly CandidateAlert[],
  now: Date,
  evaluatedCreatorIds: ReadonlySet<string> = new Set(),
): TrendWritePlan {
  const byKey = new Map<string, ExistingTrendAlertRow>();
  for (const r of existingRows) {
    byKey.set(rowKey(r.creatorId, r.alertType, r.period), r);
  }

  const upserts: PlannedUpsert[] = [];
  const autoDismissIds: string[] = [];
  let skippedInCooldown = 0;

  for (const c of dedupeCandidates(candidates)) {
    // Inverse-pair clear runs for every FIRED candidate — even one whose own
    // write is cooldown-skipped — so a surge/decline contradiction never
    // lingers. Idempotent: dismissed rows are not re-dismissed.
    const inverseType = TREND_ALERT_INVERSE[c.alertType];
    if (inverseType) {
      const opposite = byKey.get(rowKey(c.creatorId, inverseType, c.period));
      if (opposite && opposite.dismissedAt === null) {
        autoDismissIds.push(opposite.id);
      }
    }

    const existing = byKey.get(rowKey(c.creatorId, c.alertType, c.period));
    if (existing && now < existing.cooldownUntil) {
      skippedInCooldown += 1;
      continue; // zero writes inside the cooldown / snooze window
    }

    upserts.push({
      candidate: c,
      cooldownUntil: new Date(now.getTime() + c.cooldownDays * DAY_MS),
    });
  }

  // Only a successful evaluation is evidence of recovery. Do not touch a
  // user-dismissed row, or clear another creator after a partial failure.
  for (const row of existingRows) {
    if (evaluatedCreatorIds.has(row.creatorId) && row.dismissedAt === null &&
        (row.alertType === "CADENCE_COLLAPSE" || row.alertType === "GOING_DORMANT") &&
        !candidates.some(c => c.creatorId === row.creatorId && c.alertType === row.alertType)) {
      autoDismissIds.push(row.id);
    }
  }
  return { upserts, autoDismissIds, skippedInCooldown };
}

/** True when an error is Prisma's unique-constraint violation (P2002). */
function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
  );
}

/**
 * Execute a plan for one org. A re-fire refreshes the snapshot and RESETS
 * `readAt`/`dismissedAt` (the alert is news again) — but CONDITIONALLY: the
 * update is an `updateMany` whose WHERE re-checks `cooldownUntil <= now` at
 * write time. A user dismiss landing between the cron's plan read and this
 * write always pushes `cooldownUntil` into the future (see
 * `dismissCreatorTrendAlert`), so the guarded update matches nothing and the
 * user's dismissal is never undone. When no row matches, we create; a P2002
 * there means a concurrent writer changed the row's state mid-run — the newer
 * state wins and the candidate is skipped. Auto-dismissals are brand-scoped
 * and only touch still-active rows.
 *
 * Returns `fired` — the candidates whose write actually LANDED (update or
 * create; race-skipped ones excluded) — so the caller's digest email lists
 * exactly the rows now live, never a candidate a concurrent dismiss beat.
 */
export async function executeTrendWritePlan(
  brandId: string,
  plan: TrendWritePlan,
  now: Date,
): Promise<{
  upserted: number;
  autoDismissed: number;
  fired: CandidateAlert[];
}> {
  let upserted = 0;
  const fired: CandidateAlert[] = [];

  for (const { candidate, cooldownUntil } of plan.upserts) {
    const snapshot = {
      severity: candidate.severity,
      title: candidate.title,
      message: candidate.message,
      context: candidate.context,
      cooldownUntil,
      lastTriggeredAt: now,
    };

    const updated = await prisma.creatorTrendAlert.updateMany({
      where: {
        brandId,
        creatorId: candidate.creatorId,
        alertType: candidate.alertType,
        period: candidate.period,
        // The race guard: re-checked atomically at write time, not trusted
        // from the plan's earlier read.
        cooldownUntil: { lte: now },
      },
      data: { ...snapshot, readAt: null, dismissedAt: null },
    });
    if (updated.count > 0) {
      upserted += 1;
      fired.push(candidate);
      continue;
    }

    try {
      await prisma.creatorTrendAlert.create({
        data: {
          brandId,
          creatorId: candidate.creatorId,
          alertType: candidate.alertType,
          period: candidate.period,
          ...snapshot,
        },
      });
      upserted += 1;
      fired.push(candidate);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // Row exists but stopped matching the guard between plan and write
      // (e.g. a concurrent user dismiss extended its cooldown). Skip — the
      // newer state stands.
    }
  }

  let autoDismissed = 0;
  if (plan.autoDismissIds.length > 0) {
    const res = await prisma.creatorTrendAlert.updateMany({
      where: {
        id: { in: plan.autoDismissIds },
        brandId,
        dismissedAt: null,
      },
      data: { dismissedAt: now },
    });
    autoDismissed = res.count;
  }

  return { upserted, autoDismissed, fired };
}
