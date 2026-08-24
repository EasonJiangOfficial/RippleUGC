// @vitest-environment jsdom
/**
 * The earnings chart must SAY it is empty, not draw an empty grid.
 *
 * OWNER, on /finances: "why is this not showing any data".
 *
 * The chart was honest and the data was right — 120 published posts, none of
 * them inside the selected window (the newest was 2026-07-12). What made it
 * read as breakage is that `buildUnifiedChartData` emits one point PER BUCKET,
 * and the weekly buckets tile ANY bounded period whether or not anything
 * landed in them. So `unifiedChartData.length > 0` was true, the panel
 * rendered, and the creator got 317px of gridlines, a $0–$4 y-axis and a flat
 * line on zero — with nothing anywhere saying why.
 *
 * Two things are required and both are asserted here:
 *   1. COLLAPSE. An empty panel must not reserve a chart's worth of scroll.
 *   2. EXPLAIN. It must name the reason ("no posts published in this window")
 *      rather than leaving a default blank that implies breakage.
 *
 * ⚠️ AND IT MUST NOT OVER-TRIGGER. A window with a PROJECTED series but no
 * earnings yet is not empty — the projection is real, forward-looking
 * information and the creator came here to read it. Collapsing that would
 * hide data, which is strictly worse than the bug being fixed.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { UnifiedEarningsChart } from "@/components/finances/UnifiedEarningsChart";
import type { UnifiedChartPoint } from "@/lib/finances/earnings-report";

// recharts measures with ResizeObserver, which jsdom does not implement.
class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", RO);

function buckets(
  values: ReadonlyArray<{
    earnings: number | null;
    bonus: number | null;
    projected: number;
  }>,
): UnifiedChartPoint[] {
  const start = Date.UTC(2026, 6, 20);
  const WEEK = 7 * 24 * 60 * 60 * 1000;
  return values.map((v, i) => ({
    ts: start + i * WEEK,
    week: `W${i}`,
    ...v,
  }));
}

const noop = () => {};

describe("UnifiedEarningsChart — the empty window", () => {
  it("[the regression] zero everywhere renders an explanation, not a grid", () => {
    const { container } = render(
      <UnifiedEarningsChart
        data={buckets([
          { earnings: 0, bonus: 0, projected: 0 },
          { earnings: 0, bonus: 0, projected: 0 },
          { earnings: 0, bonus: 0, projected: 0 },
        ])}
        view="current"
        onViewChange={noop}
      />,
    );

    // EXPLAIN — and say WHY, in the creator's terms.
    expect(
      screen.getByText(/no posts published in this window/i),
    ).toBeTruthy();

    // COLLAPSE — the fixed-height chart body is gone, not merely blank.
    expect(container.querySelector(".h-52")).toBeNull();
    expect(container.querySelector(".recharts-wrapper")).toBeNull();
  });

  it("null earnings (buckets entirely in the future) count as empty too", () => {
    render(
      <UnifiedEarningsChart
        data={buckets([
          { earnings: null, bonus: null, projected: 0 },
          { earnings: null, bonus: null, projected: 0 },
        ])}
        view="current"
        onViewChange={noop}
      />,
    );
    expect(
      screen.getByText(/no posts published in this window/i),
    ).toBeTruthy();
  });

  it("[does not over-trigger] real earnings keep the full chart", () => {
    const { container } = render(
      <UnifiedEarningsChart
        data={buckets([
          { earnings: 420.5, bonus: 0, projected: 380 },
          { earnings: 512.25, bonus: 150, projected: 500 },
        ])}
        view="current"
        onViewChange={noop}
      />,
    );
    expect(screen.queryByText(/no posts published in this window/i)).toBeNull();
    expect(container.querySelector(".h-52")).not.toBeNull();
  });

  it("[does not over-trigger] a bonus with no per-video earnings is still money", () => {
    const { container } = render(
      <UnifiedEarningsChart
        data={buckets([{ earnings: 0, bonus: 90, projected: 0 }])}
        view="current"
        onViewChange={noop}
      />,
    );
    expect(screen.queryByText(/no posts published in this window/i)).toBeNull();
    expect(container.querySelector(".h-52")).not.toBeNull();
  });

  it("[does not over-trigger] a projected-only window keeps its chart", () => {
    const { container } = render(
      <UnifiedEarningsChart
        data={buckets([
          { earnings: 0, bonus: 0, projected: 220 },
          { earnings: null, bonus: null, projected: 260 },
        ])}
        view="current"
        onViewChange={noop}
      />,
    );
    expect(screen.queryByText(/no posts published in this window/i)).toBeNull();
    expect(container.querySelector(".h-52")).not.toBeNull();
  });
});
