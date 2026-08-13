// @vitest-environment jsdom
/**
 * The campaign detail page must SAY when the Scheduled Posts window truncated.
 *
 * THE DEFECT (production, 2026-08-02): the server returned a 20-row
 * `scheduledAt DESC` slice and this page dropped the finished statuses from it,
 * then printed `sortedPosts.length` as if it were the campaign's actionable
 * total. A display limit read as a count — the same mistake the planner's
 * "N older hidden" note was added to close in 94870ef5. The server now fills
 * the window ACTIONABLE-first and reports `scheduledPostsHidden`; this pins
 * that the page renders it.
 *
 * Harness mirrors scheduled-stat-tile-count.test.tsx — the REAL page component
 * with heavy children stubbed and fetch routed per-URL.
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

/** A full 20-row window of ACTIONABLE rows — the cap has bitten. */
function actionableWindow(n = 20) {
  return Array.from({ length: n }, (_, i) => ({
    id: `post-${i}`,
    description: `caption ${i}`,
    scheduledAt: `2026-06-${String((i % 28) + 1).padStart(2, "0")}T12:00:00.000Z`,
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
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
    name: "Higgsfield",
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
    scheduledPosts: actionableWindow(),
    scheduledPostCount: 31,
    scheduledPostsHidden: 11,
    _count: { scheduledPosts: 57, connectedAccounts: 0 },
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
  await waitFor(() => expect(screen.getByText("Higgsfield")).toBeTruthy());
  return view;
}

/** Text of the Scheduled Posts section's count badge. */
function postsBadgeText(): string {
  const section = document.querySelector('[data-tutorial="campaign-posts"]');
  expect(section).toBeTruthy();
  const heading = Array.from(
    (section as HTMLElement).querySelectorAll("h2"),
  ).find((h) => h.textContent === "Scheduled Posts");
  expect(heading).toBeTruthy();
  return heading!.nextElementSibling?.textContent ?? "";
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CampaignDetailPage — Scheduled Posts truncation notice", () => {
  it("[happy] says how many actionable rows the window could not return", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    const badge = postsBadgeText();
    // THE PIN: pre-fix this read "20 posts" full stop — a display limit
    // printed as if it were the total.
    expect(badge).toContain("20 posts");
    expect(badge).toContain("11 hidden");
  });

  it("[negative] says nothing when the window fit the whole campaign", async () => {
    mockFetchWithCampaign(
      campaignFixture({
        scheduledPosts: actionableWindow(3),
        scheduledPostsHidden: 0,
      }),
    );
    await renderPage();

    const badge = postsBadgeText();
    expect(badge).toContain("3 posts");
    expect(badge).not.toContain("hidden");
  });

  it("[negative] a cached payload without the field renders no notice and no NaN", async () => {
    const legacy = campaignFixture();
    delete (legacy as Record<string, unknown>).scheduledPostsHidden;
    mockFetchWithCampaign(legacy);
    await renderPage();

    const badge = postsBadgeText();
    expect(badge).not.toContain("hidden");
    expect(badge).not.toContain("NaN");
  });
});
