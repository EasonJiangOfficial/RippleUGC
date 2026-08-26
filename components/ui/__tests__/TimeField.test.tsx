// @vitest-environment jsdom
/**
 * TimeField — the replacement for the five native `<input type="time">`.
 *
 * THE ANCHOR NEVER LEAKS is the point of most of this. TimeField hangs `HH:MM`
 * off a fixed private day (`2000-01-01`) to reach a picker that speaks
 * `YYYY-MM-DDTHH:MM`. Neither the trigger nor the emitted value may ever show
 * it, and the calendar that would let a user CHANGE it must not be reachable.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

// NO toast mock, deliberately. The picker used to call `useToast()`
// unconditionally, which THROWS without a provider, so every test rendering a
// date or time field had to carry the mock above. It now reports the min-lead
// refusal inline instead, so this file renders the real thing with nothing
// above it — which is the assertion.
import { TimeField } from "@/components/ui/TimeField";

describe("TimeField", () => {
  it("shows the time in 12-hour form and never the anchor day", () => {
    render(<TimeField value="17:30" onChange={() => {}} ariaLabel="Shift end" />);
    const trigger = screen.getByRole("button", { name: "Shift end" });
    expect(trigger).toHaveTextContent("5:30 PM");
    expect(trigger.textContent).not.toContain("2000");
  });

  it("shows the placeholder, not a default time, when the value is empty", () => {
    render(
      <TimeField value="" onChange={() => {}} ariaLabel="Meeting time" placeholder="No set time" />,
    );
    expect(screen.getByRole("button", { name: "Meeting time" })).toHaveTextContent(
      "No set time",
    );
  });

  it("opens straight onto the time face — no calendar, no date tab", () => {
    render(<TimeField value="09:00" onChange={() => {}} ariaLabel="Shift start" />);
    fireEvent.click(screen.getByRole("button", { name: "Shift start" }));

    const dialog = screen.getByRole("dialog", { name: "Choose a time" });
    expect(dialog).toBeInTheDocument();
    // The AM/PM toggle is the time face; a "Date" tab would mean the calendar.
    expect(screen.getByRole("button", { name: "AM" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Date" })).not.toBeInTheDocument();
    // Quick picks are date+time shortcuts and have no meaning here.
    expect(screen.queryByText("Tomorrow 9 AM")).not.toBeInTheDocument();
  });

  it("emits a bare HH:MM, never the anchored datetime", () => {
    const onChange = vi.fn();
    render(<TimeField value="09:00" onChange={onChange} ariaLabel="Shift start" />);
    fireEvent.click(screen.getByRole("button", { name: "Shift start" }));
    fireEvent.click(screen.getByRole("button", { name: "PM" }));

    expect(onChange).toHaveBeenCalledWith("21:00");
  });

  it("accepts a past time — a recurring wall-clock time has no day to be late for", () => {
    // With `allowPast` unset the picker clamps to "now", which would make an
    // early-morning shift start unselectable every afternoon.
    const onChange = vi.fn();
    render(<TimeField value="23:00" onChange={onChange} ariaLabel="Shift end" />);
    fireEvent.click(screen.getByRole("button", { name: "Shift end" }));
    fireEvent.click(screen.getByRole("button", { name: "AM" }));

    expect(onChange).toHaveBeenCalledWith("11:00");
  });
});
