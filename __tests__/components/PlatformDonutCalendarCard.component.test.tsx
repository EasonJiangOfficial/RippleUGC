// @vitest-environment jsdom
/**
 * The Calendar tab of the platform-mix ChartCard
 * (components/dashboard/PlatformMixDonutCard.tsx).
 *
 * Two user-visible defects pinned here:
 *
 *  1. MONTH NAV JUMPED TO THE DEFAULT. The pager's enabled/disabled state is
 *     computed from the INDEX of the current month inside `months` — the list
 *     of months the series actually covers — but the click handlers stepped
 *     with calendar arithmetic (`nextMonthKey` / `prevMonthKey`). A month with
 *     no posts is absent from `months`, so stepping onto it tripped the
 *     "current month is out of range" effect, which snapped the card back to
 *     `defaultMonthKey`. With a gap in coverage, Next threw the user forward
 *     to the newest month instead of advancing one, and Prev could not move at
 *     all. Navigation must walk `months`, the same list the buttons are
 *     enabled from.
 *
 *  2. "TODAY" FROZE AT MOUNT. `now` was `useMemo(() => new Date(), [])`, so a
 *     dashboard left open across UTC midnight kept ringing yesterday's cell
 *     forever. The card is a long-lived surface; this is a real overnight tab.
 *
 * chart-kit is stubbed (recharts + framer-motion are irrelevant here and slow
 * in jsdom). MonthDayGrid / MonthPager / the month-grid maths are REAL — the
 * defects live in the wiring between them.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, within } from "@testing-library/react";

vi.mock("@/app/community/dashboard/charts/chart-kit", () => ({
  ChartCard: ({
    children,
    action,
  }: {
    children: React.ReactNode;
    action?: React.ReactNode;
  }) => (
    <div>
      {action}
      {children}
    </div>
  ),
  Donut: () => <div data-testid="donut" />,
  fmtCompact: (n: number) => String(n),
}));

import { PlatformDonutCalendarCard } from "@/components/dashboard/PlatformMixDonutCard";
import type { SeriesDay } from "@/lib/analytics/month-day-grid";

function daysOfMonth(month: string, count: number, value: number): SeriesDay[] {
  return Array.from({ length: count }, (_, i) => ({
    date: `${month}-${String(i + 1).padStart(2, "0")}`,
    value,
  }));
}

function renderCalendar(series: SeriesDay[]) {
  render(
    <PlatformDonutCalendarCard
      metric="views"
      slices={[]}
      total={0}
      chartEmpty={<div>no chart</div>}
      calendarEmpty={<div>no calendar</div>}
      calendarSeries={series}
      calendarHasData
      span="test span"
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /calendar/i }));
}

function heading(): string {
  return within(screen.getByRole("group", { name: "Month" }))
    .getByText(/\w{3} \d{4}/)
    .textContent!;
}

describe("PlatformDonutCalendarCard — month navigation over gaps", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-08-12T09:00:00.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // Coverage with two holes: Feb–Apr and Jun–Jul have no posts at all.
  const gapped = [
    ...daysOfMonth("2026-01", 31, 10),
    ...daysOfMonth("2026-05", 31, 20),
    ...daysOfMonth("2026-08", 12, 30),
  ];

  it("Next advances to the next COVERED month, not back to the default", () => {
    renderCalendar(gapped);
    expect(heading()).toBe("Aug 2026");

    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(heading()).toBe("May 2026");
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(heading()).toBe("Jan 2026");

    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(heading()).toBe("May 2026");
  });

  it("disables the pager at each end of the covered range", () => {
    renderCalendar(gapped);
    expect(screen.getByRole("button", { name: "Next month" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(heading()).toBe("Jan 2026");
    expect(screen.getByRole("button", { name: "Previous month" })).toBeDisabled();
  });
});

describe("PlatformDonutCalendarCard — today across UTC midnight", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-06-10T23:59:30.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function ringed(): string[] {
    return screen
      .getAllByRole("gridcell")
      .filter((c) => c.style.borderColor === "var(--color-primary)")
      .map((c) => c.getAttribute("aria-label")!.split(",")[0]!);
  }

  it("moves the today ring when the tab is left open past UTC midnight", () => {
    renderCalendar(daysOfMonth("2026-06", 30, 5));
    expect(ringed()).toEqual(["2026-06-10"]);

    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    expect(ringed()).toEqual(["2026-06-11"]);
  });
});
