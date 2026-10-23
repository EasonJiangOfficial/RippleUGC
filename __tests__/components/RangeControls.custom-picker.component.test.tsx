// @vitest-environment jsdom
/**
 * The custom range's From/To fields are the app's OWN calendar, not the
 * browser's.
 *
 * Owner 2026-08-24: *"for custom time on dashboard use calendar component"*.
 * The From / To fields used to be raw `<input type="date">`, which renders the
 * OS picker with an `mm/dd/yyyy` mask and looks nothing like the app. They now
 * go through `DateField` → `DateTimePicker` — the same popover the post
 * planner uses.
 *
 * `CustomRangePicker` is SHARED: the creator analytics page, brand Top Videos,
 * brand Top Creators and the brand Overview tiles all render this one
 * component, so pinning it here covers every one of them. The other suites
 * stub `DateField` (they are testing range wiring, not the picker); this file
 * renders the REAL thing, which is what makes "no native date input" a claim
 * about the shipped UI rather than about a stub.
 *
 * Also pinned: the equal-width `fill` mode of `SegmentedTabs`, added for the
 * Earnings stat tile (owner: *"this is weird spacing"*).
 */
import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

import {
  CustomRangePicker,
  SegmentedTabs,
} from "@/components/dashboard/RangeControls";

describe("<CustomRangePicker /> — the app's calendar, not the OS one", () => {
  it("renders NO native date input", () => {
    render(
      <CustomRangePicker
        start="2026-01-01"
        end="2026-01-31"
        onStart={vi.fn()}
        onEnd={vi.fn()}
      />,
    );
    expect(document.querySelector('input[type="date"]')).toBeNull();
    expect(document.querySelector('input[type="datetime-local"]')).toBeNull();
  });

  it("exposes both bounds as calendar TRIGGERS keeping their accessible names", () => {
    render(
      <CustomRangePicker
        start="2026-01-01"
        end="2026-01-31"
        onStart={vi.fn()}
        onEnd={vi.fn()}
      />,
    );
    const from = screen.getByRole("button", { name: "Custom range start" });
    const to = screen.getByRole("button", { name: "Custom range end" });
    // A popover trigger, not a text field — this is the visible difference.
    expect(from).toHaveAttribute("aria-haspopup", "dialog");
    expect(to).toHaveAttribute("aria-haspopup", "dialog");
  });

  it("opening a bound shows the in-app calendar dialog on the picked month", () => {
    render(
      <CustomRangePicker
        start="2026-01-15"
        end=""
        onStart={vi.fn()}
        onEnd={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Custom range start" }));
    const dialog = screen.getByRole("dialog", { name: "Choose a date" });
    expect(within(dialog).getByText("January 2026")).toBeInTheDocument();
  });

  it("clicking a day emits a plain YYYY-MM-DD, exactly as the native input did", () => {
    const onStart = vi.fn();
    render(
      <CustomRangePicker
        start="2026-01-15"
        end=""
        onStart={onStart}
        onEnd={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Custom range start" }));
    const dialog = screen.getByRole("dialog", { name: "Choose a date" });
    fireEvent.click(within(dialog).getByRole("button", { name: "8" }));
    expect(onStart).toHaveBeenCalledWith("2026-01-08");
  });

  it("the end bound still cannot precede the start bound", () => {
    render(
      <CustomRangePicker
        start="2026-01-15"
        end="2026-01-20"
        onStart={vi.fn()}
        onEnd={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Custom range end" }));
    const dialog = screen.getByRole("dialog", { name: "Choose a date" });
    // Before the start → disabled; the start day itself and later → selectable.
    expect(within(dialog).getByRole("button", { name: "14" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "15" })).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: "20" })).toBeEnabled();
  });
});

describe("<SegmentedTabs fill /> — equal segments, equal gaps", () => {
  const OPTIONS = [
    { value: "day", label: "Today" },
    { value: "month", label: "This month" },
    { value: "all", label: "All time" },
  ] as const;

  /**
   * The Earnings tile used `justify-between` over labels of very different
   * widths, so each gap was set by the LABEL lengths — "Today" hard left, a
   * wide hole, "This month" roughly centred, "All time" hard right — and
   * changing the selection reflowed the other two.
   */
  it("gives every segment the same width and never uses justify-between", () => {
    const { container } = render(
      <SegmentedTabs
        options={OPTIONS}
        value="day"
        onChange={vi.fn()}
        ariaLabel="Earnings range"
        fill
        size="xs"
      />,
    );
    const group = screen.getByRole("group", { name: "Earnings range" });
    expect(group.className).toContain("w-full");
    expect(group.className).not.toContain("justify-between");
    const buttons = within(group).getAllByRole("button");
    expect(buttons).toHaveLength(3);
    buttons.forEach((b) => {
      expect(b.className).toContain("flex-1");
      expect(b.className).toContain("basis-0");
      // ⛳ THE COMPACT GEOMETRY IS THE PROPERTY — it is what protects the stat
      // tile's truncation room. The TYPE SIZE is not this file's to pin: the
      // segment takes the shared `control` step (12px) like every other control
      // in the tree. This line said `text-[10px]` until 2026-08-26; that raw
      // size was an off-scale fourth type ladder the catch-up merge reinstated,
      // and RangeControls.tsx:89 explains at length why it is wrong. 10px is
      // the micro-caps treatment for quiet, NON-interactive labels.
      expect(b.className).toContain("px-1.5");
      expect(b.className).toContain("py-0.5");
      expect(b.className).toContain("text-control");
      expect(b.className).not.toContain("text-[10px]");
    });
    expect(container).toBeTruthy();
  });

  it("the segment classes do not change when the selection moves", () => {
    const shape = (el: HTMLElement) =>
      within(el)
        .getAllByRole("button")
        .map((b) =>
          b.className
            .split(/\s+/)
            .filter((c) => /^(flex-1|basis-0|px-|py-|text-\[)/.test(c))
            .sort()
            .join(" "),
        );

    const a = render(
      <SegmentedTabs
        options={OPTIONS}
        value="day"
        onChange={vi.fn()}
        ariaLabel="Earnings range"
        fill
        size="xs"
      />,
    );
    const first = shape(a.container as unknown as HTMLElement);
    a.unmount();

    const b = render(
      <SegmentedTabs
        options={OPTIONS}
        value="all"
        onChange={vi.fn()}
        ariaLabel="Earnings range"
        fill
        size="xs"
      />,
    );
    expect(shape(b.container as unknown as HTMLElement)).toEqual(first);
  });

  it("the default (non-fill) selector is untouched — shrink-to-label, no w-full", () => {
    render(
      <SegmentedTabs
        options={OPTIONS}
        value="day"
        onChange={vi.fn()}
        ariaLabel="Analytics range"
      />,
    );
    const group = screen.getByRole("group", { name: "Analytics range" });
    expect(group.className).toContain("flex-wrap");
    expect(group.className).not.toContain("w-full");
    within(group)
      .getAllByRole("button")
      .forEach((b) => {
        expect(b.className).not.toContain("flex-1");
        expect(b.className).toContain("text-xs");
      });
  });
});
