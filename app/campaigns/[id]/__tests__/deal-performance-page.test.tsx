// @vitest-environment jsdom
/**
 * The REAL "UGC Deal performance" card on the REAL deal page (review F5,
 * 2026-10-22). DealPerformanceCard.test.tsx pins the card alone; this pins the
 * wiring the page owns: graph-data feeds the Posts metric (and its failure
 * reaches the card as "—", never 0), the stats API feeds engagement, the tiles
 * drive the chart, and a re-read of the deal refetches the stats.
 *
 * Same stubbing approach as hashtags-daily-target-row.test.tsx, except the
 * performance card is NOT stubbed, and recharts records what it is handed.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { format } from "date-fns";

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
    AreaChart: ({ data, children }: { data: unknown[]; children?: React.ReactNode }) => (
      <div data-testid="area-chart" data-rows={JSON.stringify(data)}>
        {children}
      </div>
    ),
    Area: ({ dataKey }: { dataKey: string }) => <i data-testid="area" data-key={dataKey} />,
    XAxis: Null,
    YAxis: Null,
    CartesianGrid: Null,
    Tooltip: Null,
    ResponsiveContainer: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  };
});

vi.mock("@/components/posts/PostCard", () => ({ PostCard: () => null }));
vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: () => null,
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

function campaignFixture(over: Record<string, unknown> = {}) {
  return {
    id: "camp-1",
    name: "Spring Push",
    color: "#2563eb",
    description: null,
    brandId: null,
    brand: null,
    createdAt: "2026-05-01T00:00:00.000Z",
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
    connectedAccounts: [],
    scheduledPosts: [],
    _count: { scheduledPosts: 0, connectedAccounts: 0 },
    ...over,
  };
}

const today = new Date().toISOString();
const GRAPH = [
  { date: today, status: "PUBLISHED", views: 0, platforms: ["instagram"], source: "scheduled" },
  { date: today, status: "SCHEDULED", views: 0, platforms: ["instagram"], source: "scheduled" },
  { date: today, status: "FAILED", views: 0, platforms: ["instagram"], source: "scheduled" },
];

function statsBody() {
  const zero = { views: 0, likes: 0, comments: 0, shares: 0, saved: 0 };
  const timeseries = Array.from({ length: 90 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - (89 - i));
    const last = i === 89;
    const m = last ? { ...zero, views: 1200, likes: 90 } : zero;
    return { date: format(d, "yyyy-MM-dd"), ...m, byPlatform: last ? { INSTAGRAM: m } : {} };
  });
  return {
    postCount: 1,
    rangeDays: 90,
    timeseries,
    connectedAccounts: [
      { id: "a1", platform: "INSTAGRAM", username: "glowlab", profilePictureUrl: null, followersCount: 500, mediaCount: 1, syncedPostCount: 1 },
    ],
  };
}

function mockFetch({ graphOk = true }: { graphOk?: boolean } = {}) {
  const res = (ok: boolean, body: unknown, status = ok ? 200 : 404) =>
    Promise.resolve({ ok, status, json: () => Promise.resolve(body), text: () => Promise.resolve("") } as Response);
  const f = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/campaigns/camp-1") return res(true, campaignFixture());
    if (url.includes("/refresh-views"))
      return res(true, { refreshesRemaining: 1, maxRefreshes: 1, isAdmin: false });
    if (url.includes("/videos")) return res(true, { videos: [] });
    if (url.includes("/api/posts/graph-data")) return graphOk ? res(true, GRAPH) : res(false, { error: "boom" }, 500);
    if (url.startsWith("/api/campaigns/camp-1/stats")) return res(true, statsBody());
    if (url === "/api/campaigns/camp-1/archive") return res(true, {});
    return res(false, {});
  });
  vi.stubGlobal("fetch", f);
  return f;
}

const value = (k: string) => screen.getByTestId(`metric-value-${k}`).textContent;
const chartTotal = () =>
  (JSON.parse(screen.getByTestId("area-chart").getAttribute("data-rows")!) as Array<Record<string, number>>)
    .reduce((t, r) => t + Number(r[screen.getAllByTestId("area")[0].getAttribute("data-key")!] ?? 0), 0);

async function renderPage() {
  render(<CampaignDetailPage />);
  await waitFor(() => expect(screen.getByText("Spring Push")).toBeTruthy());
  await waitFor(() => expect(screen.queryAllByTestId(/^metric-value-/)).toHaveLength(6));
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Deal page — the real performance card", () => {
  it("Posts comes from graph-data, the tile equals the chart, and tiles drive the chart", async () => {
    mockFetch();
    await renderPage();
    expect(screen.getAllByTestId("deal-performance-card")).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "Post Activity" })).toBeNull();

    // The FAILED post is not a post.
    await waitFor(() => expect(value("posts")).toBe("2"));
    expect(screen.getByTestId("performance-chart").getAttribute("data-metric")).toBe("posts");
    expect(chartTotal()).toBe(2);

    fireEvent.click(screen.getByTestId("metric-tile-views"));
    expect(screen.getByTestId("metric-tile-views").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("performance-chart").getAttribute("data-metric")).toBe("views");
    expect(value("views")).toBe("1.2K");
    expect(chartTotal()).toBe(1200);
  });

  it("graph-data failing reaches the card as Posts — with a retry, never 0", async () => {
    mockFetch({ graphOk: false });
    await renderPage();
    await waitFor(() => expect(value("posts")).toBe("—"));
    expect(screen.getByTestId("performance-chart-empty").textContent).toMatch(/couldn't load this deal's posts/i);
    // Engagement is unaffected.
    expect(value("views")).toBe("1.2K");
  });

  it("re-reading the deal refetches the stats (review F1)", async () => {
    const f = mockFetch();
    await renderPage();
    const statsCalls = () => f.mock.calls.filter((c) => String(c[0]).startsWith("/api/campaigns/camp-1/stats")).length;
    await waitFor(() => expect(statsCalls()).toBe(1));
    // Any action that re-reads the deal (connect polling, deactivate, a
    // reschedule) runs fetchCampaign; deactivate is the one a test can click.
    vi.stubGlobal("confirm", vi.fn(() => true));
    fireEvent.click(screen.getByRole("button", { name: "Deactivate" }));
    await waitFor(() => expect(statsCalls()).toBe(2));
  });
});
