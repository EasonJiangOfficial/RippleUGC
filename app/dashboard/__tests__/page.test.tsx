// @vitest-environment jsdom
/**
 * Regression tests for the creator dashboard (Analytics) page composition.
 *
 * Pinned (owner correction 2026-07-20 — "use the ones that are on the brand
 * side and also the community side. You should literally just reuse them and
 * then just reroute them to only showcase things from the specific creator"):
 *
 *  - The creator-custom modules are GONE: no old vertical "Recent Activity"
 *    PostCard list, no `RecentPostsCompact` "Recent posts" card, no
 *    hand-rolled "Top posts" card wrapping CreatorTopVideosGrid.
 *  - The SHARED brand/community sections mount instead — `BrandTopVideos` +
 *    `LatestPostsSection` — side by side in the same lg:grid-cols-2 block the
 *    brand + community dashboards use, with fetchers wired to the
 *    CREATOR-scoped endpoints (/api/dashboard/top-videos,
 *    /api/dashboard/latest-posts — never the brand/community ones).
 *  - The Top-Videos seed (all-time page 0) is fetched alongside the main
 *    payload and handed to the shared card as `initialVideos`.
 *  - The stat strip's Earnings tile still carries NO amber/yellow classes
 *    (redesign §5.2 kill, unchanged).
 *
 * Every heavy/self-fetching child (ConsistencyHeatmap, ExpiredTokenBanner,
 * the lazy CampaignViewsChart, and the two shared sections) is stubbed — this
 * suite covers the PAGE's own composition, not those components' own logic.
 * The shared-section stubs capture their props exactly like the community
 * dashboard's page suite (app/community/dashboard/__tests__/page.test.tsx).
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

// ── The SHARED brand/community sections: stubbed with prop capture, exactly
//    like the community dashboard's page suite. ──────────────────────────────
const topVideosProps = vi.hoisted(
  () => ({ current: null as Record<string, unknown> | null }),
);
vi.mock("@/app/brand/dashboard/BrandTopVideosSection", () => ({
  BrandTopVideos: (props: Record<string, unknown>) => {
    topVideosProps.current = props;
    return React.createElement("div", { "data-testid": "top-videos" });
  },
}));

const latestPostsProps = vi.hoisted(
  () => ({ current: null as Record<string, unknown> | null }),
);
vi.mock("@/app/brand/dashboard/LatestPostsSection", () => ({
  LatestPostsSection: (props: Record<string, unknown>) => {
    latestPostsProps.current = props;
    return React.createElement("div", { "data-testid": "latest-posts" });
  },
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
    recentPosts: [],
    campaigns: [],
    ...overrides,
  };
}

/** One TopVideo row in the shared shape the creator endpoint serializes. */
function seedVideo(id: string) {
  return {
    postId: `row-${id}`,
    platformPostId: id,
    platform: "TIKTOK",
    thumbnailUrl: `heal:PLATFORM_POST:row-${id}`,
    permalinkUrl: null,
    caption: `caption ${id}`,
    views: 100,
    likes: 5,
    comments: 1,
    creatorId: "user-1",
    creatorName: "Jess",
    username: "jess",
    creatorEmail: null,
    postedAt: "2026-06-01T00:00:00.000Z",
  };
}

function stubFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/api/dashboard/top-videos")) {
        return {
          ok: true,
          json: async () => ({
            videos: [seedVideo("p1"), seedVideo("p2")],
            nextOffset: null,
            total: 2,
            range: "all",
          }),
        };
      }
      if (u.includes("/api/dashboard/latest-posts")) {
        return {
          ok: true,
          json: async () => ({ posts: [], nextOffset: null, total: 0 }),
        };
      }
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
        return { ok: true, json: async () => payload() };
      }
      return { ok: true, json: async () => ({}) };
    }),
  );
}

beforeEach(() => {
  topVideosProps.current = null;
  latestPostsProps.current = null;
  stubFetch();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("DashboardPage — custom modules replaced by the SHARED sections (owner correction)", () => {
  it("renders neither the old 'Recent Activity' list nor the custom 'Recent posts'/'Top posts' cards", async () => {
    render(<DashboardPage />);
    await waitFor(() => expect(screen.getByTestId("top-videos")).toBeTruthy());
    expect(screen.queryByText("Recent Activity")).toBeNull();
    expect(screen.queryByText("Recent posts")).toBeNull();
    expect(screen.queryByText("Top posts")).toBeNull();
  });

  it("mounts BrandTopVideos + LatestPostsSection side by side with CREATOR-scoped fetchers", async () => {
    render(<DashboardPage />);
    await waitFor(() => expect(screen.getByTestId("top-videos")).toBeTruthy());

    // Top-Videos fetcher targets the creator endpoint (never brand/community).
    const fetchTopVideos = topVideosProps.current?.fetchTopVideos as (args: {
      range: string;
      offset: number;
      sort: string;
    }) => Promise<unknown>;
    await fetchTopVideos({ range: "week", offset: 0, sort: "views" });
    const topVideosCalls = vi
      .mocked(fetch)
      .mock.calls.map((c) => String(c[0]))
      .filter((u) => u.includes("top-videos"));
    expect(topVideosCalls.length).toBeGreaterThan(0);
    for (const u of topVideosCalls) {
      expect(u).toContain("/api/dashboard/top-videos?");
      expect(u).not.toContain("/api/brand/");
      expect(u).not.toContain("/api/community/");
    }

    // Latest-Posts fetcher targets the creator endpoint.
    expect(screen.getByTestId("latest-posts")).toBeTruthy();
    const fetchLatestPosts = latestPostsProps.current
      ?.fetchLatestPosts as (args: {
      offset: number;
      limit: number;
    }) => Promise<unknown>;
    await fetchLatestPosts({ offset: 0, limit: 10 });
    const latestPostsCall = vi
      .mocked(fetch)
      .mock.calls.map((c) => String(c[0]))
      .find((u) => u.includes("latest-posts"));
    expect(latestPostsCall).toContain("/api/dashboard/latest-posts?");

    // Same side-by-side two-smaller-blocks layout as brand/community: one
    // shared parent grid, lg:grid-cols-2.
    const topVideosEl = screen.getByTestId("top-videos");
    const latestPostsEl = screen.getByTestId("latest-posts");
    expect(topVideosEl.parentElement).toBe(latestPostsEl.parentElement);
    expect(topVideosEl.parentElement?.className).toContain("lg:grid-cols-2");
  });

  it("seeds the shared Top-Videos card with the all-time first page fetched alongside the payload", async () => {
    render(<DashboardPage />);
    await waitFor(() => expect(screen.getByTestId("top-videos")).toBeTruthy());

    // The page's own mount fetch pulled the seed (range=all, offset=0,
    // sort=views) from the CREATOR endpoint…
    const seedCall = vi
      .mocked(fetch)
      .mock.calls.map((c) => String(c[0]))
      .find((u) => u.includes("/api/dashboard/top-videos"));
    expect(seedCall).toContain("range=all");
    expect(seedCall).toContain("offset=0");
    expect(seedCall).toContain("sort=views");

    // …and handed the rows to the shared card as `initialVideos`.
    await waitFor(() => {
      const initial = topVideosProps.current?.initialVideos as Array<{
        platformPostId: string;
      }>;
      expect(initial?.map((v) => v.platformPostId)).toEqual(["p1", "p2"]);
    });

    // Exactly ONE bare /api/dashboard payload GET rides alongside it — the
    // shared sections must not add their own payload fetches.
    const dashboardCalls = vi
      .mocked(fetch)
      .mock.calls.map((c) => String(c[0]))
      .filter(
        (u) =>
          u.startsWith("/api/dashboard") &&
          !u.includes("top-videos") &&
          !u.includes("latest-posts") &&
          !u.includes("instagram-insights") &&
          !u.includes("views-by-campaign"),
      );
    expect(dashboardCalls.length).toBe(1);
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
