// @vitest-environment jsdom
/**
 * The UGC deal page shows a tracking-only account (added by username,
 * provider PUBLIC_HANDLE) in its platform card, with the "Tracking only" chip
 * and a Log in link (owner 2026-11-03: "if they want to post tell them to
 * connect their accounts again to post"). Legacy PARTNER rows stay hidden.
 *
 * Same stubbing approach as account-status-badge.test.tsx — the REAL page
 * component runs with heavy children stubbed and fetch routed per-URL.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within, fireEvent } from "@testing-library/react";

const launch = vi.hoisted(() =>
  vi.fn(() => ({ mode: "redirect" as const })),
);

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
    ResponsiveContainer: ({ children }: { children?: React.ReactNode }) => children ?? null,
  };
});

vi.mock("@/components/posts/PostCard", () => ({ PostCard: () => null }));
vi.mock("@/components/campaigns/InspirationSection", () => ({ InspirationSection: () => null }));
vi.mock("@/components/campaigns/CampaignStatsCard", () => ({ CampaignStatsCard: () => null }));
vi.mock("@/components/campaigns/ManualMatchPanel", () => ({
  ManualMatchPanel: () => null,
  creatorMatchPanelEndpoints: () => ({}),
}));
vi.mock("@/components/brand/DocumentList", () => ({ DocumentList: () => null }));
vi.mock("@/components/creator/PayoutInfoCard", () => ({ PayoutInfoCard: () => null }));
vi.mock("@/components/campaigns/CampaignLeaderboard", () => ({ CampaignLeaderboard: () => null }));
vi.mock("@/components/campaigns/CampaignCreatorLeaderboard", () => ({
  CampaignCreatorLeaderboard: () => null,
}));
vi.mock("@/components/campaigns/analytics/CampaignAnalyticsSection", () => ({
  CampaignAnalyticsSection: () => null,
}));
vi.mock("@/components/accounts/ConnectWarmupWarningModal", () => ({
  ConnectWarmupWarningModal: () => null,
}));
// Pass straight through the warmed-up-account warning (its own suite).
vi.mock("@/lib/hooks/useConnectWithWarning", () => ({
  useConnectWithWarning: (run: (p: string) => void) => ({
    requestConnect: run,
    modalProps: { isOpen: false, onCancel: () => {}, onConfirm: () => {} },
  }),
}));
vi.mock("@/components/ui/DateTimePicker", () => ({ DateTimePicker: () => null }));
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
vi.mock("@/lib/oauth-popup", () => ({
  launchOAuthWithPopupFallback: launch,
  isPopupDefinitelyOpen: () => false,
}));

import CampaignDetailPage from "@/app/campaigns/[id]/page";

function accountFixture(over: Record<string, unknown> = {}) {
  return {
    id: "acc-1",
    platform: "INSTAGRAM",
    username: "creator1",
    platformUserId: "pid-1",
    provider: "POST_FOR_ME",
    partnerManaged: false,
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

function campaignFixture(accounts: Record<string, unknown>[]) {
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
    connectedAccounts: accounts,
    scheduledPosts: [],
    _count: { scheduledPosts: 0, connectedAccounts: accounts.length },
  };
}

function mockFetch(campaign: Record<string, unknown>) {
  const res = (ok: boolean, body: unknown, status = ok ? 200 : 404) =>
    Promise.resolve({
      ok,
      status,
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(""),
    } as Response);
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/campaigns/camp-1") return res(true, campaign);
      if (url.includes("/refresh-views"))
        return res(true, { refreshesRemaining: 1, maxRefreshes: 1, isAdmin: false });
      if (url.includes("/videos")) return res(true, { videos: [] });
      if (url.includes("/api/posts/graph-data")) return res(true, []);
      if (url.includes("/api/accounts/sync-from-pfm")) return res(false, {}, 503);
      return res(false, {});
    }),
  );
}

async function renderPage() {
  render(<CampaignDetailPage />);
  await waitFor(() => expect(screen.getByText("Spring Push")).toBeTruthy());
  return document.querySelector('[data-tutorial="campaign-accounts"]') as HTMLElement;
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a tracking-only account on the UGC deal page", () => {
  it("shows in its platform card with the chip, the line and no reconnect", async () => {
    mockFetch(
      campaignFixture([
        // A stale tokenExpired must not turn it into a reconnect row.
        accountFixture({ id: "handle-ig", provider: "PUBLIC_HANDLE", username: "maya.creates", tokenExpired: true }),
      ]),
    );
    const grid = await renderPage();
    expect(within(grid).getByText("@maya.creates")).toBeTruthy();
    expect(within(grid).getByTestId("tracking-only-badge").textContent).toBe("Tracking only");
    expect(
      within(grid).getByText((_, el) => el?.tagName === "P" && el.textContent === "Views update on their own. Log in to post from Ripple."),
    ).toBeTruthy();
    expect(within(grid).queryByRole("button", { name: "Reconnect account" })).toBeNull();
    expect(within(grid).queryByText(/Needs Reconnect|Token Expired/)).toBeNull();
    // The student can still unlink it from the deal like any account.
    expect(within(grid).getByRole("button", { name: "Disconnect account" })).toBeTruthy();
  });

  it("Log in starts this deal's connect for that platform", async () => {
    mockFetch(
      campaignFixture([
        accountFixture({ id: "handle-tt", platform: "TIKTOK", provider: "PUBLIC_HANDLE", username: "maya.tok" }),
      ]),
    );
    const grid = await renderPage();
    fireEvent.click(within(grid).getByRole("button", { name: "Log in" }));
    expect(launch).toHaveBeenCalledWith("/api/oauth/tiktok?campaignId=camp-1");
  });

  it("a YouTube handle reads as an @handle", async () => {
    mockFetch(
      campaignFixture([
        accountFixture({ id: "handle-yt", platform: "YOUTUBE", provider: "PUBLIC_HANDLE", username: "mayamakes" }),
      ]),
    );
    const grid = await renderPage();
    expect(within(grid).getByText("@mayamakes")).toBeTruthy();
  });

  it("a legacy PARTNER row stays hidden", async () => {
    mockFetch(
      campaignFixture([
        accountFixture({ id: "partner-ig", provider: "PARTNER", partnerManaged: true, username: "old.partner" }),
      ]),
    );
    const grid = await renderPage();
    expect(within(grid).queryByText("@old.partner")).toBeNull();
    expect(within(grid).queryByTestId("tracking-only-badge")).toBeNull();
  });

  it("a login account shows no chip and no Log in", async () => {
    mockFetch(campaignFixture([accountFixture({ username: "maya.login" })]));
    const grid = await renderPage();
    expect(within(grid).getByText("@maya.login")).toBeTruthy();
    expect(within(grid).queryByTestId("tracking-only-badge")).toBeNull();
    expect(within(grid).queryByRole("button", { name: "Log in" })).toBeNull();
  });
});
