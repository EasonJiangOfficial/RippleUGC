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

const VIEWER = "viewer";
const A = "creator-a";
const B = "creator-b";

function sampleResponse(): MemberViewResponse {
  return {
    communityName: "The Pod",
    totalMembers: 3,
    totalVideos: 4,
    totalViews: 16000,
    viewerRank: 2,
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
    expect(f).toHaveBeenCalledWith(
      "/api/community/community-1/members-view",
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
