/**
 * Test double for `components/ui/DateField`.
 *
 * The real field is the calendar popover (DateTimePicker in `dateOnly` mode):
 * a button that portals a month grid, animated by framer-motion. Unit tests
 * that only care about what a form SUBMITS should not have to open a popover
 * and click the right day cell — that couples every payload assertion to the
 * picker's internal markup, which is exactly the churn this mock avoids.
 *
 * It renders a plain text input carrying the same `YYYY-MM-DD` value contract,
 * so `fireEvent.change(field, { target: { value: "2026-07-03" } })` reads as
 * "the user picked that day". Tests of the PICKER itself must not use this —
 * they render the real component.
 *
 * Note it renders `type="text"`, never `type="date"`: the point of the change
 * this mock accompanies is that no native OS date picker survives anywhere,
 * and a mock that reintroduced one would let a test claim to prove the
 * opposite of what shipped.
 *
 * Usage — the factory must import this module, because `vi.mock` is hoisted
 * above any file-level import:
 *
 *     vi.mock("@/components/ui/DateField", async () =>
 *       await import("@/__tests__/helpers/date-field-mock"),
 *     );
 *
 * Query it by the call site's `ariaLabel`, or by `data-testid="date-field"`
 * when the field has no accessible name of its own.
 */
import React from "react";

export { todayLocalISODate } from "@/lib/date-only";

export function DateField({
  value,
  onChange,
  placeholder,
  ariaLabel,
  disabled,
  min,
  max,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  min?: string;
  max?: string;
  className?: string;
  size?: "default" | "sm";
  allowPast?: boolean;
}) {
  return (
    <input
      type="text"
      data-testid="date-field"
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={value}
      disabled={disabled}
      data-min={min}
      data-max={max}
      className={className}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
