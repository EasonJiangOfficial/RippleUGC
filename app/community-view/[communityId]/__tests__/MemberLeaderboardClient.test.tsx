// @vitest-environment jsdom
/**
 * Component smoke tests for the CREATOR-FACING community leaderboard UI
 * (`MemberLeaderboardClient`). Covers:
 *   - fetches the member-guarded API and renders the ranked list (views-desc).
 *   - the viewer's row is highlighted with a "You" badge + their rank shown.
 *   - tapping a member expands their video grid + metric breakdown.
 *   - a 403 (non-member) renders the access-denied state.
 *   - NO money/earnings/payout text leaks into the rendered DOM.
 *
 * `fetch` and framer-motion are mocked; the real component logic runs.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemberLeaderboardClient } from "@/app/community-view/[communityId]/MemberLeaderboardClient";
import type { MemberViewResponse } from "@/lib/community/member-view/types";
import type { MemberDashboardData } from "@/lib/community/member-view/dashboard-types";

// framer-motion → plain elements (AnimatePresence renders children, motion.* are divs).
vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const {
        initial,
        animate,
        exit,
        transition,
        whileTap,
        ...rest
      } = props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

// The lazy `next/dynamic` chart bundle pulls recharts (heavy, jsdom-unfriendly).
// Stub it to a marker so the page logic (hero KPIs, leaderboard, wiring) is what
// we test — the chart components have their own coverage. The stub still proves
// the money-free dashboard data is threaded to the charts.
vi.mock("next/dynamic", () => ({
  default: () => {
    const React = require("react");
    const Stub = (props: { trends?: unknown }) =>
      React.createElement(
        "div",
        { "data-testid": "member-dashboard-charts" },
        props.trends ? "charts" : "",
      );
    return Stub;
  },
}));

const VIEWER = "viewer";
const A = "creator-a";
const B = "creator-b";

/** A fully-shaped MONEY-FREE dashboard bundle (no earnings field anywhere). */
function sampleDashboard(): MemberDashboardData {
  return {
    window: "30d",
    hero: {
      totalMembers: 3,
      totalVideos: 4,
      totalViews: 16000,
      deltas: {
        members: { current: 1, previous: 0, deltaPct: null, direction: "up" },
        videos: { current: 4, previous: 2, deltaPct: 100, direction: "up" },
        views: { current: 16000, previous: 8000, deltaPct: 100, direction: "up" },
      },
    },
    trends: {
      window: "30d",
      viewsByPlatform: [
        {
          date: "2026-01-01",
          INSTAGRAM: 6000,
          TIKTOK: 4000,
          YOUTUBE: 0,
          total: 10000,
        },
      ],
      cadence: [{ date: "2026-01-01", posts: 2 }],
      newMembers: [{ date: "2026-01-01", joined: 1, cumulative: 3 }],
    },
    creators: {
      activity: { activeWindowDays: 30, active: 2, dormant: 1, total: 3 },
      engagement: [
        { creatorId: "creator-a", name: "Alice", image: null, views: 10000, interactions: 800, rate: 0.08 },
      ],
      momentum: [
        {
          creatorId: "creator-a",
          name: "Alice",
          image: null,
          recentViews: 10000,
          priorViews: 0,
          delta: 10000,
          deltaPct: null,
          direction: "up",
        },
      ],
      avgViews: [
        { creatorId: "creator-a", name: "Alice", image: null, totalViews: 10000, videoCount: 2, avgViews: 5000 },
      ],
    },
    content: {
      topVideos: [
        {
          platformPostId: "a1",
          platform: "INSTAGRAM",
          thumbnailUrl: "https://t/a1.jpg",
          caption: "A1",
          views: 6000,
          likes: 400,
          comments: 80,
          creatorId: "creator-a",
          creatorName: "Alice",
          postedAt: "2026-01-08T00:00:00.000Z",
        },
      ],
      platformViews: [
        { platform: "INSTAGRAM", views: 11000, videos: 2, pct: 69 },
        { platform: "TIKTOK", views: 5000, videos: 2, pct: 31 },
        { platform: "YOUTUBE", views: 0, videos: 0, pct: 0 },
      ],
      viewDistribution: [
        { label: "1K–10K", min: 1000, max: 10000, count: 3 },
      ],
    },
  };
}

function sampleResponse(): MemberViewResponse {
  return {
    communityName: "The Pod",
    totalMembers: 3,
    totalVideos: 4,
    totalViews: 16000,
    viewerRank: 2,
    dashboard: sampleDashboard(),
    leaderboard: [
      {
        rank: 1,
        creatorId: A,
        name: "Alice",
        image: null,
        platforms: ["INSTAGRAM", "TIKTOK"],
        totalViews: 10000,
        videoCount: 2,
        avgViews: 5000,
        postsPerWeek: 2,
        engagementRate: 0.08,
        followers: 50000,
        isViewer: false,
        videos: [
          {
            id: "a1",
            platform: "INSTAGRAM",
            thumbnailUrl: "https://t/a1.jpg",
            caption: "A1",
            views: 6000,
            likes: 400,
            comments: 80,
            engagementRate: 0.08,
            postedAt: "2026-01-08T00:00:00.000Z",
          },
        ],
      },
      {
        rank: 2,
        creatorId: VIEWER,
        name: "Me",
        image: null,
        platforms: ["INSTAGRAM"],
        totalViews: 5000,
        videoCount: 1,
        avgViews: 5000,
        postsPerWeek: 0,
        engagementRate: 0.03,
        followers: 12000,
        isViewer: true,
        videos: [
          {
            id: "v1",
            platform: "INSTAGRAM",
            thumbnailUrl: null,
            caption: "V1",
            views: 5000,
            likes: 100,
            comments: 50,
            engagementRate: 0.03,
            postedAt: "2026-01-05T00:00:00.000Z",
          },
        ],
      },
      {
        rank: 3,
        creatorId: B,
        name: "Bob",
        image: null,
        platforms: ["TIKTOK"],
        totalViews: 1000,
        videoCount: 1,
        avgViews: 1000,
        postsPerWeek: 0,
        engagementRate: 0.015,
        followers: 800,
        isViewer: false,
        videos: [],
      },
    ],
  };
}

function mockFetchOk(body: MemberViewResponse) {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve(body),
      } as Response),
    ),
  );
}

function mockFetchError(status: number, error: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve({
        ok: false,
        status,
        json: () => Promise.resolve({ error }),
      } as Response),
    ),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("MemberLeaderboardClient", () => {
  it("fetches the member-guarded endpoint with the communityId", async () => {
    const f = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve(sampleResponse()),
      } as Response),
    );
    vi.stubGlobal("fetch", f);

    render(<MemberLeaderboardClient communityId="community-1" />);
    await waitFor(() => expect(f).toHaveBeenCalled());
    // The window is threaded into the query so the dashboard trend band scopes
    // to the selected range (defaults to 30d on first load).
    expect(f).toHaveBeenCalledWith(
      "/api/community/community-1/members-view?window=30d",
    );
  });

  it("renders the money-free hero KPI row (Members · Videos · Views, NO Earnings)", async () => {
    mockFetchOk(sampleResponse());
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() => expect(screen.getByText("The Pod")).toBeTruthy());
    // The three money-free hero KPI labels render; there is NO "Earnings" card.
    expect(screen.getAllByText(/^Members$/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/^Videos$/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/^Views$/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/^Earnings$/i)).toBeNull();
  });

  it("threads the money-free dashboard bundle into the chart bands", async () => {
    mockFetchOk(sampleResponse());
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() =>
      expect(screen.getByTestId("member-dashboard-charts")).toBeTruthy(),
    );
    // The stub renders "charts" only when it actually received the trends prop.
    expect(screen.getByTestId("member-dashboard-charts").textContent).toBe(
      "charts",
    );
  });

  it("renders the leaderboard ranked by views with the community name", async () => {
    mockFetchOk(sampleResponse());
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() => expect(screen.getByText("The Pod")).toBeTruthy());
    expect(screen.getByText("Alice")).toBeTruthy();
    expect(screen.getByText("Bob")).toBeTruthy();
    // The leaderboard header announces the view-ranked ordering.
    expect(screen.getByText(/ranked by views/i)).toBeTruthy();
  });

  it("highlights the viewer's row with a 'You' badge and shows their rank", async () => {
    mockFetchOk(sampleResponse());
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() => expect(screen.getByText("Me")).toBeTruthy());
    // Exactly one "You" badge.
    expect(screen.getAllByText("You")).toHaveLength(1);
    // Header summary surfaces the viewer's rank (#2 of 3).
    expect(screen.getByText(/#2/)).toBeTruthy();
  });

  it("expands a member to reveal their videos + metric breakdown", async () => {
    mockFetchOk(sampleResponse());
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() => expect(screen.getByText("Alice")).toBeTruthy());

    // Click Alice's row (find the button containing her name).
    const aliceName = screen.getByText("Alice");
    const aliceButton = aliceName.closest("button");
    expect(aliceButton).toBeTruthy();
    fireEvent.click(aliceButton!);

    // The metric breakdown labels appear once expanded.
    await waitFor(() => {
      expect(screen.getAllByText(/Engagement/i).length).toBeGreaterThan(0);
      expect(screen.getAllByText(/Followers/i).length).toBeGreaterThan(0);
      expect(screen.getAllByText(/Cadence/i).length).toBeGreaterThan(0);
    });
  });

  it("renders the access-denied state on a 403", async () => {
    mockFetchError(403, "You are not a member of this community");
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() =>
      expect(
        screen.getByText(/not a member of this community/i),
      ).toBeTruthy(),
    );
    // No leaderboard rendered for a denied caller.
    expect(screen.queryByText(/ranked by views/i)).toBeNull();
  });

  it("never renders money/earnings/payout text in the DOM", async () => {
    mockFetchOk(sampleResponse());
    const { container } = render(
      <MemberLeaderboardClient communityId="community-1" />,
    );
    await waitFor(() => expect(screen.getByText("The Pod")).toBeTruthy());

    // Expand every member to surface all conditionally-rendered content.
    for (const name of ["Alice", "Me", "Bob"]) {
      const btn = screen.getByText(name).closest("button");
      if (btn) fireEvent.click(btn);
    }

    const text = (container.textContent ?? "").toLowerCase();
    for (const banned of [
      "earning",
      "earnings",
      "payout",
      "payment",
      "revenue",
      "$",
      "bonus",
      "balance",
    ]) {
      expect(text.includes(banned), `"${banned}" leaked into the UI`).toBe(
        false,
      );
    }
  });
});
