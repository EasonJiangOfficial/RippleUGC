/**
 * Pay-cycle window helpers shared by the brand UI (end-date prefill +
 * client-side validation) and the pay-cycles API (server-side validation).
 *
 * A cycle's window ALWAYS lives on the PayCycle row itself (periodStart /
 * periodEnd) — every downstream consumer (entries calc, close/payout,
 * overview ranges, CSV export) reads the row, never the cadence label.
 * These helpers only:
 *   1. derive the DEFAULT end date for a preset cadence when creating a
 *      cycle (a prefill the brand can still edit, matching the existing
 *      manual-creation behavior), and
 *   2. cap the length of a CUSTOM cycle so a fat-fingered date cannot
 *      create a multi-year cycle.
 *
 * CUSTOM recurrence decision (v1): a custom cycle is ONE-OFF. Auto-rollover
 * (autoCreatePayCycles) is driven by Campaign.payCycleFrequency, which
 * deliberately does NOT accept CUSTOM — so when a custom cycle closes, the
 * brand creates the next one by hand. Preset cadences keep their existing
 * recurrence behavior untouched (autoCreatePayCycles also `continue`s on any
 * unknown frequency, so a stray CUSTOM value can never roll over).
 */
import { addDays, addMonths, format, isValid, parseISO } from "date-fns";

/** Frequency values accepted when creating a PayCycle row. */
export type PayCycleCreateFrequency =
  | "WEEKLY"
  | "BIWEEKLY"
  | "MONTHLY"
  | "CUSTOM";

export type PresetPayCycleFrequency = Exclude<
  PayCycleCreateFrequency,
  "CUSTOM"
>;

/**
 * Hard cap on a CUSTOM cycle's length, in days. Presets are NOT capped —
 * their creation behavior is unchanged from before custom cycles existed.
 */
export const CUSTOM_CYCLE_MAX_DAYS = 92;

export function isPresetFrequency(
  frequency: PayCycleCreateFrequency,
): frequency is PresetPayCycleFrequency {
  return frequency !== "CUSTOM";
}

/**
 * Default end date (yyyy-MM-dd) for a preset cadence starting at `startYmd`
 * (also yyyy-MM-dd). Returns null when the start string is not a valid date.
 *
 * MONTHLY clamps end-of-month the same way the auto-rollover's UTC month-add
 * does (Jan 31 + 1 month = Feb 28/29, never Mar 2/3) — date-fns `addMonths`
 * performs that clamp. Everything here stays in plain calendar dates, so
 * there is no timezone drift between the prefill and what the brand sees in
 * the date inputs.
 */
export function presetCycleEndYmd(
  startYmd: string,
  frequency: PresetPayCycleFrequency,
): string | null {
  const start = parseISO(startYmd);
  if (!isValid(start)) return null;

  const end =
    frequency === "WEEKLY"
      ? addDays(start, 7)
      : frequency === "BIWEEKLY"
        ? addDays(start, 14)
        : addMonths(start, 1);

  return format(end, "yyyy-MM-dd");
}

/**
 * True when a CUSTOM window exceeds CUSTOM_CYCLE_MAX_DAYS. Pure millisecond
 * arithmetic — timezone-proof and exact: a window of exactly the cap is
 * allowed, one millisecond past it is rejected.
 */
export function customCycleTooLong(start: Date, end: Date): boolean {
  const lengthMs = end.getTime() - start.getTime();
  return lengthMs > CUSTOM_CYCLE_MAX_DAYS * 24 * 60 * 60 * 1000;
}
