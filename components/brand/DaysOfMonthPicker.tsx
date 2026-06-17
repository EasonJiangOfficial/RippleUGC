"use client";

/**
 * DaysOfMonthPicker — chip grid (1–31) for the DAYS_OF_MONTH ("Specific days")
 * pay cadence. The brand toggles the days it pays on (e.g. 10, 20, 30); days
 * past a month's length clamp to its last day server-side. Shared by the brand
 * Settings "Payout Cycle" card and the payments-page pay-cycle settings block.
 */

interface DaysOfMonthPickerProps {
  /** Selected days of month (1–31), ascending. */
  value: number[];
  onChange: (days: number[]) => void;
}

/** Ordinal label for a day-of-month, e.g. 1 → "1st", 22 → "22nd". */
function ordinalOf(n: number): string {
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

export function DaysOfMonthPicker({ value, onChange }: DaysOfMonthPickerProps) {
  const toggle = (day: number) =>
    onChange(
      value.includes(day)
        ? value.filter((d) => d !== day)
        : [...value, day].sort((a, b) => a - b),
    );

  return (
    <div className="rounded-xl border border-themed p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-themed-dim">
          Pay days of the month
        </span>
        <span className="text-[11px] tabular-nums text-themed-dim">
          {value.length} selected
        </span>
      </div>
      <div className="grid grid-cols-7 gap-1.5 sm:grid-cols-10">
        {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => {
          const active = value.includes(day);
          return (
            <button
              key={day}
              type="button"
              aria-pressed={active}
              onClick={() => toggle(day)}
              className={`h-8 rounded-lg text-xs font-medium tabular-nums transition-colors ${
                active
                  ? "bg-pink-500 text-white shadow-sm"
                  : "surface-secondary text-themed-muted hover:text-themed"
              }`}
            >
              {day}
            </button>
          );
        })}
      </div>
      <p className="mt-3 text-xs text-themed-dim">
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
