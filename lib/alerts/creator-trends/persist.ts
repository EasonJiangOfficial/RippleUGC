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
import { DEFAULT_THRESHOLDS, TREND_ALERT_INVERSE } from "./catalog";
import { utcDaysAgo } from "./evaluate";
import type { CandidateAlert, CreatorTrendAggregates } from "./types";

/** What a creator's run measured: the evidence a recovery dismiss needs. */
export type RecoveryEvidence = Pick<CreatorTrendAggregates, "recentVideos" | "priorVideos" | "lastPostedAt">;

/**
 * Recovery means posting came back, never "the rule stopped firing" (its
 * guard can fail while the creator is still silent):
 *  - CADENCE_COLLAPSE: videos in the recent window, at a pace no longer
 *    collapsed against the prior window;
 *  - GOING_DORMANT: a post inside the rule's active window (every post after
 *    the alert's creation is one; so is a post that synced late).
 */
function hasRecovered(alertType: string, e: RecoveryEvidence, now: Date): boolean {
  const t = DEFAULT_THRESHOLDS;
  if (alertType === "CADENCE_COLLAPSE") {
    return e.recentVideos >= 1 && e.priorVideos / e.recentVideos <= t.cadenceCollapse.minDropMultiplier;
  }
  if (alertType === "GOING_DORMANT") {
    return e.lastPostedAt !== null && e.lastPostedAt >= utcDaysAgo(t.goingDormant.activeWindowDays - 1, now);
  }
  return false;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The lean projection of an org's existing rows the planner needs. */
export interface ExistingTrendAlertRow {
  id: string;
  creatorId: string;
  alertType: string;
  period: string;
  cooldownUntil: Date;
  dismissedAt: Date | null;
  createdAt?: Date;
}

/** One planned upsert — the candidate plus its computed cooldown horizon. */
export interface PlannedUpsert {
  candidate: CandidateAlert;
  cooldownUntil: Date;
  /** The existing row's period when it is keyed on another copy of the video. */
  targetPeriod?: string;
}

export interface TrendWritePlan {
  upserts: PlannedUpsert[];
  /** Active inverse-pair (or pre-per-video duplicate) rows to stamp `dismissedAt: now`. */
  autoDismissIds: string[];
  /**
   * Recovered CADENCE_COLLAPSE / GOING_DORMANT rows: `dismissedAt` AND
   * `cooldownUntil` = now, so a real relapse fires again at once.
   */
  recoveryDismissIds: string[];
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
  /** Per creator evaluated without error AND with a live account in the lens. */
  recoveryEvidence: ReadonlyMap<string, RecoveryEvidence> = new Map(),
  /** Every scanned PlatformPost id → its video's representative id. */
  representativeByPostId: ReadonlyMap<string, string> = new Map(),
): TrendWritePlan {
  const byKey = new Map<string, ExistingTrendAlertRow>();
  for (const r of existingRows) {
    byKey.set(rowKey(r.creatorId, r.alertType, r.period), r);
  }
  // Per-video alerts: every row keyed `<base>#<id>` on ANY copy of the
  // video. After copies merge into one video, several rows can match. Order
  // is deterministic whatever the read order: the exact key, then open rows,
  // then the latest cooldown, the newest row, the id.
  const findExisting = (c: CandidateAlert): ExistingTrendAlertRow[] => {
    const exact = byKey.get(rowKey(c.creatorId, c.alertType, c.period));
    if (!c.videoPostIds) return exact ? [exact] : [];
    const base = c.period.split("#")[0];
    const ids = new Set(c.videoPostIds);
    const others = existingRows.filter((r) => r !== exact &&
      r.creatorId === c.creatorId && r.alertType === c.alertType &&
      r.period.split("#")[0] === base && ids.has(periodPostId(r.period) ?? ""),
    ).sort((a, b) =>
      Number(a.dismissedAt !== null) - Number(b.dismissedAt !== null) ||
      b.cooldownUntil.getTime() - a.cooldownUntil.getTime() ||
      (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    return exact ? [exact, ...others] : others;
  };

  const upserts: PlannedUpsert[] = [];
  const autoDismissIds: string[] = [];
  const recoveryDismissIds: string[] = [];
  const matchedIds = new Set<string>();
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

    const matches = findExisting(c);
    for (const m of matches) matchedIds.add(m.id);
    // The video is in cooldown when ANY of its rows is: zero writes.
    if (matches.some((m) => now < m.cooldownUntil)) {
      skippedInCooldown += 1;
      continue; // zero writes inside the cooldown / snooze window
    }
    // The alert row: exact key, else an open row, else the newest. The other
    // open rows are duplicates (cooldown untouched).
    const existing = matches.find((m) => m.period === c.period) ??
      matches.find((m) => m.dismissedAt === null) ??
      [...matches].sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0))[0];
    for (const m of matches) {
      if (m !== existing && m.dismissedAt === null) autoDismissIds.push(m.id);
    }

    upserts.push({
      candidate: c,
      cooldownUntil: new Date(now.getTime() + c.cooldownDays * DAY_MS),
      ...(existing && existing.period !== c.period ? { targetPeriod: existing.period } : {}),
    });
  }

  // Only a measured comeback (hasRecovered) on a successful evaluation of a
  // creator with a live account in the lens clears a cadence alert. Never
  // touch a user-dismissed row.
  for (const row of existingRows) {
    const evidence = recoveryEvidence.get(row.creatorId);
    if (evidence && row.dismissedAt === null &&
        (row.alertType === "CADENCE_COLLAPSE" || row.alertType === "GOING_DORMANT") &&
        !candidates.some(c => c.creatorId === row.creatorId && c.alertType === row.alertType) &&
        hasRecovered(row.alertType, evidence, now)) {
      recoveryDismissIds.push(row.id);
    }
  }

  // ponytail: one-time cleanup of pre-per-video alerts; delete after 2026-11-20
  // Rows fired per PlatformPost row before the per-video cut-over and keyed on
  // a copy that is not its video's representative are duplicates (Nolan's 12
  // Facebook-copy breakouts). Dismiss them; cooldown left as is.
  for (const row of existingRows) {
    const postId = periodPostId(row.period);
    const representative = postId ? representativeByPostId.get(postId) : undefined;
    if (row.dismissedAt === null && !matchedIds.has(row.id) &&
        (row.alertType === "BREAKOUT_POST" || row.alertType === "VIRAL_VELOCITY") &&
        row.createdAt !== undefined && row.createdAt < PER_VIDEO_CUTOVER &&
        representative !== undefined && representative !== postId) {
      autoDismissIds.push(row.id);
    }
  }
  return { upserts, autoDismissIds, recoveryDismissIds, skippedInCooldown };
}

const PER_VIDEO_CUTOVER = new Date("2026-11-05T12:00:00.000Z");

/** The `#<postId>` suffix of a per-post period, or null. */
function periodPostId(period: string): string | null {
  const i = period.indexOf("#");
  return i < 0 ? null : period.slice(i + 1);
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

  for (const { candidate, cooldownUntil, targetPeriod } of plan.upserts) {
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
        period: targetPeriod ?? candidate.period,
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
    // The video already has a row under another copy's key that stopped
    // matching the guard (e.g. a racing user dismiss): never open a second.
    if (targetPeriod) continue;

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
  if (plan.recoveryDismissIds.length > 0) {
    const res = await prisma.creatorTrendAlert.updateMany({
      where: {
        id: { in: plan.recoveryDismissIds },
        brandId,
        dismissedAt: null,
      },
      data: { dismissedAt: now, cooldownUntil: now },
    });
    autoDismissed += res.count;
  }

  return { upserted, autoDismissed, fired };
}
