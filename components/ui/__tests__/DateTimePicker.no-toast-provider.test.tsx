// @vitest-environment jsdom
/**
 * DateTimePicker must render, and must refuse a too-soon time, with NO
 * ToastProvider above it.
 *
 * WHY. `__tests__/no-native-date-inputs.guard.test.ts` makes this picker the
 * only legal date or time control in `app/`, `components/` and `lib/`. It used
 * to call `useToast()` unconditionally, and `useToast` THROWS without a
 * provider — so the one mandated control could not be rendered standalone.
 * That was a real, recurring tax on tests (converting a single meeting-time
 * input took ten of CreatorInfoCard's tests down with "useToast must be used
 * within a ToastProvider"), and a landmine for any provider-less subtree.
 *
 * The refusal is now said inline on the popover, which is both a better place
 * for a validation message and removes the dependency. This file is the guard
 * on that: it mounts the picker bare and never mocks `@/lib/toast-context`.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { DateTimePicker } from "@/components/ui/DateTimePicker";

/** `YYYY-MM-DDTHH:MM` for a Date, in local time — the picker's value format. */
function localValue(d: Date): string {
  const p = (n: number) => n.toString().padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

describe("DateTimePicker without a ToastProvider", () => {
  it("renders bare, with no provider and no toast mock", () => {
    expect(() =>
      render(
        <DateTimePicker
          value=""
          onChange={() => {}}
          triggerAriaLabel="Schedule"
        />,
      ),
    ).not.toThrow();
    expect(screen.getByRole("button", { name: "Schedule" })).toBeTruthy();
  });

  it("says the min-lead refusal inline, and keeps the value unchanged", () => {
    const onChange = vi.fn();
    // A time already past today, so every quick pick that is too soon is
    // refused against a selected date the picker already holds.
    const now = new Date();
    render(
      <DateTimePicker
        value={localValue(now)}
        onChange={onChange}
        minLeadMinutes={600}
        triggerAriaLabel="Schedule"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Schedule" }));
    // "In 1 hour" is inside a 600-minute lead window, so it must be refused.
    fireEvent.click(screen.getByText("In 1 hour"));

    const alert = screen.getByTestId("datetime-lead-error");
    // 600 minutes is TEN HOURS, and that is how the refusal now says it —
    // "180 minutes" was how the boosted rail's 3-hour lead time (owner,
    // 2026-08-31) read out loud, which is not how anyone says three hours.
    expect(alert.textContent).toContain("at least 10 hours from now");
    // A lead that is not whole hours keeps saying minutes.
    expect(alert.textContent).not.toContain("600 minutes");
    // The refusal is the behaviour that matters; the message only explains it.
    expect(onChange).not.toHaveBeenCalled();
  });
});
