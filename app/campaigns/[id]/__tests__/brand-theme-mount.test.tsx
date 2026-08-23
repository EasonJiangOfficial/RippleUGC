// @vitest-environment jsdom
/**
 * Brand-theme mount tests for the CREATOR campaign detail page
 * (`app/campaigns/[id]/page.tsx`).
 *
 * When a creator opens a BRAND-SPONSORED campaign, the sponsoring brand's
 * theme (colors/background from `brand.brandColors` on the campaign GET) is
 * applied for the duration of the page — but the RIPPLE logo is NOT swapped
 * (unlike the brand's own login experience, whose logo swap lives in
 * Sidebar.tsx and is brand-session-gated).
 *
 * Pins:
 *  - brand-sponsored campaign + theme → <style data-brand-theme> with the
 *    brand's CSS vars, and NO logo element anywhere in the page tree,
 *  - creator-own campaign (brandId null) → NO injected style (default look),
 *  - brand campaign with NO/invalid theme → NO injected style (regression),
 *  - unmount → style removed (navigating away restores the Ripple default).
 *
 * Heavy children (charts, leaderboards, analytics, panels) are stubbed — the
 * REAL page component runs, with `fetch` routed per-URL.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

// ── next/navigation: the page reads the campaign id from the route. ─────────
vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "camp-1" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));

// ── framer-motion → plain elements. Cache per tag so re-renders don't remount
//    subtrees (an uncached Proxy returns a NEW component per access). ────────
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

// ── recharts (jsdom-unfriendly) → null stubs. ────────────────────────────────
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

// ── Heavy/irrelevant children → stubs (each has its own coverage). ──────────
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

// ── Toasts + OAuth popup: side-effect-free stubs. ───────────────────────────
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

// ─────────────────────────────── fixtures ───────────────────────────────────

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

/** A brand-sponsored campaign whose brand carries the given brandColors JSON. */
function brandCampaign(brandColors: unknown) {
  return campaignFixture({
    brandId: "brand-1",
    brand: { id: "brand-1", brandName: "Acme", name: null, brandColors },
  });
}

/** Route `fetch` per URL — the page fires several requests on mount. */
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
    if (url.includes("/api/accounts/sync-from-pfm"))
      return res(false, {}, 503); // quiet no-key path
    return res(false, {});
  });
  vi.stubGlobal("fetch", f);
  return f;
}

const styleEl = () => document.querySelector("style[data-brand-theme]");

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

describe("CampaignDetailPage — brand theme on creator surface", () => {
  it("mounts the sponsoring brand's theme WITHOUT swapping the Ripple logo", async () => {
    mockFetchWithCampaign(
      brandCampaign({ primary: "#ff0066", background: "#101820" }),
    );
    await renderPage();

    const style = styleEl();
    expect(style).toBeTruthy();
    expect(style!.textContent).toContain("--color-primary: #ff0066");
    expect(style!.textContent).toContain("--background: #101820");
    // Light and dark get SEPARATE blocks. A single block serving both (the
    // old `:root, .light, .dark`) is what made the theme toggle inert on
    // every branded surface — see __tests__/design/brand-ladder-monotonic.
    expect(style!.textContent).not.toContain(":root, .light, .dark");
    expect(style!.textContent).toContain(":root.dark");

    // NO logo swap: the page injects THEME CSS ONLY. No logo element renders
    // in the page tree and the CSS never references the brand's own logo
    // asset/endpoint — the sidebar's (separate, session-gated) logo swap is
    // untouched. The CSS MAY pick which Ripple wordmark variant is visible
    // (data-logo-variant, PR #307) — that is theme work, same narrowed pin
    // as lib/__tests__/brand-theme.test.ts.
    expect(screen.queryByAltText(/logo/i)).toBeNull();
    expect(style!.textContent).not.toContain("/api/brand/logo");
    expect(style!.textContent).not.toMatch(/brandLogo/i);
  });

  it("renders a creator-own campaign (brandId null) with NO injected theme", async () => {
    mockFetchWithCampaign(campaignFixture());
    await renderPage();

    expect(styleEl()).toBeNull();
  });

  it("renders a brand campaign with NO stored theme exactly as default (regression pin)", async () => {
    mockFetchWithCampaign(brandCampaign(null));
    await renderPage();

    expect(styleEl()).toBeNull();
  });

  it("ignores malformed brandColors JSON — no crash, no half-applied vars", async () => {
    mockFetchWithCampaign(
      brandCampaign({ primary: "not-a-color", background: ["#x"] }),
    );
    await renderPage();

    expect(styleEl()).toBeNull();
  });

  it("removes the theme on unmount — navigating away restores the Ripple default", async () => {
    mockFetchWithCampaign(brandCampaign({ primary: "#ff0066" }));
    const { unmount } = await renderPage();
    expect(styleEl()).toBeTruthy();

    unmount();
    expect(styleEl()).toBeNull();
  });
});
