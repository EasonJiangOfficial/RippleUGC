// @vitest-environment jsdom
/**
 * THE BOOSTED / NORMAL ACCOUNT TOGGLE on the UGC deal page.
 *
 * Owner, 2026-08-25, verbatim:
 *
 *   *"also allow boosted campagins to post normally aswell for normal api
 *   posting they have to connect their accounts again through api, there would
 *   be 2 sets of accounts for a ugc deal, for the ugc deal page, have a boosted
 *   and normal posting tab, when they switch between itll show the different
 *   sets of accounts"*
 *
 * and, on a screenshot of the deal page showing only partner cards:
 *
 *   *"I told you to put a toggle above the accounts for connecting boosted vs
 *   normal accounts"*
 *
 * Three rules, and the asymmetry is the interesting one:
 *
 *  1. ONLY A BOOSTED DEAL GETS THE TOGGLE. A normal deal has one usable rail,
 *     so it shows its own account grid and the separate boost purchase panel,
 *     but no Boosted tab or inert preview.
 *  2. EACH DEAL DEFAULTS TO ITS OWN SET. A boosted deal opens on the partner
 *     cards; a NORMAL deal opens on its own connect grid.
 *  3. THE TWO SETS ARE DIFFERENT ACCOUNTS. The partner's token-less handles
 *     never appear in the creator's own grid (where every row carries a
 *     Disconnect button the server refuses), and the creator's own accounts
 *     never appear on the partner cards.
 *
 * Same stubbing approach as connect-accounts-grid.test.tsx — the REAL page
 * component runs with heavy children stubbed and fetch routed per-URL.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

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
    /** Keep the independent boost purchase panel real in these page tests. */
    if (/\/api\/campaigns\/camp-1\/boost$/.test(url))
      return res(true, {
        available: true,
        eligible: true,
        campaignId: "camp-1",
        boosted: campaign.fulfilment === "BOOSTED",
        boostedAt: null,
        activeCount: 0,
        entitledCount: 1,
        remainingIncluded: 1,
        ceilingCount: 3,
        chargeCredits: 0,
        recurringCredits: 0,
        cycleKey: "2026-09",
        nextChargeAt: null,
        balanceCredits: 100,
        shortfallCredits: 0,
        blockedReason: null,
        partnerCallRequired: false,
        partnerCallBookingUrl: null,
      });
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

describe("the toggle only exists where there are two rails", () => {
  it("a NORMAL deal gets no rail toggle and opens on its own grid", async () => {
    mockFetchWithCampaign(campaignFixture({ fulfilment: "NORMAL" }));
    await renderPage();

    expect(document.querySelector('[data-testid="account-rail-tabs"]')).toBeNull();
    expect(document.querySelector('[data-tutorial="campaign-accounts"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="boosted-accounts-cards"]')).toBeNull();
    expect(document.querySelector('[data-testid="boosted-preview"]')).toBeNull();
    // No "this is extra" note either — there is nothing it would be extra to.
    expect(document.querySelector('[data-testid="normal-rail-note"]')).toBeNull();
  });

  it("a NORMAL deal can still buy boosting without a boosted preview tab", async () => {
    mockFetchWithCampaign(campaignFixture({ fulfilment: "NORMAL" }));
    await renderPage();

    expect(document.querySelector('[data-testid="account-rail-tabs"]')).toBeNull();
    expect(document.querySelector('[data-testid="boosted-preview"]')).toBeNull();
    expect(document.querySelector('[data-testid="boosted-accounts-cards"]')).toBeNull();
    expect(await screen.findByTestId("boost-offer-open")).toBeTruthy();
  });

  it("a BOOSTED deal shows the toggle, defaulting to the BOOSTED set", async () => {
    mockFetchWithCampaign(campaignFixture({ fulfilment: "BOOSTED" }));
    await renderPage();

    const tabs = document.querySelector('[data-testid="account-rail-tabs"]');
    expect(tabs).toBeTruthy();
    expect(
      Array.from(tabs!.querySelectorAll("button")).map((b) => b.textContent),
    ).toEqual(["Boosted", "Normal posting"]);
    // The BOOSTED set is what is on screen before anyone touches anything.
    expect(document.querySelector('[data-testid="boosted-accounts-cards"]')).toBeTruthy();
    // The self-serve grid is NOT also mounted — the toggle SWAPS the sets, it
    // does not stack them. Its own empty state is the tell.
    expect(screen.queryByText("No Instagram accounts linked")).toBeNull();
    expect(document.querySelector('[data-testid="normal-rail-note"]')).toBeNull();
  });

  // ⛳⛳ INVERTED 2026-08-31 (owner: *"what is pending boost ... that shoudlnt
  // be a thing"*). This asserted that a NORMAL deal with `boostRequestedAt`
  // set got the BOOSTED rail. The rails follow `fulfilment` and nothing else:
  // a NORMAL deal connects its own accounts through OAuth, which is precisely
  // what the partner rail would have taken away from it.
  it("a stale boostRequestedAt does NOT put a NORMAL deal on the partner rail", async () => {
    mockFetchWithCampaign(
      campaignFixture({
        fulfilment: "NORMAL",
        boostRequestedAt: "2026-08-24T00:00:00.000Z",
      }),
    );
    await renderPage();
    expect(document.querySelector('[data-testid="account-rail-tabs"]')).toBeNull();
    // The toggle exists on every deal since 2026-09-01, but the RAIL still
    // follows `fulfilment` and nothing else: this deal opens on its own grid
    // and no partner cards are mounted anywhere.
    expect(document.querySelector('[data-testid="boosted-accounts-cards"]')).toBeNull();
    expect(document.querySelector('[data-tutorial="campaign-accounts"]')).toBeTruthy();
  });
});

describe("switching shows the OTHER set of accounts", () => {
  /**
   * The two sets on one deal, at once — a partner Instagram AND the creator's
   * own Instagram. Before the per-rail slot change the second one could not
   * even exist (the attach was refused, or it evicted the partner), so this
   * fixture is the feature.
   */
  const TWO_SETS = campaignFixture({
    fulfilment: "BOOSTED",
    connectedAccounts: [
      {
        id: "acct_partner_ig",
        platform: "INSTAGRAM",
        username: "partner_handle",
        platformUserId: "partner:partner_handle",
        provider: "PARTNER",
        partnerManaged: true,
        tokenExpiresAt: null,
        cookieLinked: false,
        cookieExpired: false,
        cookieExpiresInDays: null,
        autoWarmup: false,
        createdAt: "2026-08-01T00:00:00.000Z",
      },
      {
        id: "acct_own_ig",
        platform: "INSTAGRAM",
        username: "my_own_handle",
        platformUserId: "1789",
        provider: "POST_FOR_ME",
        partnerManaged: false,
        tokenExpiresAt: null,
        cookieLinked: false,
        cookieExpired: false,
        cookieExpiresInDays: null,
        autoWarmup: false,
        createdAt: "2026-08-20T00:00:00.000Z",
      },
    ],
    _count: { scheduledPosts: 0, connectedAccounts: 2 },
  });

  it("the BOOSTED set shows the partner handle and NOT the creator's own", async () => {
    mockFetchWithCampaign(TWO_SETS);
    await renderPage();

    const cards = document.querySelector('[data-testid="boosted-accounts-cards"]')!;
    expect(cards.textContent).toContain("partner_handle");
    expect(cards.textContent).not.toContain("my_own_handle");
  });

  it("the NORMAL set shows the creator's own account and NOT the partner handle", async () => {
    mockFetchWithCampaign(TWO_SETS);
    const { getByText } = await renderPage();

    fireEvent.click(getByText("Normal posting"));

    expect(document.querySelector('[data-testid="boosted-accounts-cards"]')).toBeNull();
    const grid = document.querySelector('[data-tutorial="campaign-accounts"]')!;
    expect(grid.textContent).toContain("my_own_handle");
    // ⛔ THE LOAD-BEARING HALF. The self-serve grid renders a Disconnect button
    // on every row, and the server refuses a creator detaching a partner
    // handle — so a partner row appearing here would be a button that only
    // ever produces a 403.
    expect(grid.textContent).not.toContain("partner_handle");
  });

  it("switching back returns to the boosted set", async () => {
    mockFetchWithCampaign(TWO_SETS);
    const { getByText } = await renderPage();

    fireEvent.click(getByText("Normal posting"));
    fireEvent.click(getByText("Boosted"));
    expect(document.querySelector('[data-testid="boosted-accounts-cards"]')).toBeTruthy();
  });
});

describe("the empty normal set explains itself without turning boosted off", () => {
  it("says what connecting buys, that it is EXTRA, and that these are separate accounts", async () => {
    // The usual state of a boosted deal: the partner has handles, the creator
    // has connected nothing of their own yet. This screen IS the feature for
    // that creator, so it has to answer "why would I" on its own.
    mockFetchWithCampaign(campaignFixture({ fulfilment: "BOOSTED" }));
    const { getByText } = await renderPage();

    fireEvent.click(getByText("Normal posting"));
    const note = document.querySelector('[data-testid="normal-rail-note"]')!;
    expect(note).toBeTruthy();
    // what it buys
    expect(note.textContent).toMatch(/post this UGC Deal yourself/i);
    // that it costs nothing
    expect(note.textContent).toMatch(/free/i);
    // ⛔ and that BOOSTED IS NOT BEING SWITCHED OFF by looking at this tab.
    expect(note.textContent).toMatch(/keeps running/i);
    // and why the same platform appears twice
    expect(note.textContent).toMatch(/separate accounts/i);
  });

  it("the four connect cards are still offered, so the tab is actionable", async () => {
    mockFetchWithCampaign(campaignFixture({ fulfilment: "BOOSTED" }));
    const { getByText } = await renderPage();

    fireEvent.click(getByText("Normal posting"));
    const grid = document.querySelector('[data-tutorial="campaign-accounts"]')!;
    expect(
      Array.from(grid.querySelectorAll("h3")).map((h) => h.textContent),
    ).toEqual(["Instagram", "TikTok", "YouTube", "Facebook"]);
  });
});
