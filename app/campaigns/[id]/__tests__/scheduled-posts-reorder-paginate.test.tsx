// @vitest-environment jsdom
/**
 * "Scheduled Posts" section on the CREATOR campaign detail page
 * (`app/campaigns/[id]/page.tsx`):
 *  - now renders AFTER "Posted Videos" (owner request — was before it),
 *  - paginates at 5 rows/page (client-side slice of the already-loaded
 *    campaign.scheduledPosts array — no separate limit/offset endpoint),
 *  - the header count badge always shows the TOTAL matching-filter count,
 *    never the current page's row count,
 *  - changing the platform filter or sort resets to page 1,
 *  - <=5 items renders no pagination controls at all.
 *
 * Same stubbing approach as posted-videos-gallery.test.tsx — the REAL page
 * component runs with heavy children stubbed and fetch routed per-URL;
 * PostCard is stubbed to a tiny identifiable node so row counts/order are
 * assertable without depending on its internal render.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "camp-1" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));

// framer-motion → plain elements, cached per tag (uncached Proxy mocks
// remount subtrees per render).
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

// PostCard → a tiny identifiable stub so row count/order/id is assertable
// without depending on its internal render (it has its own coverage).
vi.mock("@/components/posts/PostCard", () => ({
  PostCard: ({ id }: { id: string }) => {
    const React = require("react");
    return React.createElement(
      "div",
      { "data-testid": "post-card", "data-post-id": id },
      id,
    );
  },
}));

vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: () => null,
}));
vi.mock("@/components/campaigns/CampaignStatsCard", () => ({
  CampaignStatsCard: () => null,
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

interface PostFixture {
  id: string;
  description: string;
  status: string;
  scheduledAt: string;
  createdAt: string;
  video: { filename: string };
  targets: Array<{
    id: string;
    connectedAccount: { platform: string; username: string };
    viewCount: number | null;
  }>;
}

function makePost(
  n: number,
  opts: { platform?: string; daysFromNow?: number } = {},
): PostFixture {
  const platform = opts.platform ?? "instagram";
  const daysFromNow = opts.daysFromNow ?? n;
  const scheduledAt = new Date(
    Date.UTC(2026, 5, 1 + daysFromNow),
  ).toISOString();
  return {
    id: `post-${n}`,
    description: `Post number ${n}`,
    status: "SCHEDULED",
    scheduledAt,
    createdAt: scheduledAt,
    video: { filename: `video-${n}.mp4` },
    targets: [
      {
        id: `target-${n}`,
        connectedAccount: { platform, username: `creator_${platform}` },
        viewCount: null,
      },
    ],
  };
}

function campaignFixture(scheduledPosts: PostFixture[] = []) {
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
    scheduledPosts,
    _count: { scheduledPosts: scheduledPosts.length, connectedAccounts: 0 },
  };
}

function mockFetch(scheduledPosts: PostFixture[] = []) {
  const res = (ok: boolean, body: unknown, status = ok ? 200 : 404) =>
    Promise.resolve({
      ok,
      status,
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(""),
    } as Response);

  const f = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/campaigns/camp-1")
      return res(true, campaignFixture(scheduledPosts));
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

function paginationNav() {
  return screen.queryByRole("navigation", {
    name: /scheduled posts pagination/i,
  });
}

// The campaign detail page has a SECOND "Instagram"/"Tiktok"/"All Platforms"
// pill row for the analytics chart (chartPlatform) with identical labels —
// scope queries to the Scheduled Posts section's own container so the two
// don't collide.
function scheduledPostsSection() {
  return screen
    .getByText("Scheduled Posts")
    .closest('div[data-tutorial="campaign-posts"]') as HTMLElement;
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CampaignDetailPage — Posted Videos precedes Scheduled Posts", () => {
  it("renders 'Posted Videos' before 'Scheduled Posts' in DOM order", async () => {
    mockFetch([makePost(1)]);
    await renderPage();

    const postedVideosHeading = screen.getByText("Posted Videos");
    const scheduledPostsHeading = screen.getByText("Scheduled Posts");

    // DOCUMENT_POSITION_FOLLOWING on scheduledPostsHeading relative to
    // postedVideosHeading means postedVideosHeading comes first.
    const relation = postedVideosHeading.compareDocumentPosition(
      scheduledPostsHeading,
    );
    expect(relation & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("CampaignDetailPage — Scheduled Posts pagination", () => {
  it("renders exactly 5 of 7 items on page 1; page 2 shows the remaining 2", async () => {
    const posts = Array.from({ length: 7 }, (_, i) => makePost(i + 1));
    mockFetch(posts);
    await renderPage();

    let cards = screen.getAllByTestId("post-card");
    expect(cards).toHaveLength(5);

    const nav = paginationNav();
    expect(nav).toBeTruthy();
    const page2Button = within(nav!).getByRole("button", { name: "2" });
    fireEvent.click(page2Button);

    cards = screen.getAllByTestId("post-card");
    expect(cards).toHaveLength(2);
  });

  it("left arrow disabled on page 1, right arrow disabled on last page, arrows navigate", async () => {
    const posts = Array.from({ length: 7 }, (_, i) => makePost(i + 1));
    mockFetch(posts);
    await renderPage();

    const nav = paginationNav()!;
    const prevBtn = within(nav).getByRole("button", { name: /previous page/i });
    const nextBtn = within(nav).getByRole("button", { name: /next page/i });

    expect(prevBtn).toBeDisabled();
    expect(nextBtn).not.toBeDisabled();

    fireEvent.click(nextBtn);
    expect(screen.getAllByTestId("post-card")).toHaveLength(2);
    expect(nextBtn).toBeDisabled();
    expect(prevBtn).not.toBeDisabled();

    fireEvent.click(prevBtn);
    expect(screen.getAllByTestId("post-card")).toHaveLength(5);
    expect(prevBtn).toBeDisabled();
  });

  it("changing platform filter resets to page 1", async () => {
    // 4 instagram + 4 tiktok = 8 total under ALL; sort stays "recent" so
    // ordering (and thus which 5 land on page 1) is deterministic.
    const posts = [
      ...Array.from({ length: 4 }, (_, i) => makePost(i + 1, { platform: "instagram", daysFromNow: i + 1 })),
      ...Array.from({ length: 4 }, (_, i) => makePost(i + 5, { platform: "tiktok", daysFromNow: i + 5 })),
    ];
    mockFetch(posts);
    await renderPage();

    let nav = paginationNav()!;
    fireEvent.click(within(nav).getByRole("button", { name: "2" }));
    expect(screen.getAllByTestId("post-card")).toHaveLength(3);

    // Switch to Instagram-only (4 items) — must land back on page 1, not
    // stay pinned to a now out-of-range page 2.
    // The filter strip is ui/Tabs (segmented) since the V2.1 restyle, so the
    // control is a `role="tab"` inside a tablist rather than a bare button.
    fireEvent.click(
      within(scheduledPostsSection()).getByRole("tab", { name: "Instagram" }),
    );

    const cards = screen.getAllByTestId("post-card");
    expect(cards).toHaveLength(4);
    expect(cards.every((c) => c.getAttribute("data-post-id")?.match(/post-[1-4]$/))).toBe(true);
    // 4 <= 5 → pagination UI gone entirely.
    expect(paginationNav()).toBeNull();
  });

  it("changing sort resets to page 1", async () => {
    const posts = Array.from({ length: 8 }, (_, i) => makePost(i + 1));
    mockFetch(posts);
    await renderPage();

    let nav = paginationNav()!;
    fireEvent.click(within(nav).getByRole("button", { name: "2" }));
    expect(screen.getAllByTestId("post-card")).toHaveLength(3);

    // Default sort "recent" is descending scheduledAt → page 1 was
    // post-8..post-4; page 2 was post-3..post-1. Switching to "Oldest"
    // (ascending) must reset to page 1, not keep showing "page 2" of the
    // newly-ordered list.
    fireEvent.click(screen.getByRole("tab", { name: "Oldest" }));

    nav = paginationNav()!;
    const page1Button = within(nav).getByRole("button", { name: "1" });
    expect(page1Button.getAttribute("aria-current")).toBe("page");
    const cards = screen.getAllByTestId("post-card");
    expect(cards).toHaveLength(5);
    // Ascending order → page 1 is post-1..post-5.
    expect(cards.map((c) => c.getAttribute("data-post-id"))).toEqual([
      "post-1",
      "post-2",
      "post-3",
      "post-4",
      "post-5",
    ]);
  });

  it("count badge always shows the TOTAL, not the current page's count", async () => {
    const posts = Array.from({ length: 7 }, (_, i) => makePost(i + 1));
    mockFetch(posts);
    await renderPage();

    expect(screen.getByText("7 posts")).toBeInTheDocument();

    const nav = paginationNav()!;
    fireEvent.click(within(nav).getByRole("button", { name: "2" }));

    // Still 7 — never drops to "2 posts" for the page's row count.
    expect(screen.getByText("7 posts")).toBeInTheDocument();
  });

  it("renders no pagination controls when there are 5 or fewer items", async () => {
    const posts = Array.from({ length: 5 }, (_, i) => makePost(i + 1));
    mockFetch(posts);
    await renderPage();

    expect(screen.getAllByTestId("post-card")).toHaveLength(5);
    expect(paginationNav()).toBeNull();
  });
});
