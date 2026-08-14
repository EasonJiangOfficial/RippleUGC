// @vitest-environment jsdom
/**
 * WorkspaceDistributionChart — the three non-chart states are the point.
 *
 * Anyone can draw bars from a full payload. What makes a histogram honest is
 * refusing to draw one when the sample is too small to mean anything, and
 * saying "nothing here" in the same words the rest of the page uses. Both are
 * asserted; so is the raw-count list, because a bar you must hover to read is
 * not a number anyone can glance at.
 *
 * recharts measures its parent, and jsdom has no layout, so the SVG itself
 * never paints here. Everything asserted below lives OUTSIDE the responsive
 * container by design — the title, the sample count, and the ruled list.
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { WorkspaceDistributionChart } from "@/components/workspace/dashboard/WorkspaceDistributionChart";
import { MIN_DISTRIBUTION_SAMPLES } from "@/lib/editor/edit-distribution";
import type { WorkspaceDistribution } from "@/components/workspace/dashboard/types";

afterEach(cleanup);

const FULL: WorkspaceDistribution = {
  buckets: [
    { label: "< 1h", count: 4 },
    { label: "1–2h", count: 6 },
    { label: "2–3h", count: 2 },
    { label: "3h+", count: 1 },
  ],
  sampleCount: 13,
};

const EMPTY: WorkspaceDistribution = {
  buckets: FULL.buckets.map((b) => ({ ...b, count: 0 })),
  sampleCount: 0,
};

const THIN: WorkspaceDistribution = {
  buckets: [
    { label: "< 1h", count: 1 },
    { label: "1–2h", count: 2 },
    { label: "2–3h", count: 0 },
    { label: "3h+", count: 0 },
  ],
  sampleCount: 3,
};

describe("WorkspaceDistributionChart — populated", () => {
  it("prints every bucket's RAW count alongside the bars", () => {
    render(
      <WorkspaceDistributionChart
        title="Edit time spread — net of breaks (30d)"
        distribution={FULL}
      />,
    );
    for (const bucket of FULL.buckets) {
      expect(screen.getByText(bucket.label)).toBeInTheDocument();
      expect(screen.getByText(String(bucket.count))).toBeInTheDocument();
    }
  });

  it("states the sample size rather than implying the whole period is drawn", () => {
    render(
      <WorkspaceDistributionChart title="Edit time spread (30d)" distribution={FULL} />,
    );
    expect(screen.getByText("13 finished edits")).toBeInTheDocument();
  });
});

describe("WorkspaceDistributionChart — honest empty state", () => {
  it("uses the SAME wording as the rest of the page for no data", () => {
    // The trend chart and the queue donut both say exactly this. A second
    // phrasing here would read as a different, vaguer kind of nothing.
    render(
      <WorkspaceDistributionChart title="Revisions per edit (7d)" distribution={EMPTY} />,
    );
    expect(screen.getByText("No data for this period")).toBeInTheDocument();
  });

  it("draws no bucket rows at all when there is nothing to describe", () => {
    render(
      <WorkspaceDistributionChart title="Revisions per edit (7d)" distribution={EMPTY} />,
    );
    // Zero-height bars plus a list of zeros is a chart pretending to have data.
    expect(screen.queryByText("< 1h")).toBeNull();
  });

  it("treats a missing distribution as empty, never as a crash", () => {
    render(<WorkspaceDistributionChart title="Revisions per edit (7d)" distribution={null} />);
    expect(screen.getByText("No data for this period")).toBeInTheDocument();
  });
});

describe("WorkspaceDistributionChart — thin sample", () => {
  it("declines to draw a shape from 3 observations and says why", () => {
    render(
      <WorkspaceDistributionChart title="Edit time spread (30d)" distribution={THIN} />,
    );
    expect(screen.getByText("Not enough data to show a spread yet.")).toBeInTheDocument();
    expect(
      screen.getByText(`3 of ${MIN_DISTRIBUTION_SAMPLES} finished edits needed`),
    ).toBeInTheDocument();
  });

  it("hides the bucket list too — a thin sample must not leak out as a table of bars", () => {
    render(
      <WorkspaceDistributionChart title="Edit time spread (30d)" distribution={THIN} />,
    );
    expect(screen.queryByText("2–3h")).toBeNull();
    expect(screen.queryByText("No data for this period")).toBeNull();
  });

  it("draws as soon as the sample reaches the floor — the boundary is inclusive", () => {
    const atFloor: WorkspaceDistribution = {
      buckets: [
        { label: "< 1h", count: MIN_DISTRIBUTION_SAMPLES },
        { label: "1–2h", count: 0 },
        { label: "2–3h", count: 0 },
        { label: "3h+", count: 0 },
      ],
      sampleCount: MIN_DISTRIBUTION_SAMPLES,
    };
    render(
      <WorkspaceDistributionChart title="Edit time spread (30d)" distribution={atFloor} />,
    );
    expect(screen.queryByText("Not enough data to show a spread yet.")).toBeNull();
    expect(screen.getByText("2–3h")).toBeInTheDocument();
  });
});

describe("WorkspaceDistributionChart — loading", () => {
  it("shows a STATIC placeholder, never a spinning/pulsing one", () => {
    const { container } = render(
      <WorkspaceDistributionChart
        title="Edit time spread (30d)"
        distribution={FULL}
        loading
      />,
    );
    const busy = container.querySelector('[aria-busy="true"]');
    expect(busy).toBeTruthy();
    // `animate-spin` is banned outside RippleLoader, and an infinite
    // `animate-pulse` fails the design-language audit.
    expect(container.innerHTML).not.toContain("animate-");
    expect(screen.queryByText("< 1h")).toBeNull();
  });
});
