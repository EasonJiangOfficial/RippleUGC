/**
 * Projection-cone chart data for the finances page — DISPLAY ONLY.
 *
 * Builds ONE merged daily array for the Projected/Realistic lens chart:
 *
 *   - `actual`     solid series — CUMULATIVE canonical earnings within the
 *                  selected period, day by day, up to today. Null after today.
 *   - `projected`  dashed series — null before today, ANCHORED at today's
 *                  actual cumulative value, ramping to the period's projected
 *                  total at the period's last day.
 *   - `realistic`  dashed series — same anchoring/ramp toward the realistic
 *                  total. Omitted entirely (all null) when attainment is null
 *                  ("not enough history yet") — NEVER faked.
 *   - `cone`       [realistic, projected] range pairs for the shaded band
 *                  between the two trajectories. Null wherever realistic is.
 *
 * ── RAMP ASSUMPTION (documented) ─────────────────────────────────────────────
 * The trajectories are LINEAR ramps over the remaining days of the period:
 * value(day i) = anchor + (target − anchor) × (i − todayIdx) / (lastIdx − todayIdx).
 * The projection math (lib/finances/projection.ts) is itself linear in days
 * (maxPosts = dailyVideos × days), so equal expected earnings per remaining
 * day is the only assumption the underlying formula supports — any curve
 * shape would be invented. Interpolation is by DAY INDEX, not wall-clock ms,
 * so DST-shifted days still advance the ramp by exactly one step.
 *
 * Cumulative earnings can never decrease, so when today's actuals already
 * exceed a target (possible: projections exclude bonuses/CPM, actuals don't)
 * the target clamps UP to the anchor — the trajectory goes flat at the level
 * already earned instead of sloping impossibly downward.
 *
 * ── PERIOD BOUNDARIES ────────────────────────────────────────────────────────
 * - Today inside the period: actual up to today, ramp from today to the end.
 * - Period entirely in the PAST: actuals only — there is nothing left to
 *   project forward, so projection/realistic/cone stay null everywhere.
 * - Period entirely in the FUTURE: no actuals exist; the ramp starts from $0
 *   at the period's first day (the "cone from $0" empty state).
 * - Today is the period's LAST day (incl. the single-day "Today" period):
 *   the remaining-days span is 0, so the ramp collapses to the target value
 *   at that final point ("by end of today"). A one-day period yields a single
 *   point — the page falls back to cards-only below 2 points, and keeps
 *   cards-only for the unbounded "All Time" lens (no period end to ramp to).
 *
 * Aggregate campaign view bonuses follow the established attribution
 * (lib/finances/earnings-report.ts): each campaign's bonusDelta lands on the
 * day of that campaign's most recent non-excluded row in the window (falling
 * back to the newest visible row overall), keeping the actual series' final
 * value reconciled with summary.totalEarned.
 *
 * Pure module — no Prisma, no Next imports; dollar floats as delivered by the
 * API. Unit-tested in __tests__/lib/finances-projection-cone.test.ts.
 */
import { addDays, startOfDay } from "date-fns";

/** The row fields the cone needs (structural subset of EarningRow). */
export interface ConeEarningRow {
  postedAt: string;
  campaignId: string | null;
  totalEarned: number;
  excluded: boolean;
}

/** The campaign-line fields the cone needs (subset of CampaignEarningsLine). */
export interface ConeCampaignLine {
  campaignId: string;
  /** Aggregate-bonus amount paid ABOVE the per-row sums (see route docs). */
  bonusDelta: number;
}

export interface ProjectionConePoint {
  /** Epoch ms of the local day start — unique, sortable x value. */
  ts: number;
  /** Actual cumulative earnings in the period — null after today. */
  actual: number | null;
  /** Projected trajectory — null before today (anchored at today). */
  projected: number | null;
  /** Realistic trajectory — all-null when attainment is null. */
  realistic: number | null;
  /** [realistic, projected] band for the shaded cone — null with realistic. */
  cone: [number, number] | null;
  /** True on the single day that anchors the cone (today). */
  isToday: boolean;
}

/** Round a display-layer float back to whole cents. */
function toCents(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Validate at the boundary: API payloads could be stale/partial. */
function safeAmount(n: unknown): number {
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}

/**
 * Per-day earned amounts within [firstTs, lastActualTs]: non-excluded row
 * totals on their posting day, plus each campaign's aggregate bonusDelta on
 * that campaign's latest visible day (earnings-report attribution). Rows
 * outside the window — including future-dated ones, which cannot carry
 * already-earned money — are skipped defensively.
 */
function earnedByDay(
  rows: readonly ConeEarningRow[],
  lines: readonly ConeCampaignLine[],
  firstTs: number,
  lastActualTs: number,
): Map<number, number> {
  const earned = new Map<number, number>();
  const latestByCampaign = new Map<string, number>();
  let newestVisible: number | null = null;

  for (const row of rows) {
    if (row.excluded) continue;
    const at = new Date(row.postedAt);
    if (isNaN(at.getTime())) continue;
    const dayTs = startOfDay(at).getTime();
    if (dayTs < firstTs || dayTs > lastActualTs) continue;
    earned.set(dayTs, (earned.get(dayTs) ?? 0) + safeAmount(row.totalEarned));
    if (newestVisible === null || dayTs > newestVisible) newestVisible = dayTs;
    if (row.campaignId) {
      const current = latestByCampaign.get(row.campaignId);
      if (current === undefined || dayTs > current) {
        latestByCampaign.set(row.campaignId, dayTs);
      }
    }
  }

  for (const line of lines) {
    const delta = safeAmount(line.bonusDelta);
    if (delta <= 0) continue;
    const anchor = latestByCampaign.get(line.campaignId) ?? newestVisible;
    if (anchor === null || anchor === undefined) continue; // nothing visible
    earned.set(anchor, (earned.get(anchor) ?? 0) + delta);
  }

  return earned;
}

/**
 * Build the merged daily array powering the projection-cone chart.
 * See the module docstring for the ramp assumption and boundary behavior.
 *
 * `realisticTotal` null (or non-finite — never fake a number) omits the
 * realistic series and the cone band entirely.
 */
export function buildProjectionConeData(args: {
  rows: readonly ConeEarningRow[];
  lines: readonly ConeCampaignLine[];
  period: { start: Date; end: Date };
  projectedTotal: number;
  realisticTotal: number | null;
  today?: Date;
}): ProjectionConePoint[] {
  const first = startOfDay(args.period.start);
  const last = startOfDay(args.period.end);
  if (last.getTime() < first.getTime()) return [];

  const todayTs = startOfDay(args.today ?? new Date()).getTime();

  // Daily x positions — addDays handles DST (a "day" is a calendar day).
  const days: number[] = [];
  for (let d = first; d.getTime() <= last.getTime(); d = addDays(d, 1)) {
    days.push(d.getTime());
  }
  const lastIdx = days.length - 1;

  // ── Actual cumulative series (up to today, never beyond the period) ──────
  const lastActualTs = Math.min(todayTs, days[lastIdx]);
  const earned = earnedByDay(args.rows, args.lines, days[0], lastActualTs);
  const actuals: (number | null)[] = [];
  let running = 0;
  for (const dayTs of days) {
    if (dayTs > lastActualTs) {
      actuals.push(null);
      continue;
    }
    running += earned.get(dayTs) ?? 0;
    actuals.push(toCents(running));
  }

  // ── Projection ramp (only when some of the period is today-or-later) ─────
  // Anchor: today's cumulative when today is in the period; $0 for a fully
  // future period (cone from $0); no ramp at all for a fully past period.
  const periodFullyPast = todayTs > days[lastIdx];
  const rampStartIdx = periodFullyPast
    ? -1
    : Math.max(
        0,
        days.findIndex((ts) => ts >= todayTs),
      );
  const anchor =
    rampStartIdx === -1 ? 0 : (actuals[rampStartIdx] ?? actuals[0] ?? 0);

  // Targets clamp UP to the anchor: cumulative earnings can't decrease.
  const projectedTarget = Math.max(safeAmount(args.projectedTotal), anchor);
  const realisticTarget =
    typeof args.realisticTotal === "number" &&
    Number.isFinite(args.realisticTotal)
      ? Math.max(args.realisticTotal, anchor)
      : null;

  const span = rampStartIdx === -1 ? 0 : lastIdx - rampStartIdx;
  const rampValue = (target: number, i: number): number => {
    // span === 0 → today IS the last day: the ramp collapses to the target.
    const t = span === 0 ? 1 : (i - rampStartIdx) / span;
    return toCents(anchor + (target - anchor) * t);
  };

  return days.map((ts, i) => {
    const inRamp = rampStartIdx !== -1 && i >= rampStartIdx;
    const projected = inRamp ? rampValue(projectedTarget, i) : null;
    const realistic =
      inRamp && realisticTarget !== null
        ? rampValue(realisticTarget, i)
        : null;
    return {
      ts,
      actual: actuals[i],
      projected,
      realistic,
      cone:
        projected !== null && realistic !== null
          ? ([realistic, projected] as [number, number])
          : null,
      isToday: ts === todayTs,
    };
  });
}
