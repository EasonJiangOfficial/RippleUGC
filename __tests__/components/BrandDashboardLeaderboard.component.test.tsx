// @vitest-environment jsdom
/**
 * Brand dashboard page (`app/brand/dashboard/page.tsx`) — the UNIFIED
 * leaderboard integration. The page used to carry THREE overlapping creator
 * rankings (the top-5 card band, the Top Creators section, and a bottom
 * creators table); they are now ONE combined `CreatorLeaderboard` section.
 *
 * Pinned:
 *  - The combined section renders with BOTH toggles (Top 5 / All creators +
 *    Most Views / Most Videos) and is fed the FULL roster from the payload.
 *  - "Top Creators" is GONE; the bottom creators table is GONE (no <table>).
 *  - BrandTopVideos is full-width — the former side-by-side `xl:grid-cols-2`
 *    wrapper no longer exists.
 *  - Row/card clicks keep the brand behavior: router.push to
 *    `/brand/creators/[id]` — including all-creators rows BEYOND the top 5.
 *
 * Heavy siblings (overview band, cost tile, top videos, latest posts, the
 * dynamic recharts bundles) are stubbed; the real page + leaderboard logic
 * runs against a mocked /api/brand/dashboard fetch.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => React.createElement("a", { href }, children),
}));

// next/dynamic → inert stubs (the recharts bundles never load in jsdom).
vi.mock("next/dynamic", () => ({
  default: () => {
    const DynamicStub = () =>
      React.createElement("div", { "data-testid": "dynamic-stub" });
    return DynamicStub;
  },
}));

// framer-motion → plain elements, cached per tag (GlassCard wraps motion.div).
vi.mock("framer-motion", () => {
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, ...rest } =
            props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

// Self-fetching sibling sections → stubs (each owns its own endpoint).
vi.mock("@/app/brand/dashboard/BrandOverviewSection", () => ({
  BrandOverviewSection: () =>
    React.createElement("div", { "data-testid": "overview-stub" }),
}));
vi.mock("@/app/brand/dashboard/CostPerDownloadTile", () => ({
  CostPerDownloadTile: () =>
    React.createElement("div", { "data-testid": "cpd-stub" }),
}));
vi.mock("@/app/brand/dashboard/LatestPostsSection", () => ({
  LatestPostsSection: () =>
    React.createElement("div", { "data-testid": "latest-posts-stub" }),
}));
vi.mock("@/app/brand/dashboard/BrandTopVideosSection", () => ({
  BrandTopVideos: () =>
    React.createElement("div", { "data-testid": "top-videos-stub" }),
}));

import BrandDashboardPage from "@/app/brand/dashboard/page";

/** Money-free leaderboard entry i: views ladder desc, videos asc. */
function lbEntry(i: number) {
  return {
    rank: i,
    creatorId: `c${i}`,
    name: `Creator ${i}`,
    image: null,
    totalViews: (9 - i) * 1_000_000,
    videoCount: i,
    accounts: [],
  };
}

/** Minimal /api/brand/dashboard payload — 8 creators on the leaderboard. */
function payload() {
  return {
    communityName: "Acme",
    window: "30d",
    hero: { totalMembers: 8 },
    trends: {},
    creators: {},
    campaigns: {},
    content: { topVideos: [] },
    members: [],
    leaderboard: Array.from({ length: 8 }, (_, i) => lbEntry(i + 1)),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => payload() })),
  );
});

describe("BrandDashboardPage · unified leaderboard section", () => {
  it("renders ONE combined leaderboard with the view + metric toggles, cards by default", async () => {
    render(<BrandDashboardPage />);
    expect(await screen.findByText("All-Time Leaderboard")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Top 5" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "All creators" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Most Views" }),
    ).toBeInTheDocument();
    expect(screen.getAllByTestId("top5-card")).toHaveLength(5);
  });

  it("the All-creators view ranks the FULL roster from the payload (8 rows)", async () => {
    render(<BrandDashboardPage />);
    await screen.findByText("All-Time Leaderboard");
    fireEvent.click(screen.getByRole("button", { name: "All creators" }));
    expect(screen.getAllByTestId("lb-row")).toHaveLength(8);
    expect(screen.getAllByTestId("lb-rank-badge")[0].getAttribute("data-medal")).toBe(
      "gold",
    );
  });

  it("clicking a card or a deep row opens the creator's detail page", async () => {
    render(<BrandDashboardPage />);
    await screen.findByText("All-Time Leaderboard");

    fireEvent.click(screen.getAllByTestId("top5-card")[0]);
    expect(push).toHaveBeenCalledWith("/brand/creators/c1");

    fireEvent.click(screen.getByRole("button", { name: "All creators" }));
    const rows = screen.getAllByTestId("lb-row");
    fireEvent.click(rows[6]); // rank 7 — beyond the old top-5 band
    expect(push).toHaveBeenCalledWith("/brand/creators/c7");
  });
});

describe("BrandDashboardPage · the two old rankings are gone", () => {
  it("renders NO 'Top Creators' section", async () => {
    render(<BrandDashboardPage />);
    await screen.findByText("All-Time Leaderboard");
    expect(screen.queryByText("Top Creators")).toBeNull();
  });

  it("renders NO bottom creators table", async () => {
    render(<BrandDashboardPage />);
    await screen.findByText("All-Time Leaderboard");
    expect(screen.queryByRole("table")).toBeNull();
    // The exact old table heading is gone too ("All creators" stays a button).
    expect(screen.queryByText("Creators")).toBeNull();
  });

  it("BrandTopVideos stands full-width — the side-by-side grid wrapper is gone", async () => {
    const { container } = render(<BrandDashboardPage />);
    await screen.findByText("All-Time Leaderboard");
    const stub = screen.getByTestId("top-videos-stub");
    expect(stub).toBeInTheDocument();
    expect(container.querySelector(".xl\\:grid-cols-2")).toBeNull();
  });

  it("the leaderboard section itself stays money-free", async () => {
    render(<BrandDashboardPage />);
    const section = (await screen.findByText("All-Time Leaderboard")).closest(
      "div.p-0",
    );
    fireEvent.click(screen.getByRole("button", { name: "All creators" }));
    expect(section?.textContent).not.toContain("$");
    expect(section?.textContent?.toLowerCase()).not.toContain("earn");
  });
});
