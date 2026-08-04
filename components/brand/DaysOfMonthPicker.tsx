"use client";

/**
 * DaysOfMonthPicker — chip grid (1–31) for the DAYS_OF_MONTH ("Specific days")
 * pay cadence. The brand toggles the days it pays on (e.g. 10, 20, 30); days
 * past a month's length clamp to its last day server-side. Shared by the brand
 * Settings "Payout Cycle" card and the payments-page pay-cycle settings block.
 */
import { cn } from "@/lib/utils";

interface DaysOfMonthPickerProps {
  /** Selected days of month (1–31), ascending. */
  value: number[];
  onChange: (days: number[]) => void;
  /**
   * Tighter padding/gaps for a density-conscious host card (the brand
   * Payments "Pay Cycle" card). Defaults to false so the brand Settings
   * "Payout Cycle" card — the other caller — renders unchanged. Cells stay
   * at h-8 (32px, the accessible tap-target floor) either way; only the
   * surrounding padding/gaps tighten.
   */
  dense?: boolean;
}

/**
 * Ordinal label for a day-of-month, e.g. 1 → "1st", 22 → "22nd". Exported
 * because the payments page's monthly-anchor selector carried a second,
 * byte-identical copy of it.
 */
export function ordinalOf(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

/** Human list of pay days, e.g. [10,20,30] → "10th, 20th & 30th". */
export function formatDayList(days: number[]): string {
  const ord = days.map(ordinalOf);
  if (ord.length <= 1) return ord[0] ?? "";
  return `${ord.slice(0, -1).join(", ")} & ${ord[ord.length - 1]}`;
}

export function DaysOfMonthPicker({
  value,
  onChange,
  dense = false,
}: DaysOfMonthPickerProps) {
  const toggle = (day: number) =>
    onChange(
      value.includes(day)
        ? value.filter((d) => d !== day)
        : [...value, day].sort((a, b) => a - b),
    );

  return (
    <div className={cn("border border-[var(--hairline)]", dense ? "p-3" : "p-4")}>
      <div
        className={cn(
          "flex items-center justify-between gap-3",
          dense ? "mb-2" : "mb-3",
        )}
      >
        <span className="font-mono text-micro uppercase text-themed-muted">
          Pay days of the month
        </span>
        <span className="font-mono text-micro tabular-nums text-themed-muted">
          {value.length} selected
        </span>
      </div>
      <div
        className={cn(
          "grid grid-cols-7 sm:grid-cols-10",
          dense ? "gap-1" : "gap-1.5",
        )}
      >
        {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => {
          const active = value.includes(day);
          return (
            <button
              key={day}
              type="button"
              aria-pressed={active}
              onClick={() => toggle(day)}
              className={cn(
                // Klein = selection. Both states carry a 1px border so the grid
                // never shifts by a pixel when a day is picked; in Night the
                // accent fill NEEDS that border (1.86:1 against the ground).
                "h-8 border font-mono text-mono-data tabular-nums transition-colors duration-state ease-state",
                active
                  ? "border-[var(--accent-fill-border)] bg-[var(--accent-fill)] text-[var(--accent-fill-label)]"
                  : "border-transparent surface-secondary text-themed-muted hover:text-themed",
              )}
            >
              {day}
            </button>
          );
        })}
      </div>
      <p className={cn("text-body-sm text-themed-dim", dense ? "mt-2" : "mt-3")}>
        {value.length > 0 ? (
          <span className="text-themed-muted">
            Pays on the {formatDayList(value)} each month.
          </span>
        ) : (
          "Pick the days you pay on (e.g. 10, 20, 30)."
        )}{" "}
        Days past a month&apos;s length use its last day — Feb has no 30th, so
        it pays on the 28th/29th.
      </p>
    </div>
  );
}
