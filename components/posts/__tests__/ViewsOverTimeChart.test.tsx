// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

// recharts is jsdom-hostile (needs real layout) — stub to inert boxes, but
// keep enough of Line's props visible (as a data-testid + data attributes)
// to assert on series count and point count without a real canvas.
vi.mock("recharts", () => {
  const React = require("react");
  const Box = ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children);
  const Nothing = () => null;
  const Line = (props: { data?: unknown[]; name?: string }) =>
    React.createElement("div", {
      "data-testid": "chart-line",
      "data-name": props.name,
      "data-points": props.data?.length ?? 0,
    });
  return {
    ResponsiveContainer: Box,
    LineChart: Box,
    Line,
    XAxis: Nothing,
    YAxis: Nothing,
    CartesianGrid: Nothing,
    Tooltip: Nothing,
  };
});

import { ViewsOverTimeChart } from "@/components/posts/ViewsOverTimeChart";

function point(daysAgo: number, views: number) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return { capturedAt: d.toISOString(), views };
}

describe("ViewsOverTimeChart", () => {
  it("renders a rising-curve series as a single Line with all its points", () => {
    render(
      <ViewsOverTimeChart
        series={[
          {
            id: "pp1",
            platform: "TIKTOK",
            username: "eason",
            points: [point(5, 10), point(3, 100), point(1, 500)],
          },
        ]}
      />,
    );

    expect(screen.getByText("Views over time")).toBeInTheDocument();
    const lines = screen.getAllByTestId("chart-line");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toHaveAttribute("data-points", "3");
    // Time-range chips render.
    expect(screen.getByText("7d")).toBeInTheDocument();
    expect(screen.getByText("30d")).toBeInTheDocument();
    expect(screen.getByText("All")).toBeInTheDocument();
  });

  it("renders one Line per platform for a multi-platform (unified) video, plus a legend", () => {
    render(
      <ViewsOverTimeChart
        series={[
          { id: "pp-ig", platform: "INSTAGRAM", username: "eason", points: [point(4, 5), point(1, 50)] },
          { id: "pp-tt", platform: "TIKTOK", username: "eason", points: [point(4, 1), point(1, 900)] },
        ]}
      />,
    );

    expect(screen.getAllByTestId("chart-line")).toHaveLength(2);
    expect(screen.getByText("INSTAGRAM · @eason")).toBeInTheDocument();
    expect(screen.getByText("TIKTOK · @eason")).toBeInTheDocument();
  });

  it("renders a flat (unchanged-views) series exactly like any other series with >=2 points", () => {
    render(
      <ViewsOverTimeChart
        series={[
          { id: "pp1", platform: "YOUTUBE", username: "eason", points: [point(20, 42), point(1, 42)] },
        ]}
      />,
    );

    expect(screen.getByText("Views over time")).toBeInTheDocument();
    expect(screen.getAllByTestId("chart-line")).toHaveLength(1);
  });

  it("shows the dated empty state for a single-point series (deploy-day seed only)", () => {
    render(
      <ViewsOverTimeChart
        series={[
          {
            id: "pp1",
            platform: "TIKTOK",
            username: "eason",
            points: [{ capturedAt: "2026-07-01T00:00:00.000Z", views: 0 }],
          },
        ]}
      />,
    );

    // Local-timezone-tolerant: the exact day label depends on the runner's
    // TZ (component formats in local time, matching PerformanceGraph), so
    // assert on the fixed parts rather than a hardcoded calendar day.
    expect(
      screen.getByText(/^View tracking started \w+ \d{1,2}, 2026\. History builds from here\.$/),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("chart-line")).not.toBeInTheDocument();
  });

  it("shows the undated empty state when there is no history at all", () => {
    render(
      <ViewsOverTimeChart series={[{ id: "pp1", platform: "TIKTOK", username: "eason", points: [] }]} />,
    );

    expect(
      screen.getByText("View tracking started. History builds from here."),
    ).toBeInTheDocument();
  });

  it("shows a loading skeleton instead of the empty state or chart", () => {
    render(<ViewsOverTimeChart series={[]} isLoading />);

    expect(screen.queryByText("Views over time")).not.toBeInTheDocument();
    expect(screen.queryByText(/View tracking started/)).not.toBeInTheDocument();
  });
});
