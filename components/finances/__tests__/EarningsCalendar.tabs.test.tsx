// @vitest-environment jsdom
/**
 * EarningsCalendarView tabs — Calendar | Over time only switch presentation.
 * Same model, no extra fetch.
 */
import React from "react";
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen , within } from "@testing-library/react";

vi.mock("framer-motion", () => {
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileHover, whileTap, ...rest } =
            props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

import { EarningsCalendarView } from "@/components/finances/EarningsCalendar";
import { buildEarningsCalendar } from "@/lib/finances/earnings-calendar";

const MODEL = buildEarningsCalendar({
  rows: [
    {
      campaignId: "deal-1",
      campaignName: "Glow Serum",
      description: "hook take",
      postedAt: "2026-08-03T14:00:00",
      totalViews: 412,
      basePay: 0,
      cpm: 0,
      bonus: 0,
      totalEarned: 25,
      tier: null,
      excluded: false,
    },
  ],
  lines: [],
  month: "2026-08",
  now: new Date("2026-08-24T18:00:00"),
  thisMonth: 25,
  avgPerVideo: 25,
});

describe("EarningsCalendarView tabs", () => {
  it("defaults to Calendar and swaps to Over time without changing the model", () => {
    render(
      <EarningsCalendarView
        model={MODEL}
        month="2026-08"
        canPrev
        canNext={false}
        onPrev={() => undefined}
        onNext={() => undefined}
        overTime={<div>Trend fixture</div>}
      />,
    );

    expect(screen.getByText("Earnings calendar")).toBeInTheDocument();
    expect(screen.getByText("By UGC Deal in Aug 2026")).toBeInTheDocument();
    expect(screen.queryByText("Trend fixture")).toBeNull();

    fireEvent.click(
      within(screen.getByRole("group", { name: "Earnings view" })).getByRole("button", {
        name: "Over time",
      }),
    );

    expect(screen.getByText("Earnings over time")).toBeInTheDocument();
    expect(screen.getByText("Trend fixture")).toBeInTheDocument();
    expect(screen.queryByText("By UGC Deal in Aug 2026")).toBeNull();
    expect(screen.queryByLabelText("Previous month")).toBeNull();
  });

  it("keeps the month pager narrow below sm so the title is not truncated at 390px", () => {
    render(
      <EarningsCalendarView
        model={MODEL}
        month="2026-08"
        canPrev
        canNext={false}
        onPrev={() => undefined}
        onNext={() => undefined}
      />,
    );
    const prev = screen.getByLabelText("Previous month");
    const label = prev.nextElementSibling as HTMLElement;
    // The fixed label width and the 28px button width apply only from `sm` up.
    expect(label.className.split(/\s+/)).not.toContain("min-w-[4.75rem]");
    expect(label.className).toContain("sm:min-w-[4.75rem]");
    expect(prev.className.split(/\s+/)).not.toContain("w-7");
  });
});

describe("EarningsCalendarView day video count", () => {
  it("keeps the count icon visible at every width (never a bare digit on mobile)", () => {
    render(
      <EarningsCalendarView
        model={MODEL}
        month="2026-08"
        canPrev
        canNext={false}
        onPrev={() => undefined}
        onNext={() => undefined}
      />,
    );
    const count = screen.getByTitle(/post/i);
    expect(count).toHaveTextContent("1");
    const icon = count.querySelector("svg");
    expect(icon).not.toBeNull();
    expect(icon!.getAttribute("class") ?? "").not.toMatch(/(^|\s)hidden(\s|$)/);
  });
});
