// @vitest-environment jsdom
/**
 * View-window warning on the creator UGC Deal detail page.
 * Shows only when a connected post predates the deal or sits outside
 * the resolved view-freeze window. Copy says "UGC Deal", never "campaign".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "camp-1" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, whileHover, layout, ...rest } = props;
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

vi.mock("recharts", () => {
  const Null = () => null;
  return {
    AreaChart: Null,
    Area: Null,
    XAxis: Null,
    YAxis: Null,
    CartesianGrid: Null,
    Tooltip: Null,
    ResponsiveContainer: ({ children }: { children?: React.ReactNode }) =>
      children ?? null,
  };
});

vi.mock("@/components/posts/PostCard", () => ({ PostCard: () => null }));
vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: () => null,
}));
vi.mock("@/components/campaigns/CampaignStatsCard", () => ({
  CampaignStatsCard: () => null,
}));
vi.mock("@/components/campaigns/ManualMatchPanel", () => ({
  ManualMatchPanel: () => null,
  creatorMatchPanelEndpoints: () => ({}),
}));
vi.mock("@/components/brand/DocumentList", () => ({
  DocumentList: () => null,
}));
vi.mock("@/components/creator/PayoutInfoCard", () => ({
  PayoutInfoCard: () => null,
}));
vi.mock("@/components/campaigns/CampaignLeaderboard", () => ({
  CampaignLeaderboard: () => null,
}));
vi.mock("@/components/campaigns/CampaignCreatorLeaderboard", () => ({
  CampaignCreatorLeaderboard: () => null,
}));
vi.mock("@/components/campaigns/analytics/CampaignAnalyticsSection", () => ({
  CampaignAnalyticsSection: () => null,
}));
vi.mock("@/components/accounts/ConnectWarmupWarningModal", () => ({
  ConnectWarmupWarningModal: () => null,
}));
vi.mock("@/components/ui/DateTimePicker", () => ({
  DateTimePicker: () => null,
}));
vi.mock("@/components/ui/VideoLinks", () => ({ VideoLinks: () => null }));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    toasts: [],
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));
vi.mock("@/lib/oauth-popup", () => ({ startOAuthFlow: vi.fn() }));

import CampaignDetailPage from "@/app/campaigns/[id]/page";

function hoursAgo(hours: number): string {
  return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
}

function campaignFixture(over: Record<string, unknown> = {}) {
  return {
    id: "camp-1",
    name: "Spring Push",
    color: "#2563eb",
    description: null,
    brandId: null,
    brand: null,
    createdAt: hoursAgo(24 * 10),
    paymentPerVideo: null,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    defaultHashtags: null,
    notes: null,
    dailyVideos: 1,
    requiredPlatforms: [],
    viewFreezeDays: 14,
    connectedAccounts: [],
    scheduledPosts: [],
    _count: { scheduledPosts: 0, connectedAccounts: 0 },
    ...over,
  };
}

function videoCard(postedAt: string, platform = "INSTAGRAM") {
  return {
    id: `vid-${postedAt}`,
    posts: [
      {
        id: `post-${postedAt}`,
        platform,
        platformPostId: "p1",
        caption: null,
        mediaUrl: null,
        viewCount: 100,
        likeCount: 0,
        commentCount: 0,
        postedAt,
        username: "creator1",
      },
    ],
    totalViews: 100,
    totalLikes: 0,
    totalComments: 0,
    caption: null,
    mediaUrl: null,
    postedAt,
  };
}

function mockFetch(opts: {
  campaign?: Record<string, unknown>;
  videos?: unknown[];
  effectiveViewFreezeDays?: number;
}) {
  const campaign = campaignFixture(opts.campaign ?? {});
  const res = (ok: boolean, body: unknown, status = ok ? 200 : 404) =>
    Promise.resolve({
      ok,
      status,
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(""),
    } as Response);

  const f = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/campaigns/camp-1") return res(true, campaign);
    if (url.includes("/refresh-views"))
      return res(true, { refreshesRemaining: 1, maxRefreshes: 1, isAdmin: false });
    if (url.includes("/videos"))
      return res(true, {
        videos: opts.videos ?? [],
        effectiveViewFreezeDays: opts.effectiveViewFreezeDays ?? 14,
      });
    if (url.includes("/api/posts/graph-data")) return res(true, []);
    if (url.includes("/api/accounts/sync-from-pfm"))
      return res(false, {}, 503);
    return res(false, {});
  });
  vi.stubGlobal("fetch", f);
  return f;
}

async function renderPage() {
  const view = render(<CampaignDetailPage />);
  await waitFor(() => expect(screen.getByText("Spring Push")).toBeTruthy());
  return view;
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CampaignDetailPage — view-window banner", () => {
  it("hides when every post is after the deal start and still in the window", async () => {
    mockFetch({
      videos: [videoCard(hoursAgo(36), "TIKTOK")],
      effectiveViewFreezeDays: 14,
    });
    await renderPage();

    expect(screen.queryByTestId("deal-view-window-banner")).toBeNull();
  });

  it("hides when the deal has no connected posts", async () => {
    mockFetch({ videos: [] });
    await renderPage();

    expect(screen.queryByTestId("deal-view-window-banner")).toBeNull();
  });

  it("shows when a connected post was made before the UGC Deal existed", async () => {
    mockFetch({
      campaign: { createdAt: hoursAgo(24) },
      videos: [videoCard(hoursAgo(24 * 20), "INSTAGRAM")],
      effectiveViewFreezeDays: 365,
    });
    await renderPage();

    const banner = await screen.findByTestId("deal-view-window-banner");
    expect(banner).toHaveTextContent("UGC Deal");
    expect(banner.textContent ?? "").not.toMatch(/campaign/i);
    expect(banner.textContent ?? "").not.toContain("—");
    expect(banner.textContent ?? "").not.toContain("–");
  });

  it("shows when a post is outside the resolved view-freeze window", async () => {
    mockFetch({
      campaign: { createdAt: hoursAgo(24 * 40) },
      videos: [videoCard(hoursAgo(24 * 20), "TIKTOK")],
      effectiveViewFreezeDays: 14,
    });
    await renderPage();

    expect(await screen.findByTestId("deal-view-window-banner")).toBeTruthy();
  });
});
