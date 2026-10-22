// @vitest-environment jsdom
/**
 * Deactivate campaign lives on the campaign PageHeader title row, not
 * inside Revenue Tracking / view-bonus-and-pay. Same POST/DELETE archive
 * action and owner-scoped route as before.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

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
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            whileHover,
            layout,
            ...rest
          } = props;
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

vi.mock("@/components/campaigns/ManualMatchPanel", () => ({
  ManualMatchPanel: () => {
    const React = require("react");
    return React.createElement("div", { "data-testid": "manual-match-panel" });
  },
  creatorMatchPanelEndpoints: (campaignId: string) => ({
    family: "creator",
    campaignId,
  }),
}));

vi.mock("@/components/posts/PostCard", () => ({ PostCard: () => null }));
vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: () => null,
}));
vi.mock("@/components/campaigns/CampaignStatsCard", () => ({
  CampaignStatsCard: () => null,
}));
vi.mock("@/components/campaigns/BoostCampaignPanel", () => ({
  BoostCampaignPanel: () => null,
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

function campaignFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "camp-1",
    name: "Spring Push",
    color: "#2563eb",
    description: null,
    brandId: null,
    brand: null,
    createdAt: "2026-05-01T00:00:00.000Z",
    archivedAt: null,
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
    ...overrides,
  };
}

function mockFetch(row: Record<string, unknown> = campaignFixture()) {
  const res = (ok: boolean, body: unknown, status = ok ? 200 : 404) =>
    Promise.resolve({
      ok,
      status,
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(""),
    } as Response);

  const f = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url === "/api/campaigns/camp-1/archive" && method === "POST") {
      return res(true, { ok: true, deactivated: true });
    }
    if (url === "/api/campaigns/camp-1/archive" && method === "DELETE") {
      return res(true, { ok: true, reactivated: true });
    }
    if (url === "/api/campaigns/camp-1") return res(true, row);
    if (url.includes("/refresh-views"))
      return res(true, { refreshesRemaining: 1, maxRefreshes: 1, isAdmin: false });
    if (url.includes("/videos")) return res(true, { videos: [] });
    if (url.includes("/api/posts/graph-data")) return res(true, []);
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
  vi.stubGlobal("confirm", vi.fn(() => true));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

// TESTID: `deal-status-control`. This lane's original control was
// `CampaignDeactivateControl` (`campaign-deactivate-control`); production
// superseded it with `components/campaigns/DealStatusControl` in #1463
// ("Deactivate belongs to the deal, not to its pay structure"), which renders
// the same Active/Deactivated state + Deactivate/Reactivate button. Only the
// id moved — the contract pinned here (title row, never Revenue Tracking) is
// unchanged.
describe("CampaignDetailPage — deactivate control placement", () => {
  it("sits on the PageHeader title row next to the campaign name", async () => {
    mockFetch();
    await renderPage();

    const heading = screen.getByRole("heading", { level: 1 });
    expect(within(heading).getByText("Spring Push")).toBeVisible();

    const header = heading.closest("header");
    expect(header).not.toBeNull();
    const control = within(header as HTMLElement).getByTestId(
      "deal-status-control",
    );
    expect(control).toBeVisible();
    expect(within(control).getByRole("button", { name: "Deactivate" })).toBeVisible();
    expect(within(control).getByText("Active")).toBeVisible();
  });

  it("is not inside Revenue Tracking / view bonus and pay", async () => {
    mockFetch();
    await renderPage();

    // Revenue Tracking is now one section of the combined deal settings card
    // (owner 2026-10-21). Neither the section nor the card around it may hold
    // the deal's status control.
    const heading = screen.getByRole("heading", { name: "Revenue Tracking" });
    const section = heading.closest('[data-testid="revenue-tracking-card"]') as HTMLElement;
    const card = heading.closest('[data-testid="deal-settings-card"]') as HTMLElement;
    expect(section).not.toBeNull();
    expect(card).not.toBeNull();
    for (const revenue of [section, card]) {
      expect(
        within(revenue).queryByRole("button", { name: "Deactivate" }),
      ).toBeNull();
      expect(within(revenue).queryByTestId("deal-status-control")).toBeNull();
      expect(within(revenue).queryByText("Active")).toBeNull();
    }
  });

  it("still POSTs /archive after confirm (same action)", async () => {
    const fetchMock = mockFetch();
    await renderPage();

    fireEvent.click(screen.getByRole("button", { name: "Deactivate" }));
    expect(window.confirm).toHaveBeenCalled();

    await waitFor(() => {
      const archiveCalls = fetchMock.mock.calls.filter(([input, init]) => {
        const url = String(input);
        const method = ((init as RequestInit | undefined)?.method ?? "GET").toUpperCase();
        return url === "/api/campaigns/camp-1/archive" && method === "POST";
      });
      expect(archiveCalls.length).toBe(1);
    });
  });

  it("shows Reactivate on an already deactivated campaign", async () => {
    mockFetch(
      campaignFixture({ archivedAt: "2026-08-01T00:00:00.000Z" }),
    );
    await renderPage();

    const header = screen.getByRole("heading", { level: 1 }).closest("header") as HTMLElement;
    expect(within(header).getByText("Deactivated")).toBeVisible();
    expect(within(header).getByRole("button", { name: "Reactivate" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Deactivate" })).toBeNull();
  });
});
