// @vitest-environment jsdom
/**
 * UnifiedEarningsChart — the finances page's ONE chart for both income views.
 *
 * Locks the owner's ask: the Current and Projected series are BOTH always
 * rendered, and the income-view toggle flips which one is highlighted
 * (emerald/blue) while the other dims to grey. Asserted on the REAL recharts
 * SVG output (only ResponsiveContainer is stubbed — jsdom has no layout, so
 * the chart gets explicit dimensions) via stroke/opacity attributes.
 *
 * Also locks: the legend doubles as the view switcher (same handler as the
 * segmented control), the projected line is dashed (estimates must never
 * read as recorded earnings), and the bonus series only renders when a
 * bonus exists.
 */
import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import {
  UnifiedEarningsChart,
  UnifiedTooltip,
  UNIFIED_CHART_COLORS,
} from "@/components/finances/UnifiedEarningsChart";
import type { UnifiedChartPoint } from "@/lib/finances/earnings-report";

// Real recharts, but ResponsiveContainer measures the DOM (always 0×0 in
// jsdom) — replace just it with a fixed-size passthrough so the actual
// chart/areas/axes render real SVG.
vi.mock("recharts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("recharts")>();
  const ReactLib = await import("react");
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactElement }) =>
      ReactLib.cloneElement(children, { width: 600, height: 300 } as never),
  };
});

const POINTS: UnifiedChartPoint[] = [
  { ts: 1, week: "Jun 1", earnings: 15, bonus: 0, projected: 350 },
  { ts: 2, week: "Jun 8", earnings: 20, bonus: 0, projected: 350 },
  // A future bucket: no actuals yet, projection continues.
  { ts: 3, week: "Jun 15", earnings: null, bonus: null, projected: 100 },
];

function curveOf(container: HTMLElement, series: string): SVGPathElement {
  const path = container.querySelector(
    `.${series} path.recharts-area-curve`,
  ) as SVGPathElement | null;
  expect(path).not.toBeNull();
  return path!;
}

function fillOf(container: HTMLElement, series: string): SVGPathElement {
  const path = container.querySelector(
    `.${series} path.recharts-area-area`,
  ) as SVGPathElement | null;
  expect(path).not.toBeNull();
  return path!;
}

describe("UnifiedEarningsChart", () => {
  it("renders BOTH series on the Current view — current highlighted, projected dimmed grey", () => {
    const { container } = render(
      <UnifiedEarningsChart data={POINTS} view="current" onViewChange={() => {}} />,
    );

    const earnings = curveOf(container, "series-earnings");
    expect(earnings.getAttribute("stroke")).toBe(UNIFIED_CHART_COLORS.current);
    expect(earnings.getAttribute("stroke-opacity")).toBe("1");

    const projected = curveOf(container, "series-projected");
    expect(projected.getAttribute("stroke")).toBe(UNIFIED_CHART_COLORS.dimmed);
    expect(projected.getAttribute("stroke-opacity")).toBe("0.45");
    // Dashed estimate, no area fill while dimmed.
    expect(projected.getAttribute("stroke-dasharray")).toBe("6 4");
    expect(fillOf(container, "series-projected").getAttribute("fill-opacity")).toBe("0");
  });

  it("switching to Projected flips the highlight: projected bold blue, current dimmed", () => {
    const { container, rerender } = render(
      <UnifiedEarningsChart data={POINTS} view="current" onViewChange={() => {}} />,
    );
    rerender(
      <UnifiedEarningsChart data={POINTS} view="projected" onViewChange={() => {}} />,
    );

    const projected = curveOf(container, "series-projected");
    expect(projected.getAttribute("stroke")).toBe(UNIFIED_CHART_COLORS.projected);
    expect(projected.getAttribute("stroke-opacity")).toBe("1");
    expect(projected.getAttribute("stroke-width")).toBe("2.5");
    // The blue gradient fill turns on with the highlight.
    expect(fillOf(container, "series-projected").getAttribute("fill-opacity")).toBe("1");

    const earnings = curveOf(container, "series-earnings");
    expect(earnings.getAttribute("stroke")).toBe(UNIFIED_CHART_COLORS.dimmed);
    expect(earnings.getAttribute("stroke-opacity")).toBe("0.45");
    expect(fillOf(container, "series-earnings").getAttribute("fill-opacity")).toBe("0.08");
  });

  it("legend reflects the selected view and clicking an entry switches it", () => {
    const onViewChange = vi.fn();
    const { getByRole } = render(
      <UnifiedEarningsChart data={POINTS} view="current" onViewChange={onViewChange} />,
    );

    const currentBtn = getByRole("button", { name: /current/i });
    const projectedBtn = getByRole("button", { name: /projected/i });
    expect(currentBtn.getAttribute("aria-pressed")).toBe("true");
    expect(projectedBtn.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(projectedBtn);
    expect(onViewChange).toHaveBeenCalledWith("projected");
    fireEvent.click(currentBtn);
    expect(onViewChange).toHaveBeenCalledWith("current");
  });

  it("renders the stacked bonus series only when a bonus exists", () => {
    const { container } = render(
      <UnifiedEarningsChart data={POINTS} view="current" onViewChange={() => {}} />,
    );
    expect(container.querySelector(".series-bonus")).toBeNull();

    const withBonus = POINTS.map((p, i) =>
      i === 1 ? { ...p, bonus: 30 } : p,
    );
    const { container: bonusContainer } = render(
      <UnifiedEarningsChart data={withBonus} view="current" onViewChange={() => {}} />,
    );
    expect(bonusContainer.querySelector(".series-bonus")).not.toBeNull();
    expect(curveOf(bonusContainer, "series-bonus").getAttribute("stroke")).toBe(
      UNIFIED_CHART_COLORS.bonus,
    );
  });

  it("renders a single-bucket dataset without crashing (degenerate period)", () => {
    const single: UnifiedChartPoint[] = [
      { ts: 1, week: "Jun 10", earnings: 12, bonus: 0, projected: 25 },
    ];
    const { container } = render(
      <UnifiedEarningsChart data={single} view="projected" onViewChange={() => {}} />,
    );
    expect(container.querySelector(".series-projected")).not.toBeNull();
  });

  describe("UnifiedTooltip theming (dark-mode contrast)", () => {
    // Bug: the tooltip card used `bg-white/95 dark:bg-[var(--background)]` —
    // a hardcoded light background in light mode, and the PAGE's own
    // background (not an elevated surface) in dark mode, so in dark theme
    // the tooltip blended into the page behind the chart instead of reading
    // as a raised card (reported: "invisible" tooltip on /finances). The
    // house pattern (CampaignViewsChart's Tooltip contentStyle,
    // CampaignsPageContent's CustomTooltip) uses `var(--surface)` — already
    // theme-aware, no light/dark split needed.
    const payload = [{ dataKey: "earnings", value: 12.5, color: "#34d399" }];

    it("uses the theme-aware --surface background, not a hardcoded light color or the page background", () => {
      const { container } = render(
        <UnifiedTooltip active payload={payload} label="Jun 1" view="current" />,
      );
      const card = container.firstElementChild as HTMLElement;
      expect(card).not.toBeNull();
      expect(card.className).toContain("var(--surface)");
      expect(card.className).not.toMatch(/bg-white/);
      expect(card.className).not.toContain("var(--background)");
    });
  });
});
