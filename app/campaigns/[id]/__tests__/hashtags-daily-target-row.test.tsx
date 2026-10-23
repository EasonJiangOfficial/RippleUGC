// @vitest-environment jsdom
/**
 * Same-row layout tests for the "Default Hashtags" / "Posting Target" cards
 * on the CREATOR campaign detail page (`app/campaigns/[id]/page.tsx`).
 *
 * History: "Budget & Target" (né "Daily Video Target") was redesigned per
 * #958's owner request to house an optional $ budget-cap PLANNING number
 * alongside the existing per-day posting-target control. #981 then hid the
 * budget-cap sub-section for BRAND-sponsored campaigns only (owner: "Why do
 * I see the budget cap on the creator side?... It's the brand's budget cap.
 * The creator shouldn't have access or should not be able to view that."),
 * keeping it for a creator's own campaign and COMMUNITY-org replicas.
 *
 * Owner 2026-07-23 widened the rule to unconditional-on-creator-side:
 * "budget cap is a brand campaign type thing it shouldn't appear on open
 * campaigns or campaigns you create yourself... budget cap is for brands."
 * The card is now ALWAYS "Posting Target" — the budget-cap value, usage
 * bar, explainer, and Edit control are gone from this page ENTIRELY, for
 * every ownership case (self-created, community replica, brand replica).
 * Posting target itself stays visible, and stays editable exactly where it
 * was before (`!brandControlled`), read-only on a brand-controlled campaign.
 *
 * Placement (owner-approved small-UI batch, 2026-07-24): the row moved from
 * above the Stats grid to directly under the accounts-connection section
 * (`data-tutorial="campaign-accounts"`), for every campaign — see the DOM
 * order test below.
 *
 * Combined (owner 2026-10-21: "combine these and move the new combined
 * component to right below the account connection blocks on the ugc deal
 * page"): the two cards are now two sections of ONE card,
 * `data-testid="deal-settings-card"`, under Revenue Tracking. The row keeps
 * its test id and its 2-col grid; each section keeps its own Edit and editor.
 * Revenue Tracking no longer renders after the Activity chart.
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
// A marker, not null: the page's ONE performance card (owner 2026-10-22,
// "combine these graphs into one") must be found, and must be handed the
// deal's graph-data posts. Its own behaviour is pinned in
// components/campaigns/__tests__/DealPerformanceCard.test.tsx.
vi.mock("@/components/campaigns/CampaignStatsCard", () => ({
  CampaignStatsCard: (props: { postEntries?: unknown[] }) => (
    <section data-testid="deal-performance-card" data-post-entries={props.postEntries?.length}>
      <h2>UGC Deal performance</h2>
    </section>
  ),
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

describe("CampaignDetailPage — Default Hashtags / Posting Target same-row grid", () => {
  it("[happy] wraps both cards in one responsive 2-col grid, equal-height classes present", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    const wrapper = document.querySelector('[data-testid="hashtags-daily-target-row"]');
    expect(wrapper).toBeTruthy();
    expect(wrapper!.className).toContain("grid-cols-1");
    expect(wrapper!.className).toContain("md:grid-cols-2");
    expect(wrapper!.className).toContain("items-stretch");

    // Both cards render, in order, as direct children of the row. The card
    // is ALWAYS "Posting Target" now — "Budget & Target" no longer exists
    // on this page for any ownership case.
    expect(within(wrapper as HTMLElement).getByText("Default Hashtags & @mentions")).toBeInTheDocument();
    expect(within(wrapper as HTMLElement).getByText("Posting Target")).toBeInTheDocument();
    expect(within(wrapper as HTMLElement).queryByText("Budget & Target")).not.toBeInTheDocument();

    // Equal-height guard: both sections carry h-full so a taller
    // neighbor never leaves the other floating short.
    const cardEls = wrapper!.querySelectorAll(":scope > section");
    expect(cardEls.length).toBe(2);
    cardEls.forEach((el) => expect((el as HTMLElement).className).toContain("h-full"));
    // ...and the row lives inside the combined deal settings card.
    expect(wrapper!.closest('[data-testid="deal-settings-card"]')).toBeTruthy();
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

  it("[negative] brand-sponsored campaign: Edit buttons hidden on both cards, budget cap ENTIRELY absent, card titled 'Posting Target'", async () => {
    // brandSponsored: true — mirrors what the API sends for a real brand
    // replica. No budgetCap key on the fixture — the API now omits it from
    // EVERY creator-owned row's payload, not just brand-sponsored ones (see
    // app/api/campaigns/[id]/route.ts).
    mockFetchWithCampaign(
      campaignFixture({
        brandId: "brand-1",
        brand: { id: "brand-1", name: "Acme" },
        brandSponsored: true,
      }),
    );
    await renderPage();

    const wrapper = document.querySelector('[data-testid="hashtags-daily-target-row"]');
    expect(wrapper).toBeTruthy();
    expect(within(wrapper as HTMLElement).getByText("Default Hashtags & @mentions")).toBeInTheDocument();
    expect(within(wrapper as HTMLElement).getByText("Posting Target")).toBeInTheDocument();
    const card = within(wrapper as HTMLElement).getByTestId("budget-target-card");
    expect(within(card).queryByText("Budget cap")).not.toBeInTheDocument();
    expect(within(card).queryByText("No cap set")).not.toBeInTheDocument();
    expect(within(card).queryByText(/hard-stops posting/i)).not.toBeInTheDocument();
    // Posting target itself stays visible, informational, read-only. The
    // section heading names it; the value row no longer repeats the title.
    expect(within(card).getByText("Posting Target")).toBeInTheDocument();
    expect(within(card).queryByText("Posting target")).not.toBeInTheDocument();
    expect(within(card).getByText("1 video per day")).toBeInTheDocument();
    expect(within(wrapper as HTMLElement).queryAllByRole("button", { name: "Edit" })).toHaveLength(0);
    expect(wrapper!.className).toContain("md:grid-cols-2");
  });

  it("[negative] brand-sponsored campaign that somehow still carries a budgetCap value: still never rendered (belt-and-suspenders over the API omission)", async () => {
    mockFetchWithCampaign(
      campaignFixture({
        brandId: "brand-1",
        brand: { id: "brand-1", name: "Acme" },
        brandSponsored: true,
        budgetCap: 99_999, // a stale/cached payload that somehow still carried a value
      }),
    );
    await renderPage();

    const wrapper = document.querySelector('[data-testid="hashtags-daily-target-row"]') as HTMLElement;
    const card = within(wrapper).getByTestId("budget-target-card");
    expect(within(card).queryByText("Budget cap")).not.toBeInTheDocument();
    expect(within(card).queryByText("$99,999.00")).not.toBeInTheDocument();
  });

  it("[happy] WIDENED RULE: COMMUNITY-org replica (brandSponsored: false despite brandId set) — stays fully editable, but budget cap is STILL absent (creator-owned, not org data — and budget cap is org-only now regardless)", async () => {
    mockFetchWithCampaign(
      campaignFixture({
        brandId: "brand-1",
        brand: { id: "brand-1", name: "Neighborhood Creators" },
        brandSponsored: false,
      }),
    );
    await renderPage();

    const wrapper = document.querySelector('[data-testid="hashtags-daily-target-row"]') as HTMLElement;
    expect(within(wrapper).getByText("Posting Target")).toBeInTheDocument();
    expect(within(wrapper).queryByText("Budget & Target")).not.toBeInTheDocument();
    const card = within(wrapper).getByTestId("budget-target-card");
    expect(within(card).queryByText("Budget cap")).not.toBeInTheDocument();
    expect(within(card).queryByText(/^\$/)).not.toBeInTheDocument();
    // Community replicas are still creator-owned for hashtags/daily target —
    // Edit stays available, just never for a budget cap (the control is gone).
    expect(within(wrapper).getAllByRole("button", { name: "Edit" }).length).toBeGreaterThan(0);
  });

  it("[happy] WIDENED RULE: a self-serve creator's OWN campaign (no brandId at all) also never renders budget cap, even when the fixture carries a stale value", async () => {
    mockFetchWithCampaign(campaignFixture({ budgetCap: 10_500 }));
    await renderPage();

    const wrapper = document.querySelector('[data-testid="hashtags-daily-target-row"]') as HTMLElement;
    expect(within(wrapper).getByText("Posting Target")).toBeInTheDocument();
    const card = within(wrapper).getByTestId("budget-target-card");
    expect(within(card).queryByText("Budget cap")).not.toBeInTheDocument();
    expect(within(card).queryByText("$10,500.00")).not.toBeInTheDocument();
    expect(within(card).queryByText("No cap set")).not.toBeInTheDocument();
    expect(within(card).queryByText(/hard-stops posting/i)).not.toBeInTheDocument();
  });

  it("[negative] entering hashtag edit mode preserves the 2-col grid and the neighbor card", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    const wrapper = document.querySelector('[data-testid="hashtags-daily-target-row"]') as HTMLElement;
    const editButtons = within(wrapper).getAllByRole("button", { name: "Edit" });
    fireEvent.click(editButtons[0]);

    // Hashtag card now shows its textarea; the row structure and the
    // untouched Posting Target card are still both present.
    expect(within(wrapper).getByPlaceholderText("#brand #marketing #ugc @yourbrand")).toBeInTheDocument();
    expect(within(wrapper).getByText("Posting Target")).toBeInTheDocument();
    expect(wrapper.className).toContain("md:grid-cols-2");
  });

  it("[happy] @mentions sit beside five hashtags and never count toward the 5; a sixth hashtag is still refused", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    const wrapper = document.querySelector('[data-testid="hashtags-daily-target-row"]') as HTMLElement;
    fireEvent.click(within(wrapper).getAllByRole("button", { name: "Edit" })[0]);
    const field = within(wrapper).getByPlaceholderText(
      "#brand #marketing #ugc @yourbrand",
    ) as HTMLTextAreaElement;

    fireEvent.change(field, { target: { value: "#a #b #c #d #e @nike @adidas" } });
    expect(field.value).toBe("#a #b #c #d #e @nike @adidas");
    expect(within(wrapper).getByText(/5 \/ 5 hashtags · @mentions don't count/)).toBeInTheDocument();

    fireEvent.change(field, { target: { value: "#a #b #c #d #e #f @nike @adidas" } });
    expect(field.value).toBe("#a #b #c #d #e @nike @adidas");
  });

  it("[happy] entering posting-target edit mode renders ONLY the posting-target control — no budget cap input anywhere", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    const wrapper = document.querySelector('[data-testid="hashtags-daily-target-row"]') as HTMLElement;
    const editButtons = within(wrapper).getAllByRole("button", { name: "Edit" });
    fireEvent.click(editButtons[1]);

    const card = within(wrapper).getByTestId("budget-target-card");
    expect(within(card).getByLabelText("Posting target")).toBeInTheDocument();
    expect(within(card).getByText("videos per day")).toBeInTheDocument();
    expect(within(card).queryByLabelText("Budget cap")).not.toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Clear" })).not.toBeInTheDocument();
    expect(within(wrapper).getByText("Default Hashtags & @mentions")).toBeInTheDocument();
    expect(wrapper.className).toContain("md:grid-cols-2");
  });

  it("[negative] null/empty hashtags fall back to placeholder text without breaking the row; posting target renders alone, no budget-cap copy anywhere", async () => {
    mockFetchWithCampaign(campaignFixture({ defaultHashtags: null }));
    await renderPage();

    const wrapper = document.querySelector('[data-testid="hashtags-daily-target-row"]') as HTMLElement;
    expect(within(wrapper).getByText("No default hashtags or @mentions set")).toBeInTheDocument();
    const card = within(wrapper).getByTestId("budget-target-card");
    expect(within(card).getByText("1 video per day")).toBeInTheDocument();
    expect(within(card).queryByText("No cap set")).not.toBeInTheDocument();
    expect(within(card).queryByText(/hard-stops posting/i)).not.toBeInTheDocument();
    expect(wrapper.className).toContain("md:grid-cols-2");
  });

  it("[happy] placement: the row renders directly under the accounts-connection section (data-tutorial=\"campaign-accounts\"), for every campaign", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    const accountsSection = document.querySelector('[data-tutorial="campaign-accounts"]');
    const wrapper = document.querySelector('[data-testid="hashtags-daily-target-row"]');
    expect(accountsSection).toBeTruthy();
    expect(wrapper).toBeTruthy();

    // DOCUMENT_POSITION_FOLLOWING (4) means `wrapper` comes AFTER
    // `accountsSection` in document order — i.e. directly under it, not
    // above the Stats grid like before.
    const position = accountsSection!.compareDocumentPosition(wrapper!);
    expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("CampaignDetailPage — ONE deal performance card (2026-10-22)", () => {
  it("renders one performance card fed by graph-data, and no separate Post Activity card", async () => {
    const f = mockFetchWithCampaign(campaignFixture());
    f.mockImplementation(((input: RequestInfo | URL) => {
      const url = String(input);
      const res = (ok: boolean, body: unknown) =>
        Promise.resolve({ ok, status: ok ? 200 : 404, json: () => Promise.resolve(body), text: () => Promise.resolve("") } as Response);
      if (url === "/api/campaigns/camp-1") return res(true, campaignFixture());
      if (url.includes("/api/posts/graph-data")) {
        return res(true, [
          { date: new Date().toISOString(), status: "PUBLISHED", views: 0, platforms: ["instagram"], source: "scheduled" },
          { date: new Date().toISOString(), status: "SCHEDULED", views: 0, platforms: ["tiktok"], source: "scheduled" },
        ]);
      }
      return res(false, {});
    }) as never);
    await renderPage();

    await waitFor(() =>
      expect(screen.getByTestId("deal-performance-card").getAttribute("data-post-entries")).toBe("2"),
    );
    expect(screen.getAllByTestId("deal-performance-card")).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "Post Activity" })).toBeNull();
    expect(screen.queryByTestId("post-activity-controls")).toBeNull();
  });
});

describe("CampaignDetailPage — combined deal settings card", () => {
  const card = () => screen.getByTestId("deal-settings-card");
  const revenueSection = () => within(card()).getByTestId("revenue-tracking-card");
  const revenueEdit = () =>
    within(
      within(card())
        .getByRole("heading", { name: "Revenue Tracking" })
        .closest("div.justify-between") as HTMLElement,
    ).queryByRole("button", { name: /^Edit$/ });
  const row = () => within(card()).getByTestId("hashtags-daily-target-row");
  const hashtagEditor = () => screen.queryByPlaceholderText("#brand #marketing #ugc @yourbrand");
  const targetEditor = () => screen.queryByLabelText("Posting target");

  it("[happy] Revenue Tracking, Default Hashtags and Posting Target render inside ONE card", async () => {
    mockFetchWithCampaign(campaignFixture({ defaultHashtags: "#spring @acme" }));
    await renderPage();

    expect(screen.getAllByTestId("deal-settings-card")).toHaveLength(1);
    expect(within(card()).getByRole("heading", { name: "Revenue Tracking" })).toBeInTheDocument();
    expect(within(card()).getByText("Default Hashtags & @mentions")).toBeInTheDocument();
    expect(within(card()).getByText("Posting Target")).toBeInTheDocument();
    // One home per figure: each heading and value exists once on the page.
    expect(screen.getAllByRole("heading", { name: "Revenue Tracking" })).toHaveLength(1);
    expect(screen.getAllByText("Default Hashtags & @mentions")).toHaveLength(1);
    expect(screen.getAllByText("Posting Target")).toHaveLength(1);
    expect(screen.getAllByText("#spring @acme")).toHaveLength(1);
    expect(screen.getAllByText("1 video per day")).toHaveLength(1);
    // Revenue sits on top, the hashtags/posting-target row under it.
    expect(
      revenueSection().compareDocumentPosition(row()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("[happy] the card is the very next section after the accounts section", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    const accountsSection = document.querySelector('[data-tutorial="campaign-accounts"]');
    expect(accountsSection).toBeTruthy();
    expect(accountsSection!.nextElementSibling).toBe(card());
  });

  it("[negative] Revenue Tracking no longer renders after the performance chart", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    const activity = screen.getByRole("heading", { name: "UGC Deal performance" });
    const revenue = screen.getAllByRole("heading", { name: "Revenue Tracking" });
    expect(revenue).toHaveLength(1);
    // Revenue Tracking PRECEDES the activity chart — nothing of it follows.
    expect(
      revenue[0].compareDocumentPosition(activity) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryAllByTestId("revenue-tracking-card")).toHaveLength(1);
    expect(card().contains(activity)).toBe(false);
  });

  it("[happy] the hashtags Edit opens only the hashtags editor", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    const [hashtagsEdit] = within(row()).getAllByRole("button", { name: "Edit" });
    fireEvent.click(hashtagsEdit);

    expect(hashtagEditor()).toBeInTheDocument();
    expect(targetEditor()).toBeNull();
    expect(revenueEdit()).toBeInTheDocument(); // revenue still read-only
    expect(within(revenueSection()).queryByRole("button", { name: /^Save$/ })).toBeNull();
    // The posting-target Edit is still offered; the hashtags one is gone.
    expect(within(row()).getAllByRole("button", { name: "Edit" })).toHaveLength(1);
  });

  it("[happy] the posting-target Edit opens only the posting-target editor", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    const [, targetEdit] = within(row()).getAllByRole("button", { name: "Edit" });
    fireEvent.click(targetEdit);

    expect(targetEditor()).toBeInTheDocument();
    expect(hashtagEditor()).toBeNull();
    expect(revenueEdit()).toBeInTheDocument();
    expect(within(revenueSection()).queryByRole("button", { name: /^Save$/ })).toBeNull();
    expect(within(row()).getAllByRole("button", { name: "Edit" })).toHaveLength(1);
  });

  it("[happy] the Revenue Tracking Edit opens only the pay editor", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    fireEvent.click(revenueEdit()!);

    expect(revenueEdit()).toBeNull();
    expect(within(revenueSection()).getByRole("button", { name: /^Save$/ })).toBeInTheDocument();
    expect(hashtagEditor()).toBeNull();
    expect(targetEditor()).toBeNull();
    expect(within(row()).getAllByRole("button", { name: "Edit" })).toHaveLength(2);
  });

  /**
   * Save isolation. The PATCH echoes the stored row with the body merged in,
   * like app/api/campaigns/[id] does, so a save that leaked another section's
   * field (or reset its state) would show up both in the body and on screen.
   */
  function mockFetchWithPatchEcho(campaign: Record<string, unknown>) {
    const patches: Array<Record<string, unknown>> = [];
    let row = { ...campaign };
    const res = (ok: boolean, body: unknown, status = ok ? 200 : 404) =>
      Promise.resolve({
        ok,
        status,
        json: () => Promise.resolve(body),
        text: () => Promise.resolve(""),
      } as Response);
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/campaigns/camp-1" && init?.method === "PATCH") {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          patches.push(body);
          row = { ...row, ...body };
          return res(true, row);
        }
        if (url === "/api/campaigns/camp-1") return res(true, row);
        if (url.includes("/refresh-views"))
          return res(true, { refreshesRemaining: 1, maxRefreshes: 1, isAdmin: false });
        if (url.includes("/videos")) return res(true, { videos: [] });
        if (url.includes("/api/posts/graph-data")) return res(true, []);
        return res(false, {});
      }),
    );
    return patches;
  }

  const savingFixture = () =>
    campaignFixture({ defaultHashtags: "#old @acme", dailyVideos: 2, paymentPerVideo: 25 });

  it("[happy] saving the hashtags PATCHes only defaultHashtags; posting target and pay are unchanged", async () => {
    const patches = mockFetchWithPatchEcho(savingFixture());
    await renderPage();

    fireEvent.click(within(row()).getAllByRole("button", { name: "Edit" })[0]);
    fireEvent.change(hashtagEditor()!, { target: { value: "#new @acme" } });
    fireEvent.click(within(row()).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(hashtagEditor()).toBeNull());
    expect(patches).toEqual([{ defaultHashtags: "#new @acme" }]);
    expect(within(row()).getByText("#new @acme")).toBeInTheDocument();
    expect(within(row()).getByText("2 videos per day")).toBeInTheDocument();
    expect(within(revenueSection()).getAllByText("$25.00").length).toBeGreaterThan(0);
    expect(revenueEdit()).toBeInTheDocument();
  });

  it("[happy] saving the posting target PATCHes only dailyVideos; hashtags and pay are unchanged", async () => {
    const patches = mockFetchWithPatchEcho(savingFixture());
    await renderPage();

    fireEvent.click(within(row()).getAllByRole("button", { name: "Edit" })[1]);
    fireEvent.change(targetEditor()!, { target: { value: "4" } });
    fireEvent.click(within(row()).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(targetEditor()).toBeNull());
    expect(patches).toEqual([{ dailyVideos: 4 }]);
    expect(within(row()).getByText("4 videos per day")).toBeInTheDocument();
    expect(within(row()).getByText("#old @acme")).toBeInTheDocument();
    expect(within(revenueSection()).getAllByText("$25.00").length).toBeGreaterThan(0);
  });

  it("[happy] saving Revenue Tracking never sends hashtags or posting target; both still show their values", async () => {
    const patches = mockFetchWithPatchEcho(savingFixture());
    await renderPage();

    fireEvent.click(revenueEdit()!);
    fireEvent.click(within(revenueSection()).getByRole("button", { name: /^Save$/ }));

    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).not.toHaveProperty("defaultHashtags");
    expect(patches[0]).not.toHaveProperty("dailyVideos");
    expect(within(row()).getByText("#old @acme")).toBeInTheDocument();
    expect(within(row()).getByText("2 videos per day")).toBeInTheDocument();
  });

  it("[negative] brand-controlled deal: the whole card is read-only — no Edit on any section, pay 'Set by' the brand", async () => {
    mockFetchWithCampaign(
      campaignFixture({
        brandId: "brand-1",
        brand: { id: "brand-1", name: "Acme" },
        brandSponsored: true,
      }),
    );
    await renderPage();

    expect(within(card()).queryAllByRole("button", { name: /^Edit$/ })).toHaveLength(0);
    expect(within(card()).getByText("Set by Acme")).toBeInTheDocument();
    expect(within(card()).getByText("1 video per day")).toBeInTheDocument();
  });
});
