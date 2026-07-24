// @vitest-environment jsdom
/**
 * EngagementCard — the Engagement stat card's graphical redesign. Owner
 * (verbatim): "the block looks ugly as fuck... It should be represented in
 * a graphical way instead of just boring numbers."
 *
 * Pinned:
 *  - All 4 tiles (Views/Earnings/Likes/Comments) render with their labels
 *    and values; Earnings stays conditional on `totalEarnings > 0`
 *    (unchanged from the pre-redesign card).
 *  - Views + Earnings get a sparkline + delta pill once the analytics-bands
 *    fetch resolves with real per-day data — Likes/Comments NEVER do (no
 *    per-metric daily series exists for either — see the component's file
 *    header), regardless of what the fetch returns.
 *  - Before the fetch resolves (or on a malformed/empty response), every
 *    tile degrades gracefully to value-only — no throw, no sparkline/delta.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("recharts", () => {
  // Only the OUTERMOST wrapper (ResponsiveContainer) carries the testid, so
  // counting sparkline instances doesn't triple-count each chart's nested
  // AreaChart/Area passthroughs.
  const Container = ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "spark-chart" }, children);
  const Passthrough = ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children);
  return {
    ResponsiveContainer: Container,
    AreaChart: Passthrough,
    Area: Passthrough,
  };
});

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
  // AnimatedNumber's useMotionValue/useSpring only back the Views/Likes/
  // Comments tiles (Earnings stays static — see EngagementCard.tsx). No
  // test here asserts their exact animated value, only presence/labels, so
  // a minimal non-crashing stub is enough.
  function useMotionValue(initial: number) {
    return { set: () => {}, get: () => initial, on: () => () => {} };
  }
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
    useMotionValue,
    useSpring: (v: unknown) => v,
  };
});

const mockUseAnalyticsBandsData = vi.hoisted(() => vi.fn());
vi.mock("@/app/dashboard/CreatorAnalyticsBands", () => ({
  useAnalyticsBandsData: () => mockUseAnalyticsBandsData(),
}));

import { EngagementCard } from "@/app/dashboard/EngagementCard";

function bandsData(viewsByPlatform: number[], earnings: number[]) {
  return {
    data: {
      trends: {
        window: "30d",
        viewsByPlatform: viewsByPlatform.map((total, i) => ({
          date: `2026-06-${String(i + 1).padStart(2, "0")}`,
          INSTAGRAM: 0,
          TIKTOK: 0,
          YOUTUBE: 0,
          FACEBOOK: 0,
          total,
        })),
        cadence: [],
        earnings: earnings.map((amount, i) => ({
          date: `2026-06-${String(i + 1).padStart(2, "0")}`,
          earnings: amount,
        })),
        newMembers: [],
      },
      content: {
        topVideos: [],
        platformViews: [],
        viewDistribution: [],
        platformVideos: [],
        totalVideosDeduped: 0,
      },
    },
    error: "",
    retry: vi.fn(),
  };
}

beforeEach(() => {
  mockUseAnalyticsBandsData.mockReset();
  mockUseAnalyticsBandsData.mockReturnValue({ data: null, error: "", retry: vi.fn() });
});

describe("EngagementCard", () => {
  it("renders all 4 tile labels with Earnings present when totalEarnings > 0", () => {
    render(
      <EngagementCard
        totalViews={45230}
        totalLikes={900}
        totalComments={40}
        totalEarnings={1234}
      />,
    );
    expect(screen.getByText("Engagement")).toBeInTheDocument();
    expect(screen.getByText("Views")).toBeInTheDocument();
    expect(screen.getByText("Earnings")).toBeInTheDocument();
    expect(screen.getByText("Likes")).toBeInTheDocument();
    expect(screen.getByText("Comments")).toBeInTheDocument();
    // Earnings is rendered statically (not spring-animated) — the actual
    // value is reliably assertable, unlike the other three.
    expect(screen.getByText("$1,234")).toBeInTheDocument();
  });

  it("hides the Earnings tile entirely when totalEarnings is 0 (unchanged pre-redesign behavior)", () => {
    render(
      <EngagementCard
        totalViews={100}
        totalLikes={10}
        totalComments={2}
        totalEarnings={0}
      />,
    );
    expect(screen.queryByText("Earnings")).not.toBeInTheDocument();
    expect(screen.getByText("Views")).toBeInTheDocument();
  });

  it("shows no sparkline/delta on any tile before the analytics-bands fetch resolves", () => {
    // mockUseAnalyticsBandsData defaults to { data: null } via beforeEach.
    const { container } = render(
      <EngagementCard
        totalViews={100}
        totalLikes={10}
        totalComments={2}
        totalEarnings={500}
      />,
    );
    expect(container.querySelectorAll('[data-testid="spark-chart"]')).toHaveLength(0);
    expect(screen.queryByText(/▲|▼|New/)).not.toBeInTheDocument();
  });

  it("adds a sparkline + delta pill to Views and Earnings once real per-day data loads, never to Likes/Comments", () => {
    mockUseAnalyticsBandsData.mockReturnValue(
      bandsData([10, 20, 30, 40], [1, 2, 3, 4]),
    );
    const { container } = render(
      <EngagementCard
        totalViews={100}
        totalLikes={10}
        totalComments={2}
        totalEarnings={500}
      />,
    );

    // Exactly 2 sparklines — Views + Earnings — never 4.
    expect(container.querySelectorAll('[data-testid="spark-chart"]')).toHaveLength(2);

    // Both series double from the first half to the second half → both
    // deltas are "up". splitSeriesDelta: previous = 10+20 = 30 (or
    // 1+2 = 3), current = 30+40 = 70 (or 3+4 = 7) → +133%.
    const deltas = screen.getAllByText("133%");
    expect(deltas).toHaveLength(2);
  });

  it("degrades to a value-only tile (no throw) on a malformed analytics-bands response", () => {
    mockUseAnalyticsBandsData.mockReturnValue({
      data: {}, // missing `trends` entirely
      error: "",
      retry: vi.fn(),
    });
    expect(() =>
      render(
        <EngagementCard
          totalViews={100}
          totalLikes={10}
          totalComments={2}
          totalEarnings={500}
        />,
      ),
    ).not.toThrow();
    expect(screen.getByText("$500")).toBeInTheDocument();
  });
});
