// @vitest-environment jsdom
/**
 * Regression tests for the creator dashboard after the R3-W1 redesign pass
 * (redesign plan §5.1/§5.2 — component swap + kill list):
 *
 *  - The old vertical "Recent Activity" PostCard list ("owner HATES it") is
 *    GONE, replaced by the compact `RecentPostsCompact` module fed from the
 *    SAME `recentPosts` payload (no new fetch).
 *  - The stat strip's Earnings tile no longer carries the amber/yellow
 *    highlight the owner named as a redesign kill (§5.2) — every rendered
 *    element is free of `amber`/`yellow` classes.
 *
 * Every heavy/self-fetching child (CreatorWorkspaceHub, ConsistencyHeatmap,
 * ExpiredTokenBanner, the lazy CampaignViewsChart) is stubbed — this suite
 * covers the PAGE's own composition, not those components' own logic.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";

// ── framer-motion: deterministic passthrough (no rAF-driven springs) ───────
vi.mock("framer-motion", () => {
  const ReactLib = require("react");
  const passthrough = (tag: string) =>
    ReactLib.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const {
        initial,
        animate,
        exit,
        transition,
        whileTap,
        whileHover,
        ...rest
      } = props;
      return ReactLib.createElement(tag, { ...rest, ref });
    });
  const cache = new Map<string, unknown>();
  const motionProxy = new Proxy(
    {},
    {
      get: (_t, tag: string) => {
        if (!cache.has(tag)) cache.set(tag, passthrough(tag));
        return cache.get(tag);
      },
    },
  );
  // Deterministic useMotionValue/useSpring: `.set()` fires "change"
  // listeners synchronously with the exact value (no animation frames),
  // so AnimatedNumber renders the real number immediately in jsdom.
  function useMotionValue(initialValue: number) {
    let current = initialValue;
    let listeners: Array<(v: number) => void> = [];
    return {
      set: (v: number) => {
        current = v;
        listeners.forEach((l) => l(v));
      },
      get: () => current,
      on: (_event: string, cb: (v: number) => void) => {
        listeners.push(cb);
        return () => {
          listeners = listeners.filter((l) => l !== cb);
        };
      },
    };
  }
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: motionProxy,
    useMotionValue,
    useSpring: (v: unknown) => v,
  };
});

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { name: "Jess" } } }),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => ({
    impersonating: false,
    name: null,
    creatorId: null,
    image: null,
    loading: false,
  }),
}));

vi.mock("@/components/creator/useCreatorOnboardingRoadmap", () => ({
  useCreatorOnboardingRoadmap: () => ({
    roadmap: { focusMode: false, done: 5, total: 5 },
    loading: false,
    reload: vi.fn(),
  }),
}));

vi.mock("@/components/creator/CreatorWorkspaceHub", () => ({
  CreatorWorkspaceHub: () =>
    React.createElement("div", { "data-testid": "workspace-hub" }),
}));

vi.mock("@/components/dashboard/ConsistencyHeatmap", () => ({
  ConsistencyHeatmap: () =>
    React.createElement("div", { "data-testid": "heatmap" }),
}));

vi.mock("@/components/dashboard/ExpiredTokenBanner", () => ({
  ExpiredTokenBanner: () => null,
}));

vi.mock("next/dynamic", () => ({
  default: () => () =>
    React.createElement("div", { "data-testid": "campaign-views-chart" }),
}));

import DashboardPage from "@/app/dashboard/page";

function payload(overrides: Record<string, unknown> = {}) {
  return {
    scheduledCount: 1,
    publishedToday: 0,
    publishedThisWeek: 2,
    failedTotal: 0,
    totalPosted: 12,
    totalViews: 45230,
    totalLikes: 900,
    totalComments: 40,
    platformPostCount: 12,
    totalEarnings: 250,
    instagramViews: 30000,
    tiktokViews: 15230,
    youtubeViews: 0,
    refreshCount: 0,
    maxRefreshes: 3,
    canRefresh: true,
    recentPosts: [
      {
        id: "post-1",
        description: "Morning routine for finals week",
        status: "PUBLISHED",
        scheduledAt: "2026-07-10T12:00:00.000Z",
        campaign: { id: "c1", name: "Study Content", color: "#6366f1" },
        targets: [
          {
            connectedAccount: { platform: "INSTAGRAM", username: "jess" },
            viewCount: 4500,
          },
        ],
        video: { id: "v1", filename: "morning.mp4" },
      },
      {
        id: "post-2",
        description: null,
        status: "SCHEDULED",
        scheduledAt: "2026-08-01T12:00:00.000Z",
        campaign: { id: "c2", name: "Productivity", color: "#10b981" },
        targets: [],
        video: null,
      },
    ],
    campaigns: [],
    ...overrides,
  };
}

function stubFetch(recentPosts?: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/api/dashboard/instagram-insights")) {
        return {
          ok: true,
          json: async () => ({ accountInsights: null, account: null }),
        };
      }
      if (u.includes("/api/dashboard/views-by-campaign")) {
        return { ok: true, json: async () => ({ campaigns: [], data: [] }) };
      }
      if (u.includes("/api/dashboard")) {
        return {
          ok: true,
          json: async () =>
            payload(recentPosts ? { recentPosts } : undefined),
        };
      }
      return { ok: true, json: async () => ({}) };
    }),
  );
}

beforeEach(() => {
  stubFetch();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("DashboardPage — Recent Activity → compact Recent posts (redesign §5.1)", () => {
  it("does NOT render the old 'Recent Activity' heading", async () => {
    render(<DashboardPage />);
    await waitFor(() =>
      expect(screen.getByText("Recent posts")).toBeTruthy(),
    );
    expect(screen.queryByText("Recent Activity")).toBeNull();
  });

  it("renders the fed recentPosts compactly, from the SAME /api/dashboard payload (no extra fetch)", async () => {
    render(<DashboardPage />);
    await waitFor(() =>
      expect(
        screen.getByText("Morning routine for finals week"),
      ).toBeTruthy(),
    );
    // Scheduled post renders its "Scheduled" marker, not a fake view count.
    expect(screen.getAllByText("Scheduled").length).toBeGreaterThan(0);

    const fetchMock = vi.mocked(fetch);
    const dashboardCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).startsWith("/api/dashboard") &&
      !String(url).includes("instagram-insights") &&
      !String(url).includes("views-by-campaign"),
    );
    // Exactly the page's own GET — RecentPostsCompact must not add a fetch.
    expect(dashboardCalls.length).toBe(1);
  });

  it("renders the empty-state CTA when recentPosts is empty (kill preserved the empty-state behavior)", async () => {
    stubFetch([]);
    render(<DashboardPage />);
    await waitFor(() => expect(screen.getByText("No posts yet")).toBeTruthy());
    expect(
      screen.getByText("Create your first post"),
    ).toBeTruthy();
  });
});

describe("DashboardPage — yellow/amber Earnings kill (redesign §5.2)", () => {
  it("renders the Earnings stat with NO amber/yellow classes anywhere on the page", async () => {
    const { container } = render(<DashboardPage />);
    await waitFor(() =>
      expect(screen.getAllByText("Earnings").length).toBeGreaterThan(0),
    );
    // Sanity: the earnings figure itself still renders.
    expect(container.textContent).toContain("$250");

    // NOTE: `el.className` on an SVG element (lucide icons) returns an
    // SVGAnimatedString, not a plain string — its default toString() does
    // NOT expose the class list, which would silently no-op this check for
    // the very icons the amber/yellow kill targets. `getAttribute("class")`
    // works uniformly for HTML and SVG elements.
    const offenders = Array.from(container.querySelectorAll("*")).filter((el) =>
      /\b(amber|yellow)-/.test(el.getAttribute("class") ?? ""),
    );
    expect(offenders).toHaveLength(0);
  });
});
