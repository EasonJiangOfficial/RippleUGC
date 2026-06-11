// @vitest-environment jsdom
/**
 * "Posted Videos" section tests for the CREATOR campaign detail page
 * (`app/campaigns/[id]/page.tsx`).
 *
 * The section IS the inline video gallery + matching library now: the shared
 * ManualMatchPanel mounted in variant="inline" against the creator endpoint
 * family, with the creator irrelevant route wired in. The old card list, its
 * own sort/pagination, and the "Match Videos" button + slideout are GONE.
 *
 * Pins:
 *  - the section header (+ collapse chevron) and the Sync & Refresh control
 *    stay,
 *  - the panel mounts inline (variant="inline", open, creator irrelevant
 *    URL builder) INSIDE the collapsible section,
 *  - NO "Match Videos" button renders anywhere,
 *  - exactly ONE panel mount (the old standalone slideout mount is gone),
 *  - collapsing the section unmounts the panel; expanding restores it.
 *
 * Same stubbing approach as brand-theme-mount.test.tsx — the REAL page
 * component runs with heavy children stubbed and fetch routed per-URL; the
 * panel stub records its props.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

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

// The panel stub records every mount's props so the test can assert the
// inline wiring (variant, open, endpoints family, irrelevant URL builder).
const panelMounts = vi.hoisted(
  () => [] as Array<Record<string, unknown>>,
);
vi.mock("@/components/campaigns/ManualMatchPanel", () => ({
  ManualMatchPanel: (props: Record<string, unknown>) => {
    panelMounts.push(props);
    const React = require("react");
    return React.createElement("div", {
      "data-testid": "manual-match-panel",
      "data-variant": String(props.variant),
    });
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
  panelMounts.length = 0;
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CampaignDetailPage — Posted Videos IS the inline gallery", () => {
  it("mounts ONE inline ManualMatchPanel with the creator family + irrelevant route", async () => {
    mockFetch();
    await renderPage();

    expect(screen.getByText("Posted Videos")).toBeInTheDocument();
    const panels = screen.getAllByTestId("manual-match-panel");
    expect(panels).toHaveLength(1);
    expect(panels[0].getAttribute("data-variant")).toBe("inline");

    const props = panelMounts.at(-1)!;
    expect(props.open).toBe(true);
    expect(props.endpoints).toEqual({ family: "creator", campaignId: "camp-1" });
    // The creator irrelevant family is wired to the owner-authorized route.
    const buildUrl = props.creatorIrrelevantUrl as (id: string) => string;
    expect(buildUrl("pp-9")).toBe("/api/posts/pp-9/irrelevant");
    // The brand family is NOT set on the creator page.
    expect(props.irrelevantUrl).toBeUndefined();
  });

  it("renders NO 'Match Videos' button (the slideout entry point is gone)", async () => {
    mockFetch();
    await renderPage();

    expect(screen.queryByText("Match Videos")).not.toBeInTheDocument();
    // The Sync & Refresh control survives the section rework.
    expect(screen.getByText(/sync & refresh/i)).toBeInTheDocument();
  });

  it("collapsing the section unmounts the panel; expanding restores it", async () => {
    mockFetch();
    await renderPage();

    const header = screen.getByText("Posted Videos").closest("button")!;
    fireEvent.click(header);
    expect(screen.queryByTestId("manual-match-panel")).not.toBeInTheDocument();

    fireEvent.click(header);
    expect(screen.getByTestId("manual-match-panel")).toBeInTheDocument();
  });
});
