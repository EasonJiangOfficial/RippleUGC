// @vitest-environment jsdom
/**
 * Regression coverage for the "Total Earnings" stat card header on the
 * CREATOR campaign detail page (`app/campaigns/[id]/page.tsx`).
 *
 * BUG (owner report, 2026-07-16): at narrow card widths the earnings-scope
 * segmented control ("Today" / "This month" / "All time") visually collided
 * with the card's own title, leaving only a clipped sliver of "Earnings"
 * peeking out from behind the pill.
 *
 * ROOT CAUSE: the title <p> and the scope toggle shared a single
 * `flex items-center justify-between` row with no wrap. The toggle is
 * `shrink-0` (fixed width — three buttons of text), so at narrow widths
 * flexbox's default auto-min-size algorithm squeezed the (already
 * `truncate`d) title down toward zero width to make room for the toggle,
 * rather than the toggle ever yielding space back to the title.
 *
 * FIX: the header row is `flex flex-wrap` and the toggle carries `ml-auto`,
 * so when both don't fit on one line the toggle drops to its own line
 * below the title (right-aligned) instead of crushing the title. The title
 * is therefore ALWAYS rendered, at full width whenever there's room.
 *
 * Same stubbing approach as posted-videos-gallery.test.tsx — the REAL page
 * component runs with heavy children stubbed and fetch routed per-URL.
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

// ── Heavy/irrelevant children → stubs (each has its own coverage). ──────────
vi.mock("@/components/posts/PostCard", () => ({ PostCard: () => null }));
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

function campaignFixture() {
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
  };
}

function mockFetch() {
  const res = (ok: boolean, body: unknown, status = ok ? 200 : 404) =>
    Promise.resolve({
      ok,
      status,
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(""),
    } as Response);

  const f = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/campaigns/camp-1") return res(true, campaignFixture());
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
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CampaignDetailPage — Total Earnings card header (title vs. scope toggle)", () => {
  it("renders BOTH the full card title and all three range options — title is not hidden by the toggle", async () => {
    mockFetch();
    await renderPage();

    // RIPPLE x LINEAR redesign (9ccb3543f): the label is just "Earnings"
    // now. The scope used to be spelled into the title AS WELL as shown on
    // the pressed toggle button right beside it, which said the same thing
    // twice and made this one tile's title twice as long as its three peers'.
    // The FULL title text must still be present and visible, not a clipped
    // fragment ("E") — that is the contract this file exists for.
    const title = screen.getByText("Earnings");
    expect(title).toBeVisible();
    expect(title.textContent).toBe("Earnings");

    // The three range options render with their full accessible names.
    const group = screen.getByRole("group", { name: "Earnings range" });
    expect(within(group).getByRole("button", { name: "Today" })).toBeVisible();
    expect(within(group).getByRole("button", { name: "This month" })).toBeVisible();
    expect(within(group).getByRole("button", { name: "All time" })).toBeVisible();
  });

  // Review UI-7 (2026-10-22): at 390 the two Post Activity pill groups sat
  // 2px past the card and scrolled the whole page sideways. They wrap now.
  it("lets the Post Activity controls wrap instead of overflowing a phone", async () => {
    mockFetch();
    await renderPage();
    expect(screen.getByTestId("post-activity-controls").className).toContain("flex-wrap");
  });

  it("keeps the toggle off the title's line entirely, so the title cannot be crushed by it", async () => {
    mockFetch();
    await renderPage();

    const title = screen.getByText("Earnings");
    const column = title.parentElement as HTMLElement;
    expect(column).not.toBeNull();

    // The ORIGINAL bug (#858) was the toggle sharing one non-wrapping row
    // with the title and squeezing it to a sliver. That was fixed with
    // `flex-wrap` + `ml-auto`; the redesign (9ccb3543f) went further and
    // took the toggle OFF the title's line altogether — it is now a
    // full-width row under the VALUE. So the assertion moved from "the row
    // wraps" to the stronger "nothing shares the title's line", which is
    // what actually makes the collision impossible.
    const group = screen.getByRole("group", { name: "Earnings range" });
    expect(title.nextElementSibling).not.toBe(group);
    expect(group.previousElementSibling?.textContent).toContain("$");
    expect(group.className).toContain("w-full");
    expect(group.className).not.toContain("-ml-");
    expect(group.className).not.toContain("absolute");
    expect(column.className).not.toContain("absolute");

    // Title keeps its shrink-to-truncate behaviour.
    expect(title.className).toContain("truncate");
  });

  it("clicking a range option switches scope: label + pressed state update (value region re-renders)", async () => {
    mockFetch();
    await renderPage();

    // Starts on "This month".
    expect(screen.getByText("Earnings")).toBeInTheDocument();
    const monthBtn = screen.getByRole("button", { name: "This month" });
    const allTimeBtn = screen.getByRole("button", { name: "All time" });
    expect(monthBtn).toHaveAttribute("aria-pressed", "true");
    expect(allTimeBtn).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(allTimeBtn);

    // The pressed state IS the observable signal now. The label used to
    // swap ("Earnings (This month)" -> "Total Earnings") and that swap was
    // what this assertion watched; the redesign removed it deliberately,
    // because the toggle beside the label already says the scope. The
    // label must therefore stay scope-FREE — asserted here so a future
    // change cannot quietly start saying it twice again.
    const totalEarningsLabel = screen.getByText("Earnings");
    expect(totalEarningsLabel).toBeInTheDocument();
    expect(screen.queryByText(/Earnings \(/)).not.toBeInTheDocument();
    expect(screen.queryByText("Total Earnings")).not.toBeInTheDocument();
    const earningsCard = totalEarningsLabel.closest(
      '[class*="min-w-0 flex-1"]',
    ) as HTMLElement;
    expect(within(earningsCard).getByText("$0.00")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "All time" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "This month" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    // And back to "Today".
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(screen.getByRole("button", { name: "Today" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByText("Earnings")).toBeInTheDocument();
  });
});
