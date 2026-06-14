// @vitest-environment jsdom
/**
 * Pins the fix: the Post Planner "Total Views" KPI is scoped to the selected
 * range (7d/30d/90d) and UPDATES when the range toggles. It previously summed
 * ALL entries (all-time) with no timeRange dependency, so it stayed frozen
 * across range changes.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { subDays } from "date-fns";

// recharts is jsdom-hostile (needs layout) — stub to inert boxes.
vi.mock("recharts", () => {
  const React = require("react");
  const Box = ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children);
  const Nothing = () => null;
  return {
    ResponsiveContainer: Box,
    AreaChart: Box,
    Area: Nothing,
    XAxis: Nothing,
    YAxis: Nothing,
    CartesianGrid: Nothing,
    Tooltip: Nothing,
  };
});

import { PerformanceGraph } from "@/components/posts/PerformanceGraph";

/** Entries at 1 / 15 / 60 days ago so each range window includes a different set. */
function graphEntries() {
  const iso = (daysAgo: number) => subDays(new Date(), daysAgo).toISOString();
  return [
    { date: iso(1), status: "PUBLISHED", views: 100, source: "synced" }, // in 7d, 30d, 90d
    { date: iso(15), status: "PUBLISHED", views: 1000, source: "synced" }, // in 30d, 90d
    { date: iso(60), status: "PUBLISHED", views: 10000, source: "synced" }, // 90d only
  ];
}

/** Read the value rendered under the "Total Views" label. */
function totalViewsText(): string {
  const label = screen.getByText("Total Views");
  const block = label.parentElement as HTMLElement;
  return within(block).getByText(/[\d.]+[KM]?/).textContent ?? "";
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: true, json: async () => graphEntries() }),
  );
});

describe("PerformanceGraph — Total Views is range-scoped", () => {
  it("defaults to 30d (sums the last 30 days only, not all-time)", async () => {
    render(<PerformanceGraph />);
    // 30d window = day-1 (100) + day-15 (1000) = 1.1K — NOT the all-time 11.1K.
    await waitFor(() => expect(totalViewsText()).toBe("1.1K"));
  });

  it("updates when the range toggles 30d → 7d → 90d", async () => {
    render(<PerformanceGraph />);
    await waitFor(() => expect(totalViewsText()).toBe("1.1K"));

    // 7d window = only day-1 (100).
    fireEvent.click(screen.getByText("7d"));
    await waitFor(() => expect(totalViewsText()).toBe("100"));

    // 90d window = day-1 + day-15 + day-60 = 11.1K.
    fireEvent.click(screen.getByText("90d"));
    await waitFor(() => expect(totalViewsText()).toBe("11.1K"));
  });
});
