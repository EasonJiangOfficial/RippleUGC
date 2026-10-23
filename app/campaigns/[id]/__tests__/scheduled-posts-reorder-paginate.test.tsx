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

/** A connected account on `platform` — only the fields the page reads. */
function account(platform: string) {
  return {
    id: `acct-${platform}`,
    platform,
    username: `creator_${platform.toLowerCase()}`,
    platformUserId: `pu-${platform}`,
    provider: "POST_FOR_ME",
    tokenExpiresAt: null,
    cookieLinked: false,
    cookieExpired: false,
    cookieExpiresInDays: null,
    autoWarmup: false,
    createdAt: "2026-05-01T00:00:00.000Z",
  };
}

// The platform strip lists only the deal's connected platforms, so every
// fixture that drives it connects Instagram + TikTok by default.
const IG_TT = ["INSTAGRAM", "TIKTOK"];

/** A platform name, or an account override (e.g. a partner row). */
type AccountSpec = string | { platform: string; provider?: string; partnerManaged?: boolean };

function campaignFixture(
  scheduledPosts: PostFixture[] = [],
  platforms: AccountSpec[] = IG_TT,
) {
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
    connectedAccounts: platforms.map((p) =>
      typeof p === "string" ? account(p) : { ...account(p.platform), ...p },
    ),
    scheduledPosts,
    _count: {
      scheduledPosts: scheduledPosts.length,
      connectedAccounts: platforms.length,
    },
  };
}

function mockFetch(
  scheduledPosts: PostFixture[] = [],
  platforms: AccountSpec[] = IG_TT,
) {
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
      return res(true, campaignFixture(scheduledPosts, platforms));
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

/**
 * Mirror of `SCHEDULED_POSTS_PAGE_SIZE` in app/campaigns/[id]/page.tsx.
 *
 * It went 5 -> 25 when the post list stopped being a stack of 154px cards
 * and became the planner's 45px rows (0e0a11dfa): at the old size a whole
 * 900px viewport showed five posts and thirteen paginated across three
 * pages, which is the reason the page size existed at all. Every fixture
 * size below is derived from this so the next tune is a one-line change,
 * not eight rewrites.
 */
const PAGE_SIZE = 25;

function paginationNav() {
  return screen.queryByRole("navigation", {
    name: /scheduled posts pagination/i,
  });
}

// The campaign detail page has a SECOND "Instagram"/"TikTok"/"All Platforms"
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
  it.each([0, 1])("keeps one campaign-scoped create action beside filters with %s posts", async (count) => {
    mockFetch(count ? [makePost(1)] : []);
    await renderPage();
    const action = screen.getByRole("link", { name: "Schedule a post →" });
    expect(action).toHaveAttribute("href", "/posts/create?campaignId=camp-1");
    expect(action.parentElement).toContainElement(screen.getByRole("tablist", { name: "Post platform" }));
  });
  it("renders exactly one page of items on page 1; page 2 shows the remainder", async () => {
    const posts = Array.from({ length: PAGE_SIZE + 2 }, (_, i) => makePost(i + 1));
    mockFetch(posts);
    await renderPage();

    let cards = screen.getAllByTestId("post-card");
    expect(cards).toHaveLength(PAGE_SIZE);

    const nav = paginationNav();
    expect(nav).toBeTruthy();
    const page2Button = within(nav!).getByRole("button", { name: "2" });
    fireEvent.click(page2Button);

    cards = screen.getAllByTestId("post-card");
    expect(cards).toHaveLength(2);
  });

  it("left arrow disabled on page 1, right arrow disabled on last page, arrows navigate", async () => {
    const posts = Array.from({ length: PAGE_SIZE + 2 }, (_, i) => makePost(i + 1));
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
    expect(screen.getAllByTestId("post-card")).toHaveLength(PAGE_SIZE);
    expect(prevBtn).toBeDisabled();
  });

  it("changing platform filter resets to page 1", async () => {
    // 4 instagram + one full page of tiktok, so ALL spills onto page 2 while
    // the Instagram-only filter fits on one page. Sort stays "recent" so the
    // ordering (and thus which rows land on page 1) is deterministic.
    const posts = [
      ...Array.from({ length: 4 }, (_, i) => makePost(i + 1, { platform: "instagram", daysFromNow: i + 1 })),
      ...Array.from({ length: PAGE_SIZE }, (_, i) => makePost(i + 5, { platform: "tiktok", daysFromNow: i + 5 })),
    ];
    mockFetch(posts);
    await renderPage();

    let nav = paginationNav()!;
    fireEvent.click(within(nav).getByRole("button", { name: "2" }));
    expect(screen.getAllByTestId("post-card")).toHaveLength(4);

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
    // 4 <= PAGE_SIZE → pagination UI gone entirely.
    expect(paginationNav()).toBeNull();
  });

  it("changing sort resets to page 1", async () => {
    const posts = Array.from({ length: PAGE_SIZE + 3 }, (_, i) => makePost(i + 1));
    mockFetch(posts);
    await renderPage();

    let nav = paginationNav()!;
    fireEvent.click(within(nav).getByRole("button", { name: "2" }));
    expect(screen.getAllByTestId("post-card")).toHaveLength(3);

    // Default sort "recent" is descending scheduledAt → page 1 was the
    // newest full page and page 2 the remaining 3. Switching to "Oldest"
    // (ascending) must reset to page 1, not keep showing "page 2" of the
    // newly-ordered list.
    fireEvent.click(screen.getByRole("tab", { name: "Oldest" }));

    nav = paginationNav()!;
    const page1Button = within(nav).getByRole("button", { name: "1" });
    expect(page1Button.getAttribute("aria-current")).toBe("page");
    const cards = screen.getAllByTestId("post-card");
    expect(cards).toHaveLength(PAGE_SIZE);
    // Ascending order → page 1 is post-1..post-PAGE_SIZE, in order.
    expect(cards.map((c) => c.getAttribute("data-post-id"))).toEqual(
      Array.from({ length: PAGE_SIZE }, (_, i) => `post-${i + 1}`),
    );
  });

  it("count badge always shows the TOTAL, not the current page's count", async () => {
    const total = PAGE_SIZE + 2;
    const posts = Array.from({ length: total }, (_, i) => makePost(i + 1));
    mockFetch(posts);
    await renderPage();

    expect(screen.getByText(`${total} posts`)).toBeInTheDocument();

    const nav = paginationNav()!;
    fireEvent.click(within(nav).getByRole("button", { name: "2" }));

    // Still the total — never drops to "2 posts" for the page's row count.
    expect(screen.getByText(`${total} posts`)).toBeInTheDocument();
  });

  it("renders no pagination controls when there are one page's items or fewer", async () => {
    const posts = Array.from({ length: PAGE_SIZE }, (_, i) => makePost(i + 1));
    mockFetch(posts);
    await renderPage();

    expect(screen.getAllByTestId("post-card")).toHaveLength(PAGE_SIZE);
    expect(paginationNav()).toBeNull();
  });
});

/**
 * The platform strip follows the deal's connected platforms (owner report
 * 2026-10-22: a YouTube-only deal showed "All Platforms | Instagram | Tiktok"
 * — two filters for platforms it has no account on, and none for the one it
 * has). Options: All + one per connected platform, in the order Instagram,
 * TikTok, YouTube, Facebook; hidden below two platforms; a vanished selection
 * falls back to All.
 */
describe("CampaignDetailPage — Scheduled Posts platform strip", () => {
  function platformTabs() {
    return within(
      within(scheduledPostsSection()).getByRole("tablist", { name: "Post platform" }),
    )
      .getAllByRole("tab")
      .map((t) => t.textContent);
  }

  it("lists All plus each connected platform, in the fixed order", async () => {
    mockFetch([makePost(1)], ["YOUTUBE", "TIKTOK", "INSTAGRAM"]);
    await renderPage();
    expect(platformTabs()).toEqual(["All Platforms", "Instagram", "TikTok", "YouTube"]);
  });

  it("offers Facebook when a Facebook account is connected", async () => {
    mockFetch([makePost(1)], ["FACEBOOK", "INSTAGRAM"]);
    await renderPage();
    expect(platformTabs()).toEqual(["All Platforms", "Instagram", "Facebook"]);
  });

  it("YouTube actually filters the list", async () => {
    mockFetch(
      [
        makePost(1, { platform: "instagram" }),
        makePost(2, { platform: "youtube" }),
        makePost(3, { platform: "tiktok" }),
      ],
      ["INSTAGRAM", "TIKTOK", "YOUTUBE"],
    );
    await renderPage();
    expect(screen.getAllByTestId("post-card")).toHaveLength(3);
    fireEvent.click(
      within(scheduledPostsSection()).getByRole("tab", { name: "YouTube" }),
    );
    const cards = screen.getAllByTestId("post-card");
    expect(cards.map((c) => c.getAttribute("data-post-id"))).toEqual(["post-2"]);
  });

  it("hides the platform strip with one platform; the sort strip stays", async () => {
    mockFetch([makePost(1, { platform: "youtube" })], ["YOUTUBE"]);
    await renderPage();
    const section = scheduledPostsSection();
    expect(within(section).queryByRole("tablist", { name: "Post platform" })).toBeNull();
    expect(within(section).getByRole("tablist", { name: "Post order" })).toBeTruthy();
    expect(screen.getAllByTestId("post-card")).toHaveLength(1);
  });

  it("ignores a partner-managed account the page never shows", async () => {
    // A creator YouTube account plus a leftover partner Instagram row: the
    // page hides the partner card, so the strip must not offer Instagram.
    mockFetch(
      [makePost(1, { platform: "youtube" })],
      ["YOUTUBE", { platform: "INSTAGRAM", provider: "PARTNER", partnerManaged: true }],
    );
    await renderPage();
    const section = scheduledPostsSection();
    expect(within(section).queryByRole("tablist", { name: "Post platform" })).toBeNull();
    expect(within(section).getByRole("tablist", { name: "Post order" })).toBeTruthy();
  });

  it("ignores a partner row told apart only by its provider", async () => {
    // A stale payload without the server marker falls back to the provider.
    mockFetch(
      [makePost(1, { platform: "youtube" })],
      ["YOUTUBE", "TIKTOK", { platform: "INSTAGRAM", provider: "PARTNER" }],
    );
    await renderPage();
    expect(platformTabs()).toEqual(["All Platforms", "TikTok", "YouTube"]);
  });

  it("falls back to All when the selected platform's account is removed", async () => {
    const posts = [
      makePost(1, { platform: "instagram" }),
      makePost(2, { platform: "youtube" }),
      makePost(3, { platform: "tiktok" }),
    ];
    const base = mockFetch(posts, ["INSTAGRAM", "TIKTOK", "YOUTUBE"]);
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
        init?.method === "DELETE"
          ? Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) } as Response)
          : base(input),
      ),
    );
    vi.stubGlobal("confirm", () => true);
    await renderPage();

    fireEvent.click(
      within(scheduledPostsSection()).getByRole("tab", { name: "YouTube" }),
    );
    expect(screen.getAllByTestId("post-card")).toHaveLength(1);

    // Unlink the YouTube account (the Disconnect control in its row).
    const ytRow = screen
      .getAllByRole("button", { name: "Disconnect account" })
      .find((b) => b.closest("div")?.parentElement?.textContent?.includes("creator_youtube"));
    expect(ytRow).toBeTruthy();
    fireEvent.click(ytRow!);

    await waitFor(() =>
      expect(platformTabs()).toEqual(["All Platforms", "Instagram", "TikTok"]),
    );
    const all = within(scheduledPostsSection()).getByRole("tab", { name: "All Platforms" });
    expect(all.getAttribute("aria-selected")).toBe("true");
    expect(screen.getAllByTestId("post-card")).toHaveLength(3);
  });
});
