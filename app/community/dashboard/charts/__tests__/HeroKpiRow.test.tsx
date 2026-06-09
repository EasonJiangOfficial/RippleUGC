// @vitest-environment jsdom
/**
 * Component tests for HeroKpiRow — the shared hero KPI strip used by BOTH the
 * community dashboard (4 tiles: Members · Videos · Views · Earnings) and the
 * brand dashboard (the same 4 PLUS a brand-only CPM tile).
 *
 * Pinned:
 *  - Community variant (no `showCpm`) renders EXACTLY the 4 original tiles — no
 *    CPM — so the community dashboard is unchanged (the new feature is opt-in).
 *  - Brand variant (`showCpm`) appends a CPM tile = Total Paid ÷ Views × 1000.
 *  - CPM renders "—" when there are no views (no divide-by-zero).
 *
 * framer-motion is mocked to plain elements so the real render logic runs.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { HeroKpiRow } from "@/app/community/dashboard/charts/HeroKpiRow";
import type { HeroKpis, KpiDelta } from "@/lib/community/dashboard-types";

vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, whileTap, ...rest } = props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

const flat: KpiDelta = { current: 0, previous: 0, deltaPct: null, direction: "flat" };

function hero(over: Partial<HeroKpis> = {}): HeroKpis {
  return {
    totalMembers: 5,
    totalVideos: 20,
    totalViews: 100_000,
    totalEarnings: 500,
    deltas: { members: flat, videos: flat, views: flat, earnings: flat },
    ...over,
  };
}

/** Eyebrow labels of the rendered KPI tiles. */
function tileLabels(): string[] {
  return screen
    .getAllByText(/^(Members|Videos|Views|Earnings|CPM)$/)
    .map((el) => el.textContent ?? "");
}

describe("HeroKpiRow", () => {
  it("community variant renders the 4 original tiles and NO CPM", () => {
    render(<HeroKpiRow hero={hero()} />);
    const labels = tileLabels();
    expect(labels).toEqual(["Members", "Videos", "Views", "Earnings"]);
    expect(screen.queryByText("CPM")).toBeNull();
  });

  it("brand variant (showCpm) appends a CPM tile", () => {
    render(<HeroKpiRow hero={hero()} showCpm />);
    const labels = tileLabels();
    expect(labels).toEqual(["Members", "Videos", "Views", "Earnings", "CPM"]);
  });

  it("CPM = Total Paid ÷ Views × 1000 ($500 / 100k → $5.00)", () => {
    render(<HeroKpiRow hero={hero({ totalEarnings: 500, totalViews: 100_000 })} showCpm />);
    expect(screen.getByText("$5.00")).toBeTruthy();
    expect(screen.getByText("cost per 1K views")).toBeTruthy();
  });

  it("CPM renders '—' when there are no views (no divide-by-zero)", () => {
    render(<HeroKpiRow hero={hero({ totalEarnings: 500, totalViews: 0 })} showCpm />);
    expect(screen.getByText("—")).toBeTruthy();
  });
});
