/**
 * lib/editor/earnings-calendar.ts — THE EDITOR'S MONTH CALENDAR.
 *
 * Owner, 2026-08-27, verbatim: *"bring over the finance earnign claendar from
 * creator side and adapt it to editors side earnings"*.
 *
 * ═══ ⛔ THERE IS EXACTLY ONE EARNINGS CALENDAR, AND IT IS NOT THIS FILE ═════
 * The month grid, the leading pad, the today ring, the best-day / best-week
 * walk and the paid-day count all stay in `lib/finances/earnings-calendar.ts`
 * and are REUSED verbatim through `buildEarningsCalendar`. This module is a
 * MAPPING and nothing else: editor accruals -> the row shape that builder
 * already takes. A second implementation of one calendar drifts, and this repo
 * has already paid for one predicate re-spelled on five surfaces.
 *
 * ═══ ⛔ NO NEW MONEY, NO NEW FORMULA ═══════════════════════════════════════
 * Every figure below is an `EditorEarning.amountCents` that
 * `lib/editor/earnings.ts` already recorded, divided by 100 for display. No
 * rate, no threshold, no bonus and no projection is computed here. Forfeited
 * rows never reach this module — the route filters them with the same
 * `LIVE_EARNING_WHERE` the withdrawable balance uses, so the calendar cannot
 * show an editor money the payout page then declines to pay.
 *
 * ═══ WHAT AN EDITOR HAS THAT A CREATOR DOES NOT, AND VICE VERSA ════════════
 * A creator's calendar is per-post revenue: views, a top video, a per-deal
 * bonus. An editor is paid a FLAT PER-JOB rate on delivery, so:
 *   · views / top video  — no editor equivalent. Left OUT, not faked (the
 *     `variant="editor"` branch of EarningsCalendarView hides those tiles).
 *   · bonusDelta          — always 0. There is no editor bonus lane, so the
 *     builder's bonus pass adds nothing to any day cell.
 *   · "per video"         — becomes "per job", same arithmetic.
 */
import {
  buildEarningsCalendar,
  localDayKey,
  type CalendarCampaignLine,
  type CalendarEarningRow,
  type EarningsCalendarModel,
} from "@/lib/finances/earnings-calendar";

/** One accrued editing job, exactly as GET /api/editor/earnings/calendar sends it. */
export interface EditorCalendarJob {
  /** ISO stamp of `EditorEarning.recordedAt`. */
  recordedAt: string;
  /** Whole cents, straight off the accrual row. Never a float. */
  amountCents: number;
  /** The UGC Deal the edit request belonged to. Null when it had none. */
  dealId: string | null;
  dealName: string | null;
}

function monthKeyOf(iso: string): string | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  return localDayKey(at).slice(0, 7);
}

export function buildEditorEarningsCalendar(args: {
  jobs: readonly EditorCalendarJob[];
  month: string;
  now?: Date;
}): EarningsCalendarModel {
  const rows: CalendarEarningRow[] = args.jobs.map((job) => ({
    // "" for a job with no deal: the builder's bonus pass skips falsy
    // campaignIds, and the By UGC Deal list below only carries real deals, so
    // an unattached job still counts in the day cell and invents no deal name.
    campaignId: job.dealId ?? "",
    campaignName: job.dealName ?? "",
    // Creator-only fields. Zero because an editor has none of them, and the
    // editor variant of the view does not render any tile that reads them.
    description: "",
    // An editor is paid per job, never on views, so there is no CPM component.
    cpm: 0,
    totalViews: 0,
    basePay: job.amountCents / 100,
    bonus: 0,
    tier: null,
    excluded: false,
    postedAt: job.recordedAt,
    totalEarned: job.amountCents / 100,
    /**
     * ⚠️ NOT "a creator edited this figure by hand" — for an accrual it means
     * what `isRowEarningsUnknown` actually asks: THIS AMOUNT IS A DEFINITE
     * READING. A creator row with $0 and 0 views is ambiguous (never measured,
     * or genuinely nothing) and correctly renders a dash. An accrual is a
     * recorded debt: if it says 0 it IS 0, and a dash there would be a lie.
     */
    isManualOverride: true,
  }));

  const inMonth = args.jobs.filter(
    (job) => monthKeyOf(job.recordedAt) === args.month,
  );

  // Summed in CENTS (integers) and divided ONCE, so the sidebar totals cannot
  // drift from the day cells by an accumulated float.
  const totalCents = inMonth.reduce((sum, job) => sum + job.amountCents, 0);

  const perDeal = new Map<string, { name: string; cents: number }>();
  for (const job of inMonth) {
    if (!job.dealId) continue;
    const entry = perDeal.get(job.dealId) ?? {
      name: job.dealName ?? job.dealId,
      cents: 0,
    };
    entry.cents += job.amountCents;
    perDeal.set(job.dealId, entry);
  }

  const lines: CalendarCampaignLine[] = [...perDeal].map(([campaignId, v]) => ({
    campaignId,
    campaignName: v.name,
    // Always 0 — see the header. Nothing is added to a day by this pass.
    bonusDelta: 0,
    totalEarned: v.cents / 100,
  }));

  return buildEarningsCalendar({
    rows,
    lines,
    month: args.month,
    now: args.now,
    thisMonth: totalCents / 100,
    // `undefined`, not 0, with no jobs: the view renders a dash rather than
    // claiming an editor averages nothing per job.
    avgPerVideo: inMonth.length > 0 ? totalCents / inMonth.length / 100 : undefined,
  });
}
