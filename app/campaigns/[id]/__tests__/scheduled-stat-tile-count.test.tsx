// @vitest-environment jsdom
/**
 * The campaign detail page's "Scheduled" stat tile must count the WHOLE
 * campaign, not the paginated slice it happens to have rendered.
 *
 * THE DEFECT (production, 2026-08-02): `app/api/campaigns/[id]` returns
 * `scheduledPosts` with `take: 20`, and the page derived the tile from that
 * slice — `posts.filter(p => p.status === "SCHEDULED").length`. So the tile
 * could never exceed 20, and it read exactly 20 on two campaigns whose real
 * scheduled counts were 67 and 70 (and 5 vs 7, 6 vs 9, 8 vs 9, 1 vs 2 on the
 * smaller ones). Meanwhile the campaigns-list card counted server-side and
 * said 67 — the same number the planner shows. Two screens, two answers, one
 * campaign.
 *
 * The list pagination is deliberate and stays (see
 * scheduled-posts-reorder-paginate.test.tsx); only the STAT changes source.
 *
 * Same stubbing approach as campaign-stats-equal-height.test.tsx — the REAL
 * page component runs with heavy children stubbed and fetch routed per-URL.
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
vi.mock("@/components/brand/DocumentList", () => ({ DocumentList: () => null }));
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
vi.mock("@/components/ui/DateTimePicker", () => ({ DateTimePicker: () => null }));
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

/** The server's `take: 20` slice: 5 SCHEDULED rows in it, 15 already done. */
function slice20() {
  return Array.from({ length: 20 }, (_, i) => ({
    id: `post-${i}`,
    description: `caption ${i}`,
    scheduledAt: `2026-07-${String((i % 28) + 1).padStart(2, "0")}T12:00:00.000Z`,
    status: i < 5 ? "SCHEDULED" : "PUBLISHED",
    creativePhase: i < 5 ? "NOT_STARTED" : "POSTED",
    video: null,
    videoId: null,
    targets: [],
    hashtags: null,
    reviewLink: null,
  }));
}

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
    scheduledPosts: slice20(),
    scheduledPostCount: 67,
    _count: { scheduledPosts: 175, connectedAccounts: 0 },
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

function scheduledTileValue(): string {
  const wrapper = document.querySelector('[data-tutorial="campaign-stats"]');
  expect(wrapper).toBeTruthy();
  const label = within(wrapper as HTMLElement).getByText("Scheduled");
  // ui/StatCard (layout="row") markup, adopted by the V2.1 restyle:
  //   <div.min-w-0><p>{label}</p><p.font-mono>{value}</p></div>
  // The figure is the label's next sibling (it used to be the sibling of the
  // label's wrapper, back when every tile hand-rolled a header row).
  const value = label.nextElementSibling as HTMLElement | null;
  expect(value).toBeTruthy();
  return value!.textContent ?? "";
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CampaignDetailPage — Scheduled stat tile", () => {
  it("[happy] shows the server's whole-campaign count, not the 20-row slice's 5", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    // THE PIN: pre-fix this rendered "5" (and, with a full slice, was hard-
    // capped at the page size of 20) no matter how many posts the campaign
    // really has scheduled.
    expect(scheduledTileValue()).toBe("67");
  });

  it("[negative] a full slice of SCHEDULED rows still reports the true count, not the page size", async () => {
    const allScheduled = slice20().map((p) => ({
      ...p,
      status: "SCHEDULED",
      creativePhase: "NOT_STARTED",
    }));
    mockFetchWithCampaign(
      campaignFixture({ scheduledPosts: allScheduled, scheduledPostCount: 70 }),
    );
    await renderPage();

    expect(scheduledTileValue()).toBe("70");
  });

  it("[negative] a cached payload with no scheduledPostCount falls back to the slice instead of rendering 0", async () => {
    const legacy = campaignFixture();
    delete (legacy as Record<string, unknown>).scheduledPostCount;
    mockFetchWithCampaign(legacy);
    await renderPage();

    expect(scheduledTileValue()).toBe("5");
  });

  it("[negative] an empty campaign renders 0, not a blank tile", async () => {
    mockFetchWithCampaign(
      campaignFixture({ scheduledPosts: [], scheduledPostCount: 0 }),
    );
    await renderPage();

    expect(scheduledTileValue()).toBe("0");
  });
});
