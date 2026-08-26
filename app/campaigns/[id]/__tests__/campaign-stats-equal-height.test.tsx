// @vitest-environment jsdom
/**
 * Equal-height regression coverage for the four campaign stat cards
 * (Published / Scheduled / Failed / Earnings) on the CREATOR campaign
 * detail page (`app/campaigns/[id]/page.tsx`).
 *
 * Owner report (screenshot, 2026-07-16/17): "The pricing card just looks
 * off now, like it's bigger than others for some reason." Cause: #858
 * (a889fe69) moved the Today/This-month/All-time period toggle inside the
 * Earnings card between the title and the amount, adding a row of height
 * only that card carries.
 *
 * FIX (this change): `items-stretch` on the stats grid + `h-full` on the
 * motion.div grid item AND the Card inside it — CSS grid's default
 * align-items:stretch already stretches the motion.div (the actual grid
 * item) to the tallest row member, but the plain-div Card inside it does
 * not auto-fill that height on its own; h-full is what makes the four
 * *visible* card borders line up regardless of which card's content is
 * intrinsically taller.
 *
 * This is deliberately independent of (and does not touch) the anti-
 * overlap mechanism pinned by earnings-card-header.test.tsx —
 * read that file first; none of its assertions (toggle off the title's
 * line, no absolute, title truncate, toggle w-full) reference
 * card height or the classes changed here, so it needed no rewrite.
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

function statsWrapper(): HTMLElement {
  const wrapper = document.querySelector('[data-tutorial="campaign-stats"]');
  expect(wrapper).toBeTruthy();
  return wrapper as HTMLElement;
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CampaignDetailPage — stat cards equal height", () => {
  it("[happy] the stats grid stretches rows, and all four cards carry h-full", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    const wrapper = statsWrapper();
    expect(wrapper.className).toContain("items-stretch");
    // Existing responsive columns must survive the edit untouched.
    expect(wrapper.className).toContain("grid-cols-1");
    expect(wrapper.className).toContain("sm:grid-cols-2");
    expect(wrapper.className).toContain("lg:grid-cols-4");

    const gridItems = wrapper.querySelectorAll(":scope > div");
    expect(gridItems.length).toBe(4);
    gridItems.forEach((item) => {
      expect((item as HTMLElement).className).toContain("h-full");
      const card = item.firstElementChild as HTMLElement;
      expect(card.className).toContain("h-full");
    });
  });

  it("[happy] the Earnings card's toggle is compact and its title still truncates safely (min-w-0/truncate)", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    // Label is just "Earnings" since 9ccb3543f — the scope lives on the
    // toggle, not in the title as well. See earnings-card-header.test.tsx.
    const title = screen.getByText("Earnings");
    expect(title.className).toContain("truncate");
    // The title's containing column reserves shrink room via min-w-0/flex-1
    // rather than a fixed width, so it can truncate instead of squeezing.
    const column = title.closest('[class*="min-w-0"]') as HTMLElement;
    expect(column).toBeTruthy();
    expect(column.className).toContain("flex-1");

    const group = screen.getByRole("group", { name: "Earnings range" });
    const buttons = within(group).getAllByRole("button");
    expect(buttons).toHaveLength(3);
    buttons.forEach((btn) => {
      // Compact geometry is what keeps the title's truncation room.
      expect(btn.className).toContain("px-1.5");
      expect(btn.className).toContain("py-0.5");
      // Typography (visual spec § Type): this is a segmented CONTROL, so it
      // takes the `control` step — one below the `body-sm` card title it sits
      // beside — and is never set in caps. It used to be an off-scale
      // `text-[10px] uppercase`, which is the treatment reserved for quiet,
      // non-interactive micro-caps labels.
      expect(btn.className).toContain("text-control");
      expect(btn.className).not.toContain("uppercase");
      // ...and it must never grow to body size or larger and out-rank the card.
      expect(btn.className).not.toMatch(
        /\btext-(heading-\d|display-\d|body|sm|base|lg|xl)(?![\w-])/,
      );
    });
  });

  it("[negative] switching earnings scope (label length changes) does not drop h-full from any card", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    fireEvent.click(screen.getByRole("button", { name: "All time" }));
    expect(screen.getByRole("button", { name: "All time" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    const wrapper = statsWrapper();
    const gridItems = wrapper.querySelectorAll(":scope > div");
    expect(gridItems.length).toBe(4);
    gridItems.forEach((item) => {
      const card = item.firstElementChild as HTMLElement;
      expect(card.className).toContain("h-full");
    });
  });

  it("[negative] zero-count / empty-data campaign still renders all four cards with equal-height classes", async () => {
    mockFetchWithCampaign(
      campaignFixture({ scheduledPosts: [], connectedAccounts: [], _count: { scheduledPosts: 0, connectedAccounts: 0 } }),
    );
    await renderPage();

    const wrapper = statsWrapper();
    expect(within(wrapper).getByText("Published")).toBeInTheDocument();
    expect(within(wrapper).getByText("Scheduled")).toBeInTheDocument();
    expect(within(wrapper).getByText("Failed")).toBeInTheDocument();
    const gridItems = wrapper.querySelectorAll(":scope > div");
    expect(gridItems.length).toBe(4);
    gridItems.forEach((item) => {
      const card = item.firstElementChild as HTMLElement;
      expect(card.className).toContain("h-full");
    });
  });

  it("[negative] the scope toggle only ever renders on the Earnings card, never the other three", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    const wrapper = statsWrapper();
    const groups = within(wrapper).getAllByRole("group", { name: "Earnings range" });
    expect(groups).toHaveLength(1);

    const gridItems = wrapper.querySelectorAll(":scope > div");
    const nonEarningsCards = Array.from(gridItems).filter(
      (item) => !within(item as HTMLElement).queryByRole("group", { name: "Earnings range" }),
    );
    expect(nonEarningsCards).toHaveLength(3);
  });

  it("[negative] earnings-card-header.test.tsx's non-overlap contract is untouched: nothing shares the title's line, nothing is absolute", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    const title = screen.getByText("Earnings");
    const column = title.parentElement as HTMLElement;
    const group = screen.getByRole("group", { name: "Earnings range" });

    // The toggle now sits on its own full-width row UNDER the value rather
    // than wrapping beside the title, so the collision #858 fixed cannot
    // return: the title has no neighbour to be crushed by.
    expect(title.nextElementSibling).not.toBe(group);
    expect(group.className).toContain("w-full");
    expect(group.className).not.toContain("absolute");
    expect(column.className).not.toContain("absolute");
  });
});
