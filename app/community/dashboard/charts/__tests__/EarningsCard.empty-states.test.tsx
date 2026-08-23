// @vitest-environment jsdom
/**
 * "Earnings over time" empty states, end to end through the real card.
 *
 * The owner asked twice why this panel was blank. The data was correct: 120
 * published posts, none of them inside the trailing 30 days. The panel said
 * "No earnings in this window", which named no dates, did not mention that the
 * posts existed just outside them, and reserved a full-height card to say it.
 *
 * These three cases must render three different explanations, and an empty
 * card must collapse instead of holding a screenful of scroll.
 */
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("recharts", () => {
  const Passthrough = ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "recharts" }, children);
  const names = [
    "ResponsiveContainer",
    "AreaChart",
    "Area",
    "BarChart",
    "Bar",
    "LineChart",
    "Line",
    "XAxis",
    "YAxis",
    "CartesianGrid",
    "Tooltip",
    "Legend",
    "Cell",
    "PieChart",
    "Pie",
  ];
  return Object.fromEntries(names.map((n) => [n, Passthrough]));
});

vi.mock("framer-motion", () => {
  const cache = new Map<string, React.ComponentType<Record<string, unknown>>>();
  const make =
    (tag: string) =>
    ({ children, ...props }: Record<string, unknown>) => {
      const {
        initial,
        animate,
        exit,
        transition,
        whileHover,
        whileTap,
        ...rest
      } = props;
      return React.createElement(tag, rest, children as React.ReactNode);
    };
  return {
    motion: new Proxy(
      {},
      {
        get: (_t, tag: string) => {
          if (!cache.has(tag)) cache.set(tag, make(tag));
          return cache.get(tag);
        },
      },
    ),
    AnimatePresence: ({ children }: { children?: React.ReactNode }) =>
      children,
  };
});

import { EarningsCard } from "@/app/community/dashboard/charts/TrendsSection";
import { ChartCard, ChartEmpty } from "@/app/community/dashboard/charts/chart-kit";
import { DollarSign } from "lucide-react";

/** A zero-valued 30-day series: the chart itself is blank in every case. */
const FLAT = Array.from({ length: 30 }, (_, i) => ({
  date: `2026-08-${String(i + 1).padStart(2, "0")}`,
  earnings: 0,
}));

const SPAN = "last 30 days";

afterEach(cleanup);

describe("EarningsCard empty states", () => {
  it("case 1: a creator who has never published is told to publish", () => {
    render(
      <EarningsCard
        earnings={FLAT}
        span={SPAN}
        empty={{
          span: SPAN,
          lastPostedAt: null,
          postsInRange: 0,
        }}
      />,
    );
    expect(screen.getByText("No earnings yet")).toBeTruthy();
    expect(
      screen.getByText(/publish your first post/i),
    ).toBeTruthy();
  });

  it("case 2 (the owner's): says the posts exist, names the date, offers the move", () => {
    render(
      <EarningsCard
        earnings={FLAT}
        span={SPAN}
        empty={{
          span: SPAN,
          lastPostedAt: "2026-07-12T09:30:00.000Z",
          postsInRange: 0,
        }}
      />,
    );
    // Names WHICH dates are empty, not a nameless "window".
    expect(screen.getByText("No earnings in the last 30 days")).toBeTruthy();
    const hint = screen.getByText(/12 Jul 2026/);
    expect(hint.textContent).toContain("outside this date range");
    expect(hint.textContent).toContain("longer range");
  });

  it("case 3: posts inside the range with no pay points at the pay setup", () => {
    render(
      <EarningsCard
        earnings={FLAT}
        span={SPAN}
        empty={{
          span: SPAN,
          lastPostedAt: "2026-08-21T09:30:00.000Z",
          postsInRange: 4,
        }}
      />,
    );
    expect(screen.getByText("These posts have not earned yet")).toBeTruthy();
    const hint = screen.getByText(/4 posts/);
    expect(hint.textContent).toContain("paid UGC deal rate");
    // Explicitly NOT a dates problem.
    expect(hint.textContent).toContain("and not the dates");
  });

  it("without all-time context it still names the dates and stops there", () => {
    render(<EarningsCard earnings={FLAT} span={SPAN} />);
    expect(screen.getByText("No earnings in the last 30 days")).toBeTruthy();
  });
});

describe("an empty chart card collapses", () => {
  it("drops the reserved body height and stops stretching its grid row", () => {
    const { container } = render(
      <ChartCard title="Earnings over time" icon={DollarSign} height={220}>
        <ChartEmpty icon={DollarSign} message="Nothing here" hint="Because." />
      </ChartCard>,
    );
    const card = container.querySelector("[data-chart-collapsed='true']");
    expect(card).toBeTruthy();
    expect(card!.className).toContain("self-start");
    // No 220px floor reserved to hold two lines of text.
    expect(container.innerHTML).not.toContain("min-height");
  });

  it("drops an `h-full` row-equaliser that would undo the collapse", () => {
    const { container } = render(
      <ChartCard
        title="Views by creator"
        icon={DollarSign}
        height="auto"
        className="h-full"
      >
        <ChartEmpty icon={DollarSign} message="Nothing here" hint="Because." />
      </ChartCard>,
    );
    const card = container.querySelector("[data-chart-collapsed='true']")!;
    expect(card.className).toContain("self-start");
    expect(card.className).not.toContain("h-full");
  });

  it("a card with real content keeps its reserved height", () => {
    const { container } = render(
      <ChartCard title="Earnings over time" icon={DollarSign} height={220}>
        <div>a chart</div>
      </ChartCard>,
    );
    expect(
      container.querySelector("[data-chart-collapsed='true']"),
    ).toBeNull();
    expect(container.innerHTML).toContain("min-height");
  });
});
