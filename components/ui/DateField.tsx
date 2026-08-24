"use client";

/**
 * Date-only field backed by the SAME calendar popover the post planner uses
 * (DateTimePicker, in `dateOnly` mode). Use it anywhere a plain `YYYY-MM-DD`
 * date is picked — e.g. the to-do editors — so the UX matches the planner's
 * scheduler instead of the browser's native `<input type="date">`.
 *
 * Value contract: this wrapper speaks `YYYY-MM-DD` (the wall-clock calendar day,
 * exactly what a native date input emits), while DateTimePicker speaks
 * `YYYY-MM-DDTHH:MM`. We bridge by appending/stripping a `T00:00`. Because both
 * sides stay in LOCAL calendar-day space and we only ever keep the date part,
 * there is no UTC off-by-one: the day the user clicks is the day stored.
 */
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import { toDateTimeValue, fromDateTimeValue } from "@/lib/date-only";

// Re-export so callers get the field + the "today" helper from one import.
export { todayLocalISODate } from "@/lib/date-only";

interface DateFieldProps {
  /** `YYYY-MM-DD` or "" for empty. */
  readonly value: string;
  /** Emits `YYYY-MM-DD`, or "" when cleared. */
  readonly onChange: (value: string) => void;
  readonly className?: string;
  readonly size?: "default" | "sm";
  readonly placeholder?: string;
  /** To-dos can be backdated/overdue, so past days are selectable by default. */
  readonly allowPast?: boolean;
  readonly disabled?: boolean;
  /** Earliest selectable day, `YYYY-MM-DD`. */
  readonly min?: string;
  /** Latest selectable day, `YYYY-MM-DD`. */
  readonly max?: string;
  /** Accessible name for the trigger button. */
  readonly ariaLabel?: string;
}

export function DateField({
  value,
  onChange,
  className,
  size,
  placeholder = "Pick a date",
  allowPast = true,
  disabled,
  min,
  max,
  ariaLabel,
}: DateFieldProps) {
  return (
    <DateTimePicker
      value={toDateTimeValue(value)}
      onChange={(v) => onChange(fromDateTimeValue(v))}
      dateOnly
      allowPast={allowPast}
      min={toDateTimeValue(min ?? "") || undefined}
      max={toDateTimeValue(max ?? "") || undefined}
      disabled={disabled}
      triggerAriaLabel={ariaLabel}
      className={className}
      size={size}
      placeholder={placeholder}
    />
  );
}
