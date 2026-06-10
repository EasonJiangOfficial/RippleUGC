// @vitest-environment jsdom
/**
 * FACEBOOK gating tests for TrendsSection's stacked views-by-platform area.
 *
 * The FB pass made DashboardPlatform a 4-platform union, but the stacked
 * area/legend must add the Facebook series ONLY when the window actually has
 * FB views — a zero-FB dataset renders exactly as before (three areas, three
 * legend entries). These tests pin that contract from the consumer side; the
 * producer side (FACEBOOK key always present + zero-seeded) is pinned in
 * lib/community/dashboard/__tests__/trends.test.ts.
 *
 * recharts is stubbed with a dataKey-exposing Area so the rendered platform
 * stack is observable; framer-motion is stubbed with a per-tag cache (an
 * uncached proxy would remount the subtree every render).
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("recharts", () => {
  const Passthrough = ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "recharts" }, children);
  /** Area renders a probe carrying its dataKey so the stack is assertable. */
  const Area = ({ dataKey }: { dataKey?: string }) =>
    React.createElement("div", {
      "data-testid": "area",
      "data-key": String(dataKey),
    });
  const names = [
    "ResponsiveContainer",
    "AreaChart",
    "BarChart",
    "Bar",
    "LineChart",
    "Line",
    "XAxis",
    "YAxis",
    "CartesianGrid",
    "Tooltip",
    "Legend",
    "PieChart",
    "Pie",
    "Cell",
  ];
  return { ...Object.fromEntries(names.map((n) => [n, Passthrough])), Area };
});

vi.mock("framer-motion", () => {
  // Cache per tag — an uncached motion proxy mints a new component type per
  // render and remounts the card subtree (see TrendsSection.test.tsx).
  const cache = new Map<string, React.ComponentType<Record<string, unknown>>>();
  const make =
    (tag: string) =>
    ({ children, ...props }: Record<string, unknown>) => {
      const { initial, animate, exit, transition, whileHover, whileTap, ...rest } =
        props;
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
    AnimatePresence: ({ children }: { children?: React.ReactNode }) => children,
  };
});

// The cadence card's Calendar view mounts the month-grid browser (it owns a
// network fetch) — stub it so these stacking tests stay offline and focused.
vi.mock("@/app/brand/dashboard/PostingCalendarSection", () => ({
  PostingCalendarSection: () =>
    React.createElement("div", { "data-testid": "month-calendar" }),
}));

import { TrendsSection } from "@/app/community/dashboard/charts/TrendsSection";
import type { TrendsData } from "@/lib/community/dashboard-types";

/** One-day trends payload with a controllable FB views column. */
function trends(facebookViews: number): TrendsData {
  return {
    window: "30d",
    viewsByPlatform: [
      {
        date: "2026-06-01",
        INSTAGRAM: 100,
        TIKTOK: 50,
        YOUTUBE: 25,
        FACEBOOK: facebookViews,
        total: 175 + facebookViews,
      },
    ],
    cadence: [{ date: "2026-06-01", posts: 1 }],
    earnings: [],
    newMembers: [],
  };
}

/** The dataKeys of every rendered stacked Area, in stack order. */
function renderedAreaKeys(): string[] {
  return screen
    .getAllByTestId("area")
    .map((el) => el.getAttribute("data-key") ?? "");
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("TrendsSection · views-by-platform stack — Facebook gating", () => {
  it("a zero-FB window renders the original three areas (no Facebook series)", () => {
    render(<TrendsSection trends={trends(0)} />);
    // The earnings/engagement charts also use Area — scope to platform keys.
    const platformKeys = renderedAreaKeys().filter((k) =>
      ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"].includes(k),
    );
    expect(platformKeys).toEqual(["INSTAGRAM", "TIKTOK", "YOUTUBE"]);
  });

  it("a window with FB views stacks Facebook as the fourth series", () => {
    render(<TrendsSection trends={trends(40)} />);
    const platformKeys = renderedAreaKeys().filter((k) =>
      ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"].includes(k),
    );
    expect(platformKeys).toEqual([
      "INSTAGRAM",
      "TIKTOK",
      "YOUTUBE",
      "FACEBOOK",
    ]);
  });

  it("tolerates an older payload whose points omit the FACEBOOK key entirely", () => {
    const legacy = trends(0);
    const legacyPoint = { ...legacy.viewsByPlatform[0] } as Record<
      string,
      unknown
    >;
    delete legacyPoint.FACEBOOK;
    const data = {
      ...legacy,
      viewsByPlatform: [legacyPoint],
    } as unknown as TrendsData;

    render(<TrendsSection trends={data} />);
    const platformKeys = renderedAreaKeys().filter((k) =>
      ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"].includes(k),
    );
    expect(platformKeys).toEqual(["INSTAGRAM", "TIKTOK", "YOUTUBE"]);
  });
});
