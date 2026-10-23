// @vitest-environment jsdom
/**
 * Owner, 2026-10-16: "it's changing and confirming without me clicking done".
 * The planner's date cell saves on every onChange, so each arrow press was a
 * reschedule. With `commitOnDone` the popover edits a draft and saves once.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { DateTimePicker } from "@/components/ui/DateTimePicker";

function localValue(d: Date): string {
  const p = (n: number) => n.toString().padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

const tomorrowAt9 = () => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d;
};

/** Opens the popover on its Time tab; the panel animates in, so wait for it. */
async function openTime() {
  fireEvent.click(screen.getByRole("button", { name: "Schedule" }));
  fireEvent.click(screen.getByRole("button", { name: /^Time$/ }));
  await screen.findByRole("button", { name: "Hour up" });
}

describe("DateTimePicker commitOnDone", () => {
  it("arrows change nothing until Done, then save once", async () => {
    const onChange = vi.fn();
    const at = tomorrowAt9();
    render(<DateTimePicker value={localValue(at)} onChange={onChange} minLeadMinutes={0} commitOnDone triggerAriaLabel="Schedule" />);
    await openTime();
    fireEvent.click(screen.getByRole("button", { name: "Hour up" }));
    fireEvent.click(screen.getByRole("button", { name: "Hour up" }));
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    const expected = new Date(at);
    expected.setHours(11);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(localValue(expected));
  });

  it("closing without Done discards the draft, and reopening shows the saved time", async () => {
    const onChange = vi.fn();
    render(<DateTimePicker value={localValue(tomorrowAt9())} onChange={onChange} minLeadMinutes={0} commitOnDone triggerAriaLabel="Schedule" />);
    await openTime();
    fireEvent.click(screen.getByRole("button", { name: "Hour up" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onChange).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Hour up" })).toBeNull());

    await openTime();
    expect((screen.getAllByRole("textbox")[0] as HTMLInputElement).value).toBe("09");
  });

  it("without commitOnDone the picker stays live (form callers)", async () => {
    const onChange = vi.fn();
    render(<DateTimePicker value={localValue(tomorrowAt9())} onChange={onChange} minLeadMinutes={0} triggerAriaLabel="Schedule" />);
    await openTime();
    fireEvent.click(screen.getByRole("button", { name: "Hour up" }));
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
