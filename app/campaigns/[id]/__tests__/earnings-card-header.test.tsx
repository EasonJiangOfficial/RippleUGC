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

    // Default scope is "month" — see the component's own comment ("Defaults
    // to 'month'"). The FULL title text must be present and visible, not
    // just a clipped fragment ("E").
    const title = screen.getByText("Earnings (This month)");
    expect(title).toBeVisible();
    expect(title.textContent).toBe("Earnings (This month)");

    // The three range options render with their full accessible names.
    const group = screen.getByRole("group", { name: "Earnings range" });
    expect(within(group).getByRole("button", { name: "Today" })).toBeVisible();
    expect(within(group).getByRole("button", { name: "This month" })).toBeVisible();
    expect(within(group).getByRole("button", { name: "All time" })).toBeVisible();
  });

  it("uses the non-overlapping flex-wrap header layout (title truncates, toggle wraps below via ml-auto, never absolutely positioned)", async () => {
    mockFetch();
    await renderPage();

    const title = screen.getByText("Earnings (This month)");
    const headerRow = title.parentElement as HTMLElement;
    expect(headerRow).not.toBeNull();

    // The row must wrap (so the toggle can drop to its own line instead of
    // crushing the title) and must NOT rely on `justify-between` on a
    // non-wrapping row (which is what caused the collision) or on absolute
    // positioning (which was ruled out as a possible root cause too).
    expect(headerRow.className).toContain("flex-wrap");
    expect(headerRow.className).not.toContain("absolute");
    expect(headerRow.className).not.toMatch(/(?:^|\s)justify-between(?:\s|$)/);

    // Title keeps its shrink-to-truncate behavior (min width handled via
    // `overflow:hidden` from `truncate`, not an explicit min-w-0 on the
    // <p>, but truncate alone is enough per the CSS flexbox auto-min-size
    // rule — the important, testable contract is that it's still present).
    expect(title.className).toContain("truncate");

    // The toggle is pushed to the right on whichever line it lands on, via
    // ml-auto — never negatively margined or overlaid.
    const group = screen.getByRole("group", { name: "Earnings range" });
    expect(group.className).toContain("ml-auto");
    expect(group.className).not.toContain("-ml-");
    expect(group.className).not.toContain("absolute");
  });

  it("clicking a range option switches scope: label + pressed state update (value region re-renders)", async () => {
    mockFetch();
    await renderPage();

    // Starts on "This month".
    expect(screen.getByText("Earnings (This month)")).toBeInTheDocument();
    const monthBtn = screen.getByRole("button", { name: "This month" });
    const allTimeBtn = screen.getByRole("button", { name: "All time" });
    expect(monthBtn).toHaveAttribute("aria-pressed", "true");
    expect(allTimeBtn).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(allTimeBtn);

    // Label swaps from the scoped "Earnings (This month)" to "Total
    // Earnings" — this IS the value region reacting to the state change
    // (with zero campaign videos in the fixture, the dollar amount itself
    // stays $0.00 in both scopes, so the label swap is the observable,
    // deterministic signal that setEarningsScope actually fired).
    expect(screen.queryByText("Earnings (This month)")).not.toBeInTheDocument();
    const totalEarningsLabel = screen.getByText("Total Earnings");
    expect(totalEarningsLabel).toBeInTheDocument();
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
    expect(screen.getByText("Earnings (Today)")).toBeInTheDocument();
  });
});
