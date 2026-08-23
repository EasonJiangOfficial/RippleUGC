// @vitest-environment jsdom
/**
 * Component tests for the CREATOR-FACING per-campaign analytics section
 * (`CampaignAnalyticsSection`) — the community-member-view-style analytics a
 * creator sees on a BRAND-SPONSORED campaign's detail page.
 *
 * Pinned:
 *  - the section renders ONLY when the participant-guarded API reports
 *    `eligible: true` — a creator-own / community campaign (eligible: false)
 *    and a failed initial fetch both render NOTHING (the page is additive and
 *    unchanged for non-brand-sponsored campaigns).
 *  - eligible: the header + all four hero cards render, and the money-free
 *    bands (trends/creators/content) are threaded to the lazy chart bundle.
 *  - MONEY: the ONLY dollar amount in the rendered DOM is the viewer's OWN
 *    earnings ("Your earnings" card, flagged "only visible to you").
 *  - SOLO cohort: the section still renders at 1 creator, with the
 *    "just you so far" note (absent for multi-creator cohorts).
 *  - the 30d/90d window toggle refetches with `?window=`, and a FAILED refetch
 *    keeps the loaded charts + surfaces the inline banner instead of wiping
 *    the section.
 *
 * `fetch`, framer-motion, recharts and the `next/dynamic` chart bundle are
 * mocked; the real section logic (gating, hero composition, refetch wiring)
 * runs.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { CampaignAnalyticsSection } from "@/components/campaigns/analytics/CampaignAnalyticsSection";
import type {
  CampaignAnalyticsData,
  CampaignAnalyticsResponse,
} from "@/lib/campaigns/creator-analytics/types";

// framer-motion → plain elements (jsdom has no animation frames).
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

// recharts → inert passthroughs (chart-kit imports it at module level; jsdom
// has no SVG layout). The chart bands themselves are behind the dynamic stub.
vi.mock("recharts", () => {
  const React = require("react");
  const Passthrough = ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children);
  const names = [
    "ResponsiveContainer",
    "BarChart",
    "Bar",
    "XAxis",
    "YAxis",
    "CartesianGrid",
    "Tooltip",
    "Cell",
    "PieChart",
    "Pie",
    "AreaChart",
    "Area",
    "LineChart",
    "Line",
    "Legend",
  ];
  return Object.fromEntries(names.map((n) => [n, Passthrough]));
});

// The lazy `next/dynamic` chart bundle pulls recharts-heavy sections. Stub it
// to a marker that (a) proves the money-free bands are threaded through and
// (b) surfaces the window toggle so the parent's refetch + failed-refetch
// handling can be exercised. Each click flips to the OTHER window so every
// click is a REAL window change.
vi.mock("next/dynamic", () => ({
  default: () => {
    const React = require("react");
    const Stub = (props: {
      trends?: { window?: string };
      creators?: unknown;
      content?: unknown;
      window?: string;
      onWindowChange?: (w: string) => void;
    }) =>
      React.createElement(
        "div",
        { "data-testid": "campaign-analytics-charts" },
        props.trends && props.creators && props.content
          ? `charts:${props.trends.window}`
          : "",
        React.createElement(
          "button",
          {
            "data-testid": "toggle-window",
            onClick: () =>
              props.onWindowChange?.(props.window === "30d" ? "90d" : "30d"),
          },
          "toggle window",
        ),
      );
    return Stub;
  },
}));

const CAMPAIGN = "camp-1";

/**
 * A fully-shaped analytics bundle. The ONLY money field is the viewer's own
 * `hero.viewerEarnings`, and `content.topVideos` carries NO `creatorEmail` key
 * (stripped server-side) — mirroring the real API payload.
 */
function sampleAnalytics(): CampaignAnalyticsData {
  return {
    window: "30d",
    hero: {
      totalCreators: 2,
      totalVideos: 3,
      totalViews: 16000,
      viewerEarnings: 17,
      deltas: {
        videos: { current: 3, previous: 1, deltaPct: 200, direction: "up" },
        views: {
          current: 16000,
          previous: 8000,
          deltaPct: 100,
          direction: "up",
        },
      },
    },
    trends: {
      window: "30d",
      viewsByPlatform: [
        {
          date: "2026-06-01",
          INSTAGRAM: 6000,
          TIKTOK: 4000,
          YOUTUBE: 0,
          FACEBOOK: 0,
          total: 10000,
        },
      ],
      cadence: [{ date: "2026-06-01", posts: 2 }],
    },
    creators: {
      activity: { activeWindowDays: 30, active: 2, dormant: 0, total: 2 },
      engagement: [
        {
          creatorId: "creator-a",
          name: "Alice",
          image: null,
          views: 10000,
          interactions: 800,
          rate: 0.08,
        },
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
        {
          creatorId: "creator-a",
          name: "Alice",
          image: null,
          totalViews: 10000,
          videoCount: 2,
          avgViews: 5000,
        },
      ],
    },
    content: {
      // NO creatorEmail key — the analytics payload strips it entirely.
      topVideos: [
        {
          postId: "row-a1",
          platformPostId: "a1",
          platform: "INSTAGRAM",
          thumbnailUrl: "https://t/a1.jpg",
          permalinkUrl: null,
          caption: "A1",
          views: 6000,
          likes: 400,
          comments: 80,
          creatorId: "creator-a",
          creatorName: "Alice",
          username: "alice_ig",
          postedAt: "2026-06-01T00:00:00.000Z",
        },
      ],
      platformViews: [
        { platform: "INSTAGRAM", views: 11000, videos: 2, pct: 69 },
        { platform: "TIKTOK", views: 5000, videos: 1, pct: 31 },
        { platform: "YOUTUBE", views: 0, videos: 0, pct: 0 },
      ],
      platformVideos: [
        { platform: "INSTAGRAM", videos: 2, pct: 67 },
        { platform: "TIKTOK", videos: 1, pct: 33 },
        { platform: "YOUTUBE", videos: 0, pct: 0 },
      ],
      totalVideosDeduped: 3,
      viewDistribution: [{ label: "1K–10K", min: 1000, max: 10000, count: 3 }],
    },
  };
}

function eligibleResponse(
  overrides: Partial<CampaignAnalyticsResponse> = {},
): CampaignAnalyticsResponse {
  return {
    eligible: true,
    totalCreators: 2,
    analytics: sampleAnalytics(),
    ...overrides,
  };
}

const notEligibleResponse: CampaignAnalyticsResponse = {
  eligible: false,
  totalCreators: 0,
  analytics: null,
};

function okJson(body: unknown): Response {
  return { ok: true, json: () => Promise.resolve(body) } as Response;
}

const fetchMock = vi.fn<(url: string) => Promise<Response>>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CampaignAnalyticsSection · brand-sponsored-only gate", () => {
  it("renders NOTHING when the API reports not-eligible (creator-own / community campaign)", async () => {
    fetchMock.mockResolvedValue(okJson(notEligibleResponse));
    const { container } = render(
      <CampaignAnalyticsSection campaignId={CAMPAIGN} />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/campaigns/${CAMPAIGN}/analytics?window=30d`,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("renders NOTHING when the initial fetch fails (no broken card)", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 } as Response);
    const { container } = render(
      <CampaignAnalyticsSection campaignId={CAMPAIGN} />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(container).toBeEmptyDOMElement();
  });

  it("renders the analytics section when the campaign is brand-sponsored (eligible)", async () => {
    fetchMock.mockResolvedValue(okJson(eligibleResponse()));
    render(<CampaignAnalyticsSection campaignId={CAMPAIGN} />);

    expect(await screen.findByText("UGC Deal analytics")).toBeInTheDocument();
    // All four hero cards.
    expect(screen.getByText("Creators")).toBeInTheDocument();
    expect(screen.getByText("Videos")).toBeInTheDocument();
    expect(screen.getByText("Views")).toBeInTheDocument();
    expect(screen.getByText("Your earnings")).toBeInTheDocument();
    // The money-free bands reached the chart bundle with the loaded window.
    expect(screen.getByTestId("campaign-analytics-charts")).toHaveTextContent(
      "charts:30d",
    );
  });

  it("the ONLY dollar amount rendered is the viewer's OWN earnings", async () => {
    fetchMock.mockResolvedValue(okJson(eligibleResponse()));
    const { container } = render(
      <CampaignAnalyticsSection campaignId={CAMPAIGN} />,
    );
    await screen.findByText("UGC Deal analytics");

    expect(screen.getByText("$17")).toBeInTheDocument();
    expect(screen.getByText("only visible to you")).toBeInTheDocument();
    // Not a single other currency string anywhere in the section.
    const dollars = (container.textContent ?? "").match(/\$[\d,.KM]+/g) ?? [];
    expect(dollars).toEqual(["$17"]);
  });
});

describe("CampaignAnalyticsSection · campaign swap", () => {
  it("a campaignId change drops the old cohort immediately and stays hidden if the new fetch fails", async () => {
    let resolveSecond: (r: Response) => void = () => {};
    fetchMock.mockImplementation((url: string) =>
      url.includes("camp-2")
        ? new Promise<Response>((res) => {
            resolveSecond = res;
          })
        : Promise.resolve(okJson(eligibleResponse())),
    );
    const { rerender, container } = render(
      <CampaignAnalyticsSection campaignId={CAMPAIGN} />,
    );
    await screen.findByText("UGC Deal analytics");

    // Swap campaigns: the old campaign's cohort (incl. "Your earnings") must
    // vanish in the SAME render — never shown beside the new campaign id.
    rerender(<CampaignAnalyticsSection campaignId="camp-2" />);
    expect(container).toBeEmptyDOMElement();
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/campaigns/camp-2/analytics?window=30d",
      ),
    );

    // A FAILED fetch for the new campaign must NOT resurrect the old bundle.
    resolveSecond({ ok: false, status: 500 } as Response);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});

describe("CampaignAnalyticsSection · solo cohort", () => {
  it("still renders at 1 creator, with the just-you note", async () => {
    const solo = eligibleResponse({ totalCreators: 1 });
    solo.analytics!.hero.totalCreators = 1;
    fetchMock.mockResolvedValue(okJson(solo));
    render(<CampaignAnalyticsSection campaignId={CAMPAIGN} />);

    expect(await screen.findByText("UGC Deal analytics")).toBeInTheDocument();
    expect(
      screen.getByText(/just you on this UGC deal so far/i),
    ).toBeInTheDocument();
  });

  it("omits the just-you note for a multi-creator cohort", async () => {
    fetchMock.mockResolvedValue(okJson(eligibleResponse()));
    render(<CampaignAnalyticsSection campaignId={CAMPAIGN} />);

    expect(await screen.findByText("UGC Deal analytics")).toBeInTheDocument();
    expect(
      screen.queryByText(/just you on this UGC deal so far/i),
    ).not.toBeInTheDocument();
  });
});

describe("CampaignAnalyticsSection · window refetch", () => {
  it("the window toggle refetches with ?window=90d", async () => {
    fetchMock.mockResolvedValueOnce(okJson(eligibleResponse()));
    const ninety = eligibleResponse();
    ninety.analytics!.window = "90d";
    ninety.analytics!.trends.window = "90d";
    fetchMock.mockResolvedValueOnce(okJson(ninety));

    render(<CampaignAnalyticsSection campaignId={CAMPAIGN} />);
    await screen.findByText("UGC Deal analytics");

    fireEvent.click(screen.getByTestId("toggle-window"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock).toHaveBeenLastCalledWith(
      `/api/campaigns/${CAMPAIGN}/analytics?window=90d`,
    );
    await waitFor(() =>
      expect(
        screen.getByTestId("campaign-analytics-charts"),
      ).toHaveTextContent("charts:90d"),
    );
  });

  it("a FAILED window refetch keeps the loaded charts and shows the banner", async () => {
    fetchMock.mockResolvedValueOnce(okJson(eligibleResponse()));
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 } as Response);

    render(<CampaignAnalyticsSection campaignId={CAMPAIGN} />);
    await screen.findByText("UGC Deal analytics");

    fireEvent.click(screen.getByTestId("toggle-window"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /couldn.t update the trend window/i,
    );
    // The previously loaded data is still on screen (not wiped).
    expect(screen.getByText("UGC Deal analytics")).toBeInTheDocument();
    expect(screen.getByTestId("campaign-analytics-charts")).toHaveTextContent(
      "charts:30d",
    );
  });
});
