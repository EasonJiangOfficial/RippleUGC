"use client";

/**
 * Time-only field backed by the SAME popover the post planner uses
 * (DateTimePicker, in `timeOnly` mode). Use it anywhere a plain `HH:MM`
 * wall-clock time is picked — VA shifts, auto-post slots, a weekly meeting —
 * so the UX matches the planner instead of the browser's native
 * `<input type="time">`.
 *
 * WHY NOT THE NATIVE INPUT. It is the same defect the native calendar had, one
 * control over: the value, the trigger glyph and the drop-down are all painted
 * by the browser, so none of them answer to a theme token. Photographed in
 * both themes at 1440 and 390 before the swap: the native control shows a
 * zero-padded `09:00 AM`, a `::-webkit-calendar-picker-indicator` clock we do
 * not draw, and — the sharpest one — `--:-- --` when empty, where the weekly
 * meeting field wants to say "No set time". The owner reported the calendar
 * version of this three separate times. `__tests__/
 * no-native-date-inputs.guard.test.ts` now fails on `type="time"` too, so a
 * fresh one cannot land green.
 *
 * Value contract: this wrapper speaks `HH:MM` (24-hour, exactly what a native
 * time input emits), while DateTimePicker speaks `YYYY-MM-DDTHH:MM`. We bridge
 * with a fixed private anchor day that is never displayed — see
 * `lib/time-only.ts`.
 */
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import { toDateTimeValue, toTimeInputValue } from "@/lib/time-only";

interface TimeFieldProps {
  /** `HH:MM` (24-hour) or "" for empty. */
  readonly value: string;
  /** Emits `HH:MM` (24-hour), or "" when cleared. */
  readonly onChange: (value: string) => void;
  readonly className?: string;
  readonly size?: "default" | "sm";
  readonly placeholder?: string;
  readonly disabled?: boolean;
  /** Accessible name for the trigger button. */
  readonly ariaLabel?: string;
}

export function TimeField({
  value,
  onChange,
  className,
  size,
  placeholder = "Pick a time",
  disabled,
  ariaLabel,
}: TimeFieldProps) {
  return (
    <DateTimePicker
      value={toDateTimeValue(value)}
      onChange={(v) => onChange(toTimeInputValue(v))}
      timeOnly
      // A recurring wall-clock time is never "in the past" — there is no day
      // to compare against. Without this the picker would refuse 9:00 AM for
      // the whole afternoon.
      allowPast
      disabled={disabled}
      triggerAriaLabel={ariaLabel}
      className={className}
      size={size}
      placeholder={placeholder}
    />
  );
}
