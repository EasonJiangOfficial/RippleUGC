// @vitest-environment jsdom
/**
 * The converted-deal prompt on the deal page (owner 2026-10-21: boosted deals
 * = "Convert + in-app prompt"). The server marks a deal that was boosted and
 * still has no account of the creator's own as `boostEnded`; the page then
 * says the exact owner-approved sentence and offers the existing connect flow.
 * PARTNER rows (the retired boosted rail) are never listed.
 *
 * Same stubbing approach as connect-accounts-grid.test.tsx.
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

const PROMPT = "Boosted posting has ended. Connect your own accounts to keep posting.";

describe("CampaignDetailPage — boost-ended prompt", () => {
  // SPEC CHANGE (review UI-3, 2026-10-22, under the owner's 2026-10-20 rule
  // "dont have ui repeating same info multiple times"): the notice used to
  // carry its own "Connect account" menu right above the four per-platform
  // Connect cards. It is text only now; those cards are the action.
  it("shows the exact prompt, text only, above the deal's own Connect cards", async () => {
    mockFetchWithCampaign(campaignFixture({ boostEnded: true, fulfilment: "NORMAL" }));
    await renderPage();

    const notice = screen.getByTestId("boost-ended-notice");
    expect(notice).toHaveTextContent(PROMPT);
    expect(within(notice).queryAllByRole("button")).toHaveLength(0);
    expect(within(notice).queryAllByRole("link")).toHaveLength(0);
    expect(screen.queryByTestId("boost-ended-connect")).toBeNull();
    // The way out is still on screen: each platform card's own Connect.
    const connect = screen.getAllByRole("button", { name: /^Connect$/ });
    expect(connect).toHaveLength(4);
  });

  it("shows no prompt when boostEnded is false", async () => {
    mockFetchWithCampaign(campaignFixture({ boostEnded: false }));
    await renderPage();
    expect(screen.queryByTestId("boost-ended-notice")).toBeNull();
    expect(screen.queryByText(PROMPT)).toBeNull();
  });

  it("shows no prompt on an older payload without the field", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();
    expect(screen.queryByTestId("boost-ended-notice")).toBeNull();
  });

  it("never lists a PARTNER row, and shows no rail toggle or boosted copy", async () => {
    mockFetchWithCampaign(
      campaignFixture({
        boostEnded: true,
        fulfilment: "NORMAL",
        connectedAccounts: [
          { id: "p1", platform: "INSTAGRAM", username: "partner_handle", provider: "PARTNER", partnerManaged: true, tokenExpiresAt: null },
        ],
      }),
    );
    await renderPage();
    expect(screen.queryByText(/partner_handle/)).toBeNull();
    expect(screen.queryByTestId("account-rail-tabs")).toBeNull();
    expect(screen.queryByTestId("boosted-mark")).toBeNull();
    expect(document.body.textContent?.replace(PROMPT, "")).not.toMatch(/boost|swello|snapchat/i);
  });
});
