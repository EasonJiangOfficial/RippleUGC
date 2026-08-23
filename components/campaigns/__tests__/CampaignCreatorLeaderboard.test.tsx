// @vitest-environment jsdom
/**
 * Component smoke tests for the CREATOR-FACING per-campaign leaderboard UI
 * (`CampaignCreatorLeaderboard`). Covers:
 *   - fetches the campaign leaderboard API and renders the ranked list.
 *   - the viewer's row is highlighted with a "You" badge + their rank shown.
 *   - tapping a creator expands their video grid + metric breakdown.
 *   - renders NOTHING when the API reports `eligible: false` (own / non-brand /
 *     single-creator), or on a fetch failure (additive — no empty card).
 *   - NO money/earnings/payout text leaks into the rendered DOM.
 *
 * `fetch` and framer-motion are mocked; the real component logic runs.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
  cleanup,
} from "@testing-library/react";
import { CampaignCreatorLeaderboard } from "@/components/campaigns/CampaignCreatorLeaderboard";
import type { CampaignLeaderboardResponse } from "@/lib/campaigns/creator-leaderboard/types";

vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, whileTap, ...rest } = props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

const VIEWER = "creator-viewer";
const OTHER = "creator-other";

function eligibleResponse(): CampaignLeaderboardResponse {
  return {
    eligible: true,
    totalCreators: 2,
    totalVideos: 3,
    totalViews: 13000,
    viewerRank: 2,
    leaderboard: [
      {
        rank: 1,
        creatorId: OTHER,
        name: "Alice",
        image: null,
        platforms: ["INSTAGRAM", "TIKTOK"],
        totalViews: 10000,
        videoCount: 2,
        avgViews: 5000,
        engagementRate: 0.08,
        isViewer: false,
        videos: [
          {
            id: "a1",
            platform: "INSTAGRAM",
            thumbnailUrl: "https://t/a1.jpg",
            caption: "Alice 1",
            views: 6000,
            likes: 400,
            comments: 80,
            engagementRate: 0.08,
            postedAt: "2026-02-01T00:00:00Z",
          },
        ],
      },
      {
        rank: 2,
        creatorId: VIEWER,
        name: "Me",
        image: null,
        platforms: ["INSTAGRAM"],
        totalViews: 3000,
        videoCount: 1,
        avgViews: 3000,
        engagementRate: 0.05,
        isViewer: true,
        videos: [
          {
            id: "v1",
            platform: "INSTAGRAM",
            thumbnailUrl: null,
            caption: "My video",
            views: 3000,
            likes: 100,
            comments: 50,
            engagementRate: 0.05,
            postedAt: "2026-02-02T00:00:00Z",
          },
        ],
      },
    ],
  };
}

function mockFetchOnce(body: unknown, ok = true) {
  globalThis.fetch = vi.fn().mockResolvedValue({
    ok,
    json: async () => body,
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("CampaignCreatorLeaderboard", () => {
  it("renders the ranked list and the viewer's rank when eligible", async () => {
    mockFetchOnce(eligibleResponse());
    render(<CampaignCreatorLeaderboard campaignId="camp-1" />);

    await waitFor(() =>
      expect(screen.getByText(/UGC Deal leaderboard/i)).toBeInTheDocument(),
    );
    // Hits the per-campaign endpoint.
    expect(globalThis.fetch).toHaveBeenCalledWith(
      "/api/campaigns/camp-1/leaderboard",
    );
    // Other creator + the viewer both render.
    expect(screen.getByText("Alice")).toBeInTheDocument();
    // Viewer rank surfaced in the header.
    expect(screen.getByText("#2")).toBeInTheDocument();
    // Viewer row carries a "You" badge.
    expect(screen.getAllByText("You").length).toBeGreaterThan(0);
  });

  it("auto-expands the viewer's row to show their video + metrics", async () => {
    mockFetchOnce(eligibleResponse());
    render(<CampaignCreatorLeaderboard campaignId="camp-1" />);
    // The viewer's row auto-expands on load → its metric chips are present.
    await waitFor(() =>
      expect(screen.getAllByText("Engagement").length).toBeGreaterThan(0),
    );
    expect(screen.getAllByText("Avg views").length).toBeGreaterThan(0);
  });

  it("expands another creator's drill-down on click", async () => {
    mockFetchOnce(eligibleResponse());
    render(<CampaignCreatorLeaderboard campaignId="camp-1" />);
    await waitFor(() => expect(screen.getByText("Alice")).toBeInTheDocument());

    const aliceBtn = screen.getByText("Alice").closest("button")!;
    fireEvent.click(aliceBtn);
    // Alice's thumbnail surfaces after expand.
    await waitFor(() => {
      const imgs = screen.getAllByRole("img");
      expect(imgs.some((i) => i.getAttribute("src") === "https://t/a1.jpg")).toBe(
        true,
      );
    });
  });

  it("renders NOTHING when the campaign is not eligible", async () => {
    mockFetchOnce({
      eligible: false,
      totalCreators: 0,
      totalVideos: 0,
      totalViews: 0,
      viewerRank: null,
      leaderboard: [],
    } satisfies CampaignLeaderboardResponse);
    const { container } = render(
      <CampaignCreatorLeaderboard campaignId="camp-1" />,
    );
    await waitFor(() =>
      expect(globalThis.fetch).toHaveBeenCalled(),
    );
    // No leaderboard card at all.
    expect(screen.queryByText(/UGC Deal leaderboard/i)).not.toBeInTheDocument();
    expect(container).toBeEmptyDOMElement();
  });

  it("renders NOTHING on a fetch error (additive — no broken card)", async () => {
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new Error("network")) as unknown as typeof fetch;
    const { container } = render(
      <CampaignCreatorLeaderboard campaignId="camp-1" />,
    );
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("leaks NO money/earnings text into the rendered DOM", async () => {
    mockFetchOnce(eligibleResponse());
    const { container } = render(
      <CampaignCreatorLeaderboard campaignId="camp-1" />,
    );
    await waitFor(() =>
      expect(screen.getByText(/UGC Deal leaderboard/i)).toBeInTheDocument(),
    );
    const text = (container.textContent ?? "").toLowerCase();
    for (const frag of [
      "earning",
      "payout",
      "paid",
      "$",
      "revenue",
      "bonus",
    ]) {
      expect(text.includes(frag), `money term "${frag}" leaked into DOM`).toBe(
        false,
      );
    }
  });
});
