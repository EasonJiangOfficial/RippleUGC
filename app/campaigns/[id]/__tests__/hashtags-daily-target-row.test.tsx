// @vitest-environment jsdom
/**
 * Same-row layout tests for the "Default Hashtags" / "Daily Video Target"
 * cards on the CREATOR campaign detail page (`app/campaigns/[id]/page.tsx`).
 *
 * Owner request (verbatim): "put these in the same row on the campaign
 * page" — the two cards were stacked full-width rows; now they share one
 * responsive 2-col grid (`data-testid="hashtags-daily-target-row"`),
 * matching #864's connect-cards grid / #847's admin same-row cards idiom.
 *
 * Pins:
 *  - the wrapper carries `grid-cols-1` + `md:grid-cols-2` + `items-stretch`,
 *  - both cards carry `h-full` so a long hashtag list can't leave the
 *    Daily Video Target card floating short,
 *  - each card's internal markup/conditional rendering (edit mode,
 *    brandId-gated Edit button) survives the wrap unchanged.
 *
 * Same stubbing approach as connect-accounts-grid.test.tsx — the REAL page
 * component runs with heavy children stubbed and fetch routed per-URL.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";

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
    if (url.includes("/api/accounts/sync-from-pfm")) return res(false, {}, 503);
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

describe("CampaignDetailPage — Default Hashtags / Daily Video Target same-row grid", () => {
  it("[happy] wraps both cards in one responsive 2-col grid, equal-height classes present", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    const wrapper = document.querySelector('[data-testid="hashtags-daily-target-row"]');
    expect(wrapper).toBeTruthy();
    expect(wrapper!.className).toContain("grid-cols-1");
    expect(wrapper!.className).toContain("md:grid-cols-2");
    expect(wrapper!.className).toContain("items-stretch");

    // Both cards render, in order, as direct children of the row.
    expect(within(wrapper as HTMLElement).getByText("Default Hashtags")).toBeInTheDocument();
    expect(within(wrapper as HTMLElement).getByText("Daily Video Target")).toBeInTheDocument();

    // Equal-height guard: both card boxes carry h-full so a taller
    // neighbor never leaves the other floating short.
    const cardEls = wrapper!.querySelectorAll(":scope > div");
    expect(cardEls.length).toBe(2);
    cardEls.forEach((el) => expect((el as HTMLElement).className).toContain("h-full"));
  });

  it("[happy] a long hashtag list wraps without overflow inside the half-width card", async () => {
    const longHashtags = Array.from({ length: 5 }, (_, i) => `#reallylongpromotionalhashtagnumber${i}nospacesatallwhatsoever`).join(" ");
    mockFetchWithCampaign(campaignFixture({ defaultHashtags: longHashtags }));
    await renderPage();

    const hashtagText = screen.getByText(longHashtags);
    expect(hashtagText).toBeInTheDocument();
    // break-words (overflow-wrap:break-word) is the mechanism that lets an
    // unbroken long token wrap inside the fixed-width column instead of
    // overflowing it.
    expect(hashtagText.className).toContain("break-words");
  });

  it("[negative] brandId set: Edit buttons hidden on both cards, but the 2-col row still renders both", async () => {
    mockFetchWithCampaign(campaignFixture({ brandId: "brand-1", brand: { id: "brand-1", name: "Acme" } }));
    await renderPage();

    const wrapper = document.querySelector('[data-testid="hashtags-daily-target-row"]');
    expect(wrapper).toBeTruthy();
    expect(within(wrapper as HTMLElement).getByText("Default Hashtags")).toBeInTheDocument();
    expect(within(wrapper as HTMLElement).getByText("Daily Video Target")).toBeInTheDocument();
    expect(within(wrapper as HTMLElement).queryAllByRole("button", { name: "Edit" })).toHaveLength(0);
    expect(wrapper!.className).toContain("md:grid-cols-2");
  });

  it("[negative] entering hashtag edit mode preserves the 2-col grid and the neighbor card", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    const wrapper = document.querySelector('[data-testid="hashtags-daily-target-row"]') as HTMLElement;
    const editButtons = within(wrapper).getAllByRole("button", { name: "Edit" });
    fireEvent.click(editButtons[0]);

    // Hashtag card now shows its textarea; the row structure and the
    // untouched Daily Video Target card are still both present.
    expect(within(wrapper).getByPlaceholderText("#brand #marketing #ugc")).toBeInTheDocument();
    expect(within(wrapper).getByText("Daily Video Target")).toBeInTheDocument();
    expect(wrapper.className).toContain("md:grid-cols-2");
  });

  it("[negative] entering daily-video-target edit mode preserves the 2-col grid and the neighbor card", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    const wrapper = document.querySelector('[data-testid="hashtags-daily-target-row"]') as HTMLElement;
    const editButtons = within(wrapper).getAllByRole("button", { name: "Edit" });
    fireEvent.click(editButtons[1]);

    expect(within(wrapper).getByText("videos per day")).toBeInTheDocument();
    expect(within(wrapper).getByText("Default Hashtags")).toBeInTheDocument();
    expect(wrapper.className).toContain("md:grid-cols-2");
  });

  it("[negative] null/empty hashtags fall back to placeholder text without breaking the row", async () => {
    mockFetchWithCampaign(campaignFixture({ defaultHashtags: null }));
    await renderPage();

    const wrapper = document.querySelector('[data-testid="hashtags-daily-target-row"]') as HTMLElement;
    expect(within(wrapper).getByText("No default hashtags set")).toBeInTheDocument();
    expect(within(wrapper).getByText("1 video per day")).toBeInTheDocument();
    expect(wrapper.className).toContain("md:grid-cols-2");
  });
});
