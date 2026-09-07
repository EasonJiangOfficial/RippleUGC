// @vitest-environment jsdom
/**
 * Q17 / the delivered-section move — `EditorDeliveredJobsPanel`.
 *
 * Two things are pinned here that the marketplace-board and queue-two-
 * sections suites don't cover:
 *
 *   1. "This should be in que if it isnt and also remove it from
 *      marketplace" (owner) — the section renders on /editor/queue, is
 *      absent when there is nothing delivered (no third empty card), and is
 *      EXPANDED by default (a native `<details open>`, not a second state var).
 *
 *      ⚠️ SUPERSEDED 2026-08-31. This used to pin `open === false`. Owner,
 *      2026-08-31, on the shipped section: *"It should be expanded by default.
 *      It shouldn't be collapsed"*. The `<details>` is kept so the editor can
 *      still fold it away, so the assertion flips rather than being deleted —
 *      the section must still BE a `<details>`, just an open one.
 *
 *   2. "for the posts delivered it should allow the editor to click on it
 *      and see the performance if the post was posted" (owner) — a delivered
 *      row opens the SAME slide-out the live rows use, and the THREE
 *      performance states are visibly distinct. The headline contract is
 *      the negative: NOT_POSTED must never render a zero-valued chart.
 *
 * recharts is jsdom-hostile (needs real layout) — mocked the same way
 * `ViewsOverTimeChart.test.tsx` mocks it, to inert boxes that still expose a
 * `chart-line` testid per series so "a chart rendered" is provable without a
 * canvas.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, within, fireEvent, waitFor } from "@testing-library/react";
import {
  EditorDeliveredJobsPanel,
  type EditorRequestPerformanceDto,
} from "@/components/editor/EditorMarketplaceBoard";
import { MY_DELIVERED, NOW } from "@/e2e/visual/fixtures/editor-marketplace";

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

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

/** An ISO timestamp `n` days before now — see the note at its call site. */
function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString();
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
});
afterEach(() => vi.unstubAllGlobals());

function renderPanel(
  props: Partial<Parameters<typeof EditorDeliveredJobsPanel>[0]> = {},
) {
  return render(
    <EditorDeliveredJobsPanel rows={MY_DELIVERED} now={NOW} {...props} />,
  );
}

describe("the section itself", () => {
  it("renders nothing when there is nothing delivered — no dangling empty card", () => {
    renderPanel({ rows: [] });
    expect(screen.queryByTestId("editor-queue-delivered")).toBeNull();
  });

  it("renders the section, WITH the count, expanded by default (owner 2026-08-31)", () => {
    renderPanel();
    const section = screen.getByTestId(
      "editor-queue-delivered",
    ) as HTMLDetailsElement;
    expect(section.textContent).toMatch(/delivered by you/i);
    expect(section.textContent).toMatch(`(${MY_DELIVERED.length})`);
    // Still a <details>, so the control exists — but it opens EXPANDED.
    expect(section.tagName).toBe("DETAILS");
    expect(section.open).toBe(true);
  });

  it("never accepts or renders a capacity/cap control — delivered work has none to show", () => {
    renderPanel();
    expect(screen.queryByTestId("editor-capacity-strip")).toBeNull();
    expect(screen.queryByTestId("editor-queue-marketplace-capacity")).toBeNull();
  });
});

describe("clicking a delivered row opens the shared slide-out", () => {
  it("opens editor-job-slideout on the SAME component the live rows use", () => {
    renderPanel();
    expect(screen.queryByTestId("editor-job-slideout")).toBeNull();

    fireEvent.click(screen.getByTestId("editor-open-delivered"));

    const slideout = screen.getByTestId("editor-job-slideout");
    expect(slideout.textContent).toMatch(new RegExp(MY_DELIVERED[0].title!, "i"));
  });

  it("offers no claim or deliver control from a delivered row's slide-out", () => {
    renderPanel();
    fireEvent.click(screen.getByTestId("editor-open-delivered"));
    expect(screen.queryByTestId("editor-slideout-claim-button")).toBeNull();
    expect(screen.queryByTestId("editor-open-deliver")).toBeNull();
  });
});

describe("Q17 — the three performance states, never conflated", () => {
  function withPerformance(result: EditorRequestPerformanceDto | null) {
    return vi.fn(async () => result);
  }

  it("LIVE — real performance renders via the SAME ViewsOverTimeChart the creator's own post page uses", async () => {
    const onLoadPerformance = withPerformance({
      state: "LIVE",
      series: [
        {
          id: "pp-1",
          platform: "TIKTOK",
          username: "nova",
          // RELATIVE, not two fixed dates. `ViewsOverTimeChart` opens on its
          // 30d range and DROPS points older than `subDays(new Date(), 30)`,
          // so the literals that used to sit here (2026-07-28 / 2026-07-30)
          // silently became one point once the wall clock passed 2026-08-27
          // and this case failed on `data-points` for a reason that has
          // nothing to do with the panel. Days ago, so it can never age out.
          points: [
            { capturedAt: daysAgo(3), views: 120 },
            { capturedAt: daysAgo(1), views: 980 },
          ],
        },
      ],
    });
    renderPanel({ onLoadPerformance });
    fireEvent.click(screen.getByTestId("editor-open-delivered"));

    expect(onLoadPerformance).toHaveBeenCalledWith(MY_DELIVERED[0].id);
    await waitFor(() =>
      expect(screen.getByText(/views over time/i)).toBeInTheDocument(),
    );
    const line = screen.getByTestId("chart-line");
    expect(line).toHaveAttribute("data-points", "2");
    expect(screen.queryByTestId("editor-performance-not-posted")).toBeNull();
    expect(screen.queryByTestId("editor-performance-no-post")).toBeNull();
  });

  it("NOT_POSTED — says so plainly, and renders NO chart at all (never a zero-valued one)", async () => {
    const onLoadPerformance = withPerformance({ state: "NOT_POSTED" });
    renderPanel({ onLoadPerformance });
    fireEvent.click(screen.getByTestId("editor-open-delivered"));

    await waitFor(() =>
      expect(screen.getByTestId("editor-performance-not-posted")).toBeInTheDocument(),
    );
    expect(
      screen.getByTestId("editor-performance-not-posted").textContent,
    ).toMatch(/has not posted this yet/i);
    // The headline contract: no chart, no Line, nothing views-shaped.
    expect(screen.queryByTestId("chart-line")).toBeNull();
    expect(screen.queryByText(/views over time/i)).toBeNull();
  });

  it("NO_POST — a distinct third state, not the same copy as NOT_POSTED", async () => {
    const onLoadPerformance = withPerformance({ state: "NO_POST" });
    renderPanel({ onLoadPerformance });
    fireEvent.click(screen.getByTestId("editor-open-delivered"));

    await waitFor(() =>
      expect(screen.getByTestId("editor-performance-no-post")).toBeInTheDocument(),
    );
    const notPostedCopy = "has not posted this yet";
    expect(screen.getByTestId("editor-performance-no-post").textContent).not.toMatch(
      new RegExp(notPostedCopy, "i"),
    );
    expect(screen.queryByTestId("chart-line")).toBeNull();
  });

  it("no onLoadPerformance wired ⇒ renders no performance block at all, not a default state", () => {
    renderPanel({ onLoadPerformance: undefined });
    fireEvent.click(screen.getByTestId("editor-open-delivered"));
    expect(screen.queryByTestId("editor-delivered-performance")).toBeNull();
  });

  it("a load failure surfaces its own message, distinct from all three states", async () => {
    const onLoadPerformance = withPerformance(null);
    renderPanel({ onLoadPerformance });
    fireEvent.click(screen.getByTestId("editor-open-delivered"));

    await waitFor(() =>
      expect(screen.getByTestId("editor-performance-error")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("editor-performance-not-posted")).toBeNull();
    expect(screen.queryByTestId("editor-performance-no-post")).toBeNull();
    expect(screen.queryByTestId("chart-line")).toBeNull();
  });
});
