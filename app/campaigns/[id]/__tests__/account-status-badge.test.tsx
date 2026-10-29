// @vitest-environment jsdom
/**
 * Connected-account expired-badge label on the CREATOR campaign detail page
 * (`app/campaigns/[id]/page.tsx`) — the "second Token Expired surface" PR
 * #1113 didn't reach.
 *
 * PR #1113 taught components/accounts/AccountsContent.tsx to distinguish a POST_FOR_ME account
 * (PFM auto-refreshes the token; a flagged row is a dead refresh token /
 * revoked permission / invalidated session, NOT a real token expiry — label
 * "Needs Reconnect") from a direct-provider account (a real
 * tokenExpiresAt-based expiry — label "Token Expired"). The campaign detail
 * page's connected-account cards were out of that PR's owned paths and kept
 * showing a generic "Expired" for both classes, so the two surfaces could
 * disagree about the very same account. This test pins that the campaign
 * page now renders the SAME provider-aware label (via
 * AccountStatusIndicator / lib/posts/needs-reauth.ts's reconnectBadgeLabel).
 *
 * Same stubbing approach as connect-accounts-grid.test.tsx — the REAL page
 * component runs with heavy children stubbed and fetch routed per-URL.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";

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

function accountFixture(over: Record<string, unknown> = {}) {
  return {
    id: "acc-1",
    platform: "INSTAGRAM",
    username: "creator1",
    platformUserId: "pid-1",
    provider: "POST_FOR_ME",
    tokenExpiresAt: null,
    tokenExpired: false,
    cookieLinked: false,
    cookieExpired: false,
    cookieExpiresInDays: null,
    autoWarmup: false,
    createdAt: "2026-05-01T00:00:00.000Z",
    ...over,
  };
}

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

function mockFetchWithCampaign(campaign: Record<string, unknown>) {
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
    if (url.includes("/videos")) return res(true, { videos: [] });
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

describe("CampaignDetailPage — expired-account badge agrees with components/accounts/AccountsContent.tsx", () => {
  it('shows "Needs Reconnect" (not "Token Expired") for a flagged POST_FOR_ME account', async () => {
    mockFetchWithCampaign(
      campaignFixture({
        connectedAccounts: [
          accountFixture({
            provider: "POST_FOR_ME",
            tokenExpired: true,
          }),
        ],
        _count: { scheduledPosts: 0, connectedAccounts: 1 },
      }),
    );
    await renderPage();

    const wrapper = document.querySelector('[data-tutorial="campaign-accounts"]');
    expect(wrapper).toBeTruthy();
    expect(within(wrapper as HTMLElement).getByText("Needs Reconnect")).toBeTruthy();
    expect(within(wrapper as HTMLElement).queryByText("Token Expired")).toBeNull();
    // The old generic label must be gone entirely.
    expect(within(wrapper as HTMLElement).queryByText("Expired")).toBeNull();
  });

  it('shows "Token Expired" (not "Needs Reconnect") for a real direct-provider expiry', async () => {
    mockFetchWithCampaign(
      campaignFixture({
        connectedAccounts: [
          accountFixture({
            platform: "YOUTUBE",
            provider: "YOUTUBE_DIRECT",
            tokenExpired: true,
          }),
        ],
        _count: { scheduledPosts: 0, connectedAccounts: 1 },
      }),
    );
    await renderPage();

    const wrapper = document.querySelector('[data-tutorial="campaign-accounts"]');
    expect(wrapper).toBeTruthy();
    expect(within(wrapper as HTMLElement).getByText("Token Expired")).toBeTruthy();
    expect(within(wrapper as HTMLElement).queryByText("Needs Reconnect")).toBeNull();
  });
});


it("keeps a refreshable direct YouTube channel connected after its raw access-token expiry", async () => {
  mockFetchWithCampaign(campaignFixture({
    connectedAccounts: [accountFixture({ platform: "YOUTUBE", provider: "YOUTUBE_DIRECT", tokenExpiresAt: "2020-01-01T00:00:00.000Z", tokenExpired: false })],
    _count: { scheduledPosts: 0, connectedAccounts: 1 },
  }));
  await renderPage();
  const wrapper = document.querySelector('[data-tutorial="campaign-accounts"]') as HTMLElement;
  expect(within(wrapper).queryByText("Token Expired")).toBeNull();
  expect(within(wrapper).queryByText("Needs Reconnect")).toBeNull();
  expect(within(wrapper).getByRole("button", { name: "Disconnect account" })).toBeTruthy();
  expect(within(wrapper).queryByRole("button", { name: "Reconnect account" })).toBeNull();
});
