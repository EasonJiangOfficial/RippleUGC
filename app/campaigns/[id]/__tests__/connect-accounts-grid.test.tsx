// @vitest-environment jsdom
/**
 * Platform connect-cards grid layout tests for the CREATOR campaign detail
 * page (`app/campaigns/[id]/page.tsx`).
 *
 * The four platform connect cards (Instagram, TikTok, YouTube, Facebook)
 * live inside a single `data-tutorial="campaign-accounts"` wrapper. Owner
 * request (2026-07-16): stop rendering 4-across in one row on wide screens —
 * always a 2x2 grid (1 col on mobile, 2 cols from `sm` up).
 *
 * Pins:
 *  - the wrapper carries `grid-cols-1` + `sm:grid-cols-2` and NEVER a
 *    4-column class (`grid-cols-4` / `2xl:grid-cols-4`),
 *  - all four platform cards render, in the fixed order
 *    Instagram, TikTok, YouTube, Facebook.
 *
 * Same stubbing approach as brand-theme-mount.test.tsx — the REAL page
 * component runs with heavy children stubbed and fetch routed per-URL.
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

describe("CampaignDetailPage — connect-accounts grid layout", () => {
  it("wraps the platform cards in a 2-col grid, never a 4-col row", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    const wrapper = document.querySelector('[data-tutorial="campaign-accounts"]');
    expect(wrapper).toBeTruthy();
    expect(wrapper!.className).toContain("grid-cols-1");
    expect(wrapper!.className).toContain("sm:grid-cols-2");
    expect(wrapper!.className).not.toMatch(/grid-cols-4/);
    expect(wrapper!.className).not.toMatch(/2xl:grid-cols-4/);
  });

  /**
   * Owner 2026-08-20: "theres weird gaps, the heights should be standardized".
   * These four are PEERS — one card per platform — so the row must be regular.
   * The settings page's `items-start` rows pair genuinely different things and
   * are explicitly NOT covered by this: do not generalise from here.
   */
  it("lets the cards fill the row height — no items-start on a uniform grid", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    const wrapper = document.querySelector('[data-tutorial="campaign-accounts"]');
    expect(wrapper!.className).not.toMatch(/items-start/);
  });

  /**
   * Facebook was the outlier at 280px against 183-209px, purely because its
   * empty state carried four lines of Meta-flow instructions. Only the part
   * you need BEFORE clicking Connect stays; the rest is already said by the
   * connect flow's own failure message.
   */
  it("keeps the Facebook caveat to the one fact that changes what you do", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    const note = screen.getByText(/Page you admin/i).closest("p")!;
    expect(note.textContent).toMatch(/not a personal profile/i);
    expect(note.textContent).not.toMatch(/every permission/i);
    expect(note.textContent).not.toMatch(/tick the Page/i);
    // One sentence, not a paragraph.
    expect(note.textContent!.length).toBeLessThan(80);
  });

  it("renders all four platform cards, in order: Instagram, TikTok, YouTube, Facebook", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    const wrapper = document.querySelector('[data-tutorial="campaign-accounts"]');
    expect(wrapper).toBeTruthy();
    const headings = Array.from(wrapper!.querySelectorAll("h3")).map(
      (h) => h.textContent,
    );
    expect(headings).toEqual(["Instagram", "TikTok", "YouTube", "Facebook"]);
  });

  /**
   * ⚠️ RE-EXPRESSED 2026-08-27. This asserted that a boosted deal shows the
   * single `boosted-accounts-empty` banner INSTEAD of the connect grid. Owner,
   * verbatim, twice: *"the social media connection on the page should show book
   * meeting on each social media platform card"* and *"the social media
   * platform cards sohuld be there"*. The banner is gone; the property it was
   * protecting — a partner-run deal must never tell the creator to Connect —
   * survives verbatim below, and is now joined by the four cards the owner
   * asked for.
   */
  it("a boosted deal keeps all five platform cards (Snapchat always shown) and never says Connect", async () => {
    mockFetchWithCampaign(campaignFixture({ fulfilment: "BOOSTED" }));
    await renderPage();

    const wrapper = await screen.findByTestId("boosted-accounts-cards");
    expect(Array.from(wrapper.querySelectorAll("h3")).map((h) => h.textContent)).toEqual([
      "Instagram",
      "TikTok",
      "YouTube",
      "Facebook",
      // Owner 2026-10-19: "dont hide the card how would the user know how to
      // connect with snapchat if the card to connect is hidden".
      "Snapchat",
    ]);
    // The property the old banner test protected, unchanged.
    expect(screen.queryByRole("button", { name: /^Connect$/ })).toBeNull();
    expect(screen.queryByText(/Connect Instagram/i)).toBeNull();
  });

  /**
   * ⛳⛳ INVERTED 2026-08-31. This asserted that a NORMAL deal with
   * `boostRequestedAt` set got the PARTNER-RAIL cards instead of the connect
   * grid. Owner: *"what is pending boost"*, *"that shoudlnt be a thing"*.
   *
   * ⛔ AND THE INVERSION IS THE SAFE DIRECTION, not merely the consistent one.
   * A NORMAL deal that was shown partner cards had its self-serve Connect grid
   * taken away over a stale column: nothing had been charged, no partner was
   * assigned, so the creator could neither connect their own accounts nor have
   * anyone connect them. The grid follows `fulfilment`.
   */
  it("a stale boostRequestedAt still gets the self-serve connect grid", async () => {
    mockFetchWithCampaign(
      campaignFixture({
        fulfilment: "NORMAL",
        boostRequestedAt: "2026-08-27T00:00:00.000Z",
      }),
    );
    await renderPage();

    // One Connect button per platform, which is the grid this deal must keep.
    expect((await screen.findAllByRole("button", { name: /^Connect$/ })).length)
      .toBeGreaterThan(0);
    expect(screen.queryByTestId("boosted-accounts-cards")).toBeNull();
  });
});
