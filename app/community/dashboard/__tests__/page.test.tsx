// @vitest-environment jsdom
/**
 * Page-structure tests for the community LEADER dashboard after the
 * brand-parity pass.
 *
 * Pinned (owner requests):
 *  - The MEMBERS table/section is GONE — the unified leaderboard already
 *    covers every member (no "Members" card, no Earnings column, no
 *    members-table "View as" buttons).
 *  - The page renders the ported brand-side sections in the brand page's
 *    order: Overview band (community variant) → charts → creator-share band →
 *    leaderboard → interactive Top Videos → Latest Posts.
 *  - The Top-Videos fetcher targets /api/community/top-videos and the
 *    Latest-Posts fetcher targets /api/community/latest-posts (community
 *    scope — never the brand endpoints).
 *  - A leaderboard row/card SELECT opens the member's detail page
 *    (/community/creators/[id]) and its explicit "View as" action STARTS the
 *    read-only session (POST /api/community/impersonate/[id] →
 *    router.push(redirect)). INVERTED from the old pin (select === view-as):
 *    the leaderboard is still the only view-as entry point here, but it is no
 *    longer the ONLY thing a click can do — brand and community leaders get
 *    the SAME two affordances on the SAME shared leaderboard.
 *  - The leader payload's per-member earnings flow through to the
 *    leaderboard entries (owner: money on the coach dashboard).
 *
 * Every heavy child section is stubbed (each owns its own fetch/recharts);
 * the page's own data fetch + composition logic runs for real.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  waitFor,
  cleanup,
  fireEvent,
} from "@testing-library/react";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn() }),
}));

// next/dynamic: resolve to a simple stub (the lazy modules own recharts and
// their own fetches — not under test here).
vi.mock("next/dynamic", () => ({
  default: () => {
    const Stub = (props: Record<string, unknown>) =>
      React.createElement("div", {
        "data-testid": "dynamic-section",
        "data-endpoint": (props as { endpoint?: string }).endpoint,
      });
    return Stub;
  },
}));

vi.mock("@/components/alerts/AlertNotificationStrip", () => ({
  AlertNotificationStrip: ({ variant }: { variant: string }) =>
    React.createElement("div", {
      "data-testid": "alert-strip",
      "data-variant": variant,
    }),
}));

vi.mock("@/components/leaderboard/WindowedCreatorLeaderboard", () => ({
  WindowedCreatorLeaderboard: ({
    initialEntries,
    onSelect,
    onViewAs,
  }: {
    initialEntries: { creatorId: string; totalEarnings?: number }[];
    onSelect?: (creatorId: string) => void;
    onViewAs?: (creatorId: string) => void;
  }) => {
    const entries = initialEntries;
    return React.createElement(
      "div",
      {
        "data-testid": "creator-leaderboard",
        // The page must hand the leader payload through UNCHANGED — when the
        // API includes per-member earnings, every entry reaches the
        // leaderboard still carrying them (the component then offers the
        // Top Earning toggle — covered by its own suite).
        "data-has-earnings": String(
          entries.length > 0 && entries.every((e) => e.totalEarnings != null),
        ),
      },
      `leaderboard:${entries.length}`,
      React.createElement(
        "button",
        {
          type: "button",
          "data-testid": "lb-select",
          onClick: () => onSelect?.(entries[1]?.creatorId ?? ""),
        },
        "select-second-row",
      ),
      // The SECONDARY affordance the page must also wire (the real component
      // renders one of these per card/row; its own suite covers the markup).
      React.createElement(
        "button",
        {
          type: "button",
          "data-testid": "lb-view-as",
          disabled: !onViewAs,
          onClick: () => onViewAs?.(entries[1]?.creatorId ?? ""),
        },
        "view-as-second-row",
      ),
    );
  },
}));

vi.mock("@/app/brand/dashboard/BrandOverviewSection", () => ({
  BrandOverviewSection: ({ variant }: { variant?: string }) =>
    React.createElement("div", {
      "data-testid": "overview-band",
      "data-variant": variant ?? "brand",
    }),
}));

const topVideosProps = vi.hoisted(
  () => ({ current: null as Record<string, unknown> | null }),
);
vi.mock("@/app/brand/dashboard/BrandTopVideosSection", () => ({
  BrandTopVideos: (props: Record<string, unknown>) => {
    topVideosProps.current = props;
    return React.createElement("div", { "data-testid": "top-videos" });
  },
}));

const latestPostsProps = vi.hoisted(
  () => ({ current: null as Record<string, unknown> | null }),
);
vi.mock("@/app/brand/dashboard/LatestPostsSection", () => ({
  LatestPostsSection: (props: Record<string, unknown>) => {
    latestPostsProps.current = props;
    return React.createElement("div", { "data-testid": "latest-posts" });
  },
}));

import CommunityDashboardPage from "@/app/community/dashboard/page";

/** Minimal-but-complete dashboard payload (members key intentionally present —
 *  the API keeps it; the page must simply not render a Members section). */
function payload() {
  const delta = { current: 0, previous: 0, deltaPct: null, direction: "flat" };
  return {
    communityName: "Creator Catalyst",
    window: "30d",
    hero: {
      totalMembers: 2,
      totalVideos: 5,
      totalViews: 1000,
      totalEarnings: 120,
      deltas: { members: delta, videos: delta, views: delta, earnings: delta },
    },
    trends: {
      window: "30d",
      viewsByPlatform: [],
      cadence: [],
      earnings: [],
      engagementRate: [],
      newMembers: [],
    },
    creators: {
      activity: { activeWindowDays: 30, active: 1, dormant: 1, total: 2 },
      engagement: [],
      momentum: [],
      avgViews: [],
    },
    campaigns: {
      performance: [],
      creatorsPerCampaign: [],
      brands: [],
      leaderboard: [],
    },
    content: {
      topVideos: [],
      platformViews: [],
      viewDistribution: [],
      platformVideos: [],
      totalVideosDeduped: 0,
    },
    members: [
      {
        creatorId: "creator-a",
        name: "Alex",
        image: null,
        totalViews: 600,
        videoCount: 3,
        brandCount: 1,
        brands: ["Glow Co"],
        campaigns: ["Summer"],
        campaignCount: 1,
        totalEarnings: 80,
      },
    ],
    // The LEADER payload's leaderboard rows carry read-only earnings (the
    // community scope joins aggregateMemberEarnings — see org-dashboard).
    leaderboard: [
      {
        rank: 1,
        creatorId: "creator-a",
        name: "Alex",
        image: null,
        totalViews: 600,
        videoCount: 3,
        totalEarnings: 80,
      },
      {
        rank: 2,
        creatorId: "creator-b",
        name: "Bea",
        image: null,
        totalViews: 400,
        videoCount: 2,
        totalEarnings: 0,
      },
    ],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  topVideosProps.current = null;
  latestPostsProps.current = null;
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => payload(),
      // safeJson (lib/safe-json.ts) reads the body via `.text()` first, not
      // `.json()` — a real Response supports both, so the mock must too.
      text: async () => JSON.stringify(payload()),
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CommunityDashboardPage — Members section removal", () => {
  it("renders NO Members card/table (the leaderboard covers the roster)", async () => {
    render(<CommunityDashboardPage />);
    await waitFor(() =>
      expect(screen.getByText("Creator Catalyst")).toBeTruthy(),
    );

    // The old section: a "Members" heading over a sortable table with an
    // Earnings column and per-row View-as buttons. All gone.
    expect(screen.queryByText("Members")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("Earnings")).toBeNull();
    expect(screen.queryByRole("button", { name: /view as/i })).toBeNull();
    // The members payload key still arrives (API unchanged) — it simply has
    // no consumer; nothing from its rows leaks onto the page.
    expect(screen.queryByText("Glow Co")).toBeNull();
  });

  it("renders the ported brand-parity sections with community-scoped wiring", async () => {
    render(<CommunityDashboardPage />);
    await waitFor(() =>
      expect(screen.getByText("Creator Catalyst")).toBeTruthy(),
    );

    // Overview band — the shared section in its money-free community variant.
    expect(
      screen.getByTestId("overview-band").getAttribute("data-variant"),
    ).toBe("community");

    // Leaderboard fed from the payload (full roster).
    expect(screen.getByTestId("creator-leaderboard").textContent).toContain(
      "leaderboard:2",
    );

    // Interactive Top Videos + Latest Posts are mounted with fetchers wired
    // to the COMMUNITY endpoints.
    expect(screen.getByTestId("top-videos")).toBeTruthy();
    const fetchTopVideos = topVideosProps.current
      ?.fetchTopVideos as (args: {
      range: string;
      offset: number;
      sort: string;
    }) => Promise<unknown>;
    await fetchTopVideos({ range: "all", offset: 0, sort: "views" });
    const topVideosCall = vi
      .mocked(fetch)
      .mock.calls.map((c) => String(c[0]))
      .find((u) => u.includes("top-videos"));
    expect(topVideosCall).toContain("/api/community/top-videos?");

    expect(screen.getByTestId("latest-posts")).toBeTruthy();
    const fetchLatestPosts = latestPostsProps.current
      ?.fetchLatestPosts as (args: {
      offset: number;
      limit: number;
    }) => Promise<unknown>;
    await fetchLatestPosts({ offset: 0, limit: 10 });
    const latestPostsCall = vi
      .mocked(fetch)
      .mock.calls.map((c) => String(c[0]))
      .find((u) => u.includes("latest-posts"));
    expect(latestPostsCall).toContain("/api/community/latest-posts?");

    // Community-scoped alert strip stays.
    expect(
      screen.getByTestId("alert-strip").getAttribute("data-variant"),
    ).toBe("community");

    // Top Videos + Latest Posts render as TWO SMALLER BLOCKS side by side
    // (owner 2026-07-17: "just like how it is on the brand side") — same
    // parent grid, lg:grid-cols-2, not two stacked full-width sections.
    const topVideosEl = screen.getByTestId("top-videos");
    const latestPostsEl = screen.getByTestId("latest-posts");
    expect(topVideosEl.parentElement).toBe(latestPostsEl.parentElement);
    expect(topVideosEl.parentElement?.className).toContain("lg:grid-cols-2");

    // BOTH cards get a thumbnail self-heal rung (brand-dashboard parity):
    // rows with no stored thumbnail recover through /api/thumbnail, whose
    // org-scope guard admits the community leader for any member's post.
    for (const props of [topVideosProps.current, latestPostsProps.current]) {
      const heal = props?.thumbnailHealUrl as (id: string) => string;
      expect(heal).toBeTypeOf("function");
      expect(heal("row 1")).toBe(
        "/api/thumbnail?id=row%201&type=PLATFORM_POST",
      );
    }
  });

  it("hands the leader payload's per-member earnings through to the leaderboard entries", async () => {
    render(<CommunityDashboardPage />);
    await waitFor(() =>
      expect(screen.getByText("Creator Catalyst")).toBeTruthy(),
    );
    expect(
      screen
        .getByTestId("creator-leaderboard")
        .getAttribute("data-has-earnings"),
    ).toBe("true");
  });
});

describe("CommunityDashboardPage — leaderboard affordances (brand parity)", () => {
  it("a leaderboard SELECT opens the member's detail page — it no longer starts a session", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL) => ({
      ok: true,
      json: async () => payload(),
      text: async () => JSON.stringify(payload()),
    }));
    vi.stubGlobal("fetch", fetchMock);

    render(<CommunityDashboardPage />);
    await waitFor(() =>
      expect(screen.getByText("Creator Catalyst")).toBeTruthy(),
    );

    fireEvent.click(screen.getByTestId("lb-select")); // creator-b (rank 2)

    expect(push).toHaveBeenCalledWith("/community/creators/creator-b");
    expect(
      fetchMock.mock.calls.filter((c) =>
        String(c[0]).includes("/api/community/impersonate/"),
      ),
    ).toHaveLength(0);
  });

  it("the explicit View-as action STARTS a read-only session and lands on student community UI", async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).includes("/api/community/impersonate/")) {
        expect(init?.method).toBe("POST");
        return {
          ok: true,
          json: async () => ({ redirect: "/community-view/community-1" }),
          text: async () =>
            JSON.stringify({ redirect: "/community-view/community-1" }),
        };
      }
      return {
        ok: true,
        json: async () => payload(),
        text: async () => JSON.stringify(payload()),
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<CommunityDashboardPage />);
    await waitFor(() =>
      expect(screen.getByText("Creator Catalyst")).toBeTruthy(),
    );

    // The page must actually pass `onViewAs` — the stub disables its button
    // when the prop is missing, so a dropped wiring fails here.
    const viewAsButton = screen.getByTestId("lb-view-as");
    expect(viewAsButton).toBeEnabled();
    fireEvent.click(viewAsButton); // creator-b (rank 2)

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/community/impersonate/creator-b",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    await waitFor(() =>
      expect(push).toHaveBeenCalledWith("/community-view/community-1"),
    );
    expect(push).not.toHaveBeenCalledWith("/dashboard");
  });
});
