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
 * Every heavy/self-fetching child (ConsistencyHeatmap,
 * the lazy CampaignViewsChart, and the two shared sections) is stubbed — this
 * suite covers the PAGE's own composition, not those components' own logic.
 * The shared-section stubs capture their props exactly like the community
 * dashboard's page suite (app/community/dashboard/__tests__/page.test.tsx).
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  waitFor,
  cleanup,
  fireEvent,
  within,
} from "@testing-library/react";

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

// Stateful navigation mock: the page derives its analytics-range state FROM
// the URL (?range / ?from&to) and persists via router.replace — so the mock
// backs useSearchParams with a tiny external store that replace() updates,
// re-rendering subscribers exactly like the real App Router hook.
const nav = vi.hoisted(() => {
  let params = new URLSearchParams();
  const listeners = new Set<() => void>();
  return {
    reset(qs = "") {
      params = new URLSearchParams(qs);
    },
    replace(url: string) {
      params = new URLSearchParams(url.split("?")[1] ?? "");
      listeners.forEach((l) => l());
    },
    snapshot: () => params,
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    replaceCalls: [] as string[],
  };
});

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useSearchParams: () => {
    const ReactLib = require("react");
    return ReactLib.useSyncExternalStore(nav.subscribe, nav.snapshot);
  },
  useRouter: () => ({
    push: vi.fn(),
    replace: (url: string) => {
      nav.replaceCalls.push(url);
      nav.replace(url);
    },
  }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  }),
}));

// Mutable holders so individual tests can drive the impersonation + roadmap
// state (the onboarding-gate-under-View-as behavior needs both varied). Reset
// to the default (not impersonating, roadmap complete) in beforeEach.
const impersonationRef = vi.hoisted(() => ({
  current: {
    impersonating: false,
    name: null as string | null,
    creatorId: null as string | null,
    image: null as string | null,
    loading: false,
  },
}));
vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => impersonationRef.current,
}));

const roadmapRef = vi.hoisted(() => ({
  current: {
    roadmap: { focusMode: false, done: 5, total: 5, pct: 100 } as {
      focusMode: boolean;
      done: number;
      total: number;
      pct: number;
    } | null,
    loading: false,
  },
}));
vi.mock("@/components/creator/useCreatorOnboardingRoadmap", () => ({
  useCreatorOnboardingRoadmap: () => ({
    ...roadmapRef.current,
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

// Its own fetch and tests live in components/dashboard/__tests__/
// PipelineStatusSection.test.tsx; here it is a placeholder like the heatmap.
vi.mock("@/components/dashboard/PipelineStatusSection", () => ({
  PipelineStatusSection: () =>
    React.createElement("div", { "data-testid": "pipeline-status" }),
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

/**
 * The custom range's From/To fields are this repo's own calendar popover
 * (DateField → DateTimePicker) since owner 2026-08-24: *"for custom time on
 * dashboard use calendar component"*. Stubbed to a plain labelled input — the
 * same discipline CreatorRemindersCard's and MyTodosCard's suites use — so
 * these tests keep targeting the RANGE WIRING (which fetch fires, with what
 * bounds) rather than the picker's portal/animation internals. That the real
 * control is no longer a native `<input type="date">` is pinned separately, by
 * __tests__/components/RangeControls.custom-picker.component.test.tsx.
 */
vi.mock("@/components/ui/DateField", () => ({
  DateField: ({
    value,
    onChange,
    ariaLabel,
    disabled,
  }: {
    value: string;
    onChange: (v: string) => void;
    ariaLabel?: string;
    disabled?: boolean;
  }) => (
    <input
      aria-label={ariaLabel}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));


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
  nav.reset();
  nav.replaceCalls.length = 0;
  impersonationRef.current = {
    impersonating: false,
    name: null,
    creatorId: null,
    image: null,
    loading: false,
  };
  roadmapRef.current = {
    roadmap: { focusMode: false, done: 5, total: 5, pct: 100 },
    loading: false,
  };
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

    // BOTH cards get a thumbnail self-heal rung (brand-dashboard parity):
    // rows with no stored thumbnail recover through /api/thumbnail, whose
    // org-scope guard admits the creator (own post) AND a leader in View-as.
    for (const props of [topVideosProps.current, latestPostsProps.current]) {
      const heal = props?.thumbnailHealUrl as (id: string) => string;
      expect(heal).toBeTypeOf("function");
      expect(heal("row 1")).toBe(
        "/api/thumbnail?id=row%201&type=PLATFORM_POST",
      );
    }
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
          !u.includes("views-by-campaign") &&
          // Engagement card's own sparkline/delta fetch — see payloadUrls()'s
          // matching exclusion below for why this is expected, not stray.
          !u.includes("analytics-bands"),
      );
    expect(dashboardCalls.length).toBe(1);
  });
});

// ── Page-level analytics range selector (owner: "add a selector for time
//    frame, 1d, 1 week, 2weeks, 1 month, custom … it toggles all the
//    analytics") ─────────────────────────────────────────────────────────────
const DAY_MS = 24 * 60 * 60 * 1000;

function fetchUrls(): string[] {
  return vi.mocked(fetch).mock.calls.map((c) => String(c[0]));
}

/** Bare /api/dashboard payload GETs (excludes the sibling endpoints). */
function payloadUrls(): string[] {
  return fetchUrls().filter(
    (u) =>
      u.startsWith("/api/dashboard") &&
      !u.includes("top-videos") &&
      !u.includes("latest-posts") &&
      !u.includes("instagram-insights") &&
      !u.includes("views-by-campaign") &&
      // The Engagement card's own sparkline/delta data (EngagementCard.tsx,
      // a THIRD independent mount of the same fetch hook
      // CreatorAnalyticsBands/EarningsOverTimeCard use) — a real, expected
      // sibling fetch, not a stray/duplicate payload GET.
      !u.includes("analytics-bands"),
  );
}

function rangeGroup() {
  return within(screen.getByRole("group", { name: "Analytics range" }));
}

describe("DashboardPage — page-level analytics range selector", () => {
  it("renders the 1d/1w/2w/1m/All time/Custom pills with All time active; default load carries NO window params", async () => {
    render(<DashboardPage />);
    await waitFor(() =>
      expect(
        screen.getByRole("group", { name: "Analytics range" }),
      ).toBeTruthy(),
    );
    const group = rangeGroup();
    for (const label of ["1d", "1w", "2w", "1m", "All time", "Custom"]) {
      expect(group.getByText(label)).toBeInTheDocument();
    }
    expect(group.getByText("All time")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // The default (all-time) payload GET is the bare historical URL.
    expect(payloadUrls()).toEqual(["/api/dashboard"]);
    // Default label honesty: the all-time via-Ripple tile keeps "(7d)".
    expect(screen.getByText("Via Ripple (7d)")).toBeInTheDocument();
  });

  it("the Views-by-Campaign card's own 7d/30d/90d selector is GONE; All time fetches its widest range=90 grid", async () => {
    render(<DashboardPage />);
    await waitFor(() =>
      expect(screen.getByText("Views by UGC Deal")).toBeTruthy(),
    );
    expect(screen.queryByText("7d")).toBeNull();
    expect(screen.queryByText("30d")).toBeNull();
    expect(screen.queryByText("90d")).toBeNull();
    const vbc = fetchUrls().filter((u) => u.includes("views-by-campaign"));
    expect(vbc).toEqual(["/api/dashboard/views-by-campaign?range=90"]);
  });

  it("hands the Top-videos card a controlled range (its own tabs move to the page level)", async () => {
    render(<DashboardPage />);
    await waitFor(() => expect(screen.getByTestId("top-videos")).toBeTruthy());
    expect(topVideosProps.current?.controlledRange).toEqual({ range: "all" });
  });

  it("switching to 1w refetches the payload + views-by-campaign with a trailing 7-day from/to, persists ?range=1w, and fixes the Via Ripple label", async () => {
    render(<DashboardPage />);
    await waitFor(() =>
      expect(
        screen.getByRole("group", { name: "Analytics range" }),
      ).toBeTruthy(),
    );

    fireEvent.click(rangeGroup().getByText("1w"));

    // URL persistence (reloads keep the selection).
    expect(nav.replaceCalls.at(-1)).toBe("/dashboard?range=1w");

    // Payload refetch carries the trailing 7-day window ending ≈ now.
    await waitFor(() => {
      const windowed = payloadUrls().find((u) => u.includes("from="));
      expect(windowed).toBeDefined();
    });
    const windowed = new URL(
      `http://localhost${payloadUrls().find((u) => u.includes("from="))}`,
    );
    const from = Date.parse(windowed.searchParams.get("from")!);
    const to = Date.parse(windowed.searchParams.get("to")!);
    expect(to - from).toBe(7 * DAY_MS);
    expect(Math.abs(Date.now() - to)).toBeLessThan(60_000);

    // Views-by-Campaign follows the SAME window.
    await waitFor(() => {
      const vbc = fetchUrls()
        .filter((u) => u.includes("views-by-campaign"))
        .at(-1)!;
      expect(vbc).toContain("from=");
      expect(vbc).toContain("to=");
    });

    // The Top-videos controlled window follows too (mapped onto custom bounds).
    await waitFor(() =>
      expect(topVideosProps.current?.controlledRange).toMatchObject({
        range: "custom",
      }),
    );

    // Label honesty on the stat strip.
    expect(await screen.findByText("Via Ripple (1w)")).toBeInTheDocument();
    expect(screen.queryByText("Via Ripple (7d)")).toBeNull();
  });

  it("restores a URL-persisted preset on load: ?range=2w windows the FIRST payload fetch (14 days)", async () => {
    nav.reset("range=2w");
    render(<DashboardPage />);
    await waitFor(() =>
      expect(payloadUrls().some((u) => u.includes("from="))).toBe(true),
    );
    const url = new URL(
      `http://localhost${payloadUrls().find((u) => u.includes("from="))}`,
    );
    expect(
      Date.parse(url.searchParams.get("to")!) -
        Date.parse(url.searchParams.get("from")!),
    ).toBe(14 * DAY_MS);
    // No windowless payload fetch ever fired.
    expect(payloadUrls().every((u) => u.includes("from="))).toBe(true);
    // The pill row reflects the restored selection.
    await waitFor(() =>
      expect(rangeGroup().getByText("2w")).toHaveAttribute(
        "aria-pressed",
        "true",
      ),
    );
  });

  it("custom flow: the Custom pill reveals the two-date picker; only BOTH dates trigger the refetch and the canonical ?from&to URL", async () => {
    render(<DashboardPage />);
    await waitFor(() =>
      expect(
        screen.getByRole("group", { name: "Analytics range" }),
      ).toBeTruthy(),
    );

    fireEvent.click(rangeGroup().getByText("Custom"));
    expect(screen.getByLabelText("Custom range start")).toBeInTheDocument();
    expect(screen.getByLabelText("Custom range end")).toBeInTheDocument();
    expect(nav.replaceCalls.at(-1)).toBe("/dashboard?range=custom");

    // Start date only → still NO windowed refetch (previous data kept).
    fireEvent.change(screen.getByLabelText("Custom range start"), {
      target: { value: "2026-01-01" },
    });
    expect(payloadUrls().some((u) => u.includes("from="))).toBe(false);

    // Both dates → windowed refetch + canonical custom URL (?from&to).
    fireEvent.change(screen.getByLabelText("Custom range end"), {
      target: { value: "2026-01-31" },
    });
    expect(nav.replaceCalls.at(-1)).toBe(
      "/dashboard?from=2026-01-01&to=2026-01-31",
    );
    await waitFor(() =>
      expect(
        payloadUrls().some((u) =>
          u.includes("from=2026-01-01&to=2026-01-31"),
        ),
      ).toBe(true),
    );
    // Label honesty for custom.
    expect(await screen.findByText("Via Ripple (custom)")).toBeInTheDocument();
    // The Top-videos controlled window carries the picked bounds.
    expect(topVideosProps.current?.controlledRange).toEqual({
      range: "custom",
      start: "2026-01-01",
      end: "2026-01-31",
    });
  });

  it("flags the stat strip aria-busy (dimmed) while a range refetch is in flight", async () => {
    // Deferred second payload response so the in-flight state is observable.
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const baseFetch = vi.mocked(fetch).getMockImplementation()!;
    let payloadCallCount = 0;
    vi.mocked(fetch).mockImplementation(async (url: RequestInfo | URL) => {
      const u = String(url);
      const isPayload =
        u.startsWith("/api/dashboard") &&
        !u.includes("top-videos") &&
        !u.includes("latest-posts") &&
        !u.includes("instagram-insights") &&
        !u.includes("views-by-campaign");
      if (isPayload && ++payloadCallCount > 1) await gate;
      return baseFetch(url as never) as never;
    });

    const { container } = render(<DashboardPage />);
    await waitFor(() =>
      expect(
        screen.getByRole("group", { name: "Analytics range" }),
      ).toBeTruthy(),
    );
    const strip = () =>
      container.querySelector('[data-tutorial="stat-cards"]')!;
    expect(strip().getAttribute("aria-busy")).toBeNull();

    fireEvent.click(rangeGroup().getByText("1m"));
    await waitFor(() =>
      expect(strip().getAttribute("aria-busy")).toBe("true"),
    );

    release();
    await waitFor(() => expect(strip().getAttribute("aria-busy")).toBeNull());
  });
});

// ── Onboarding gate under read-only "View as" ──────────────────────────────
// A not-yet-onboarded creator's dashboard is hidden behind `focusMode` (the
// "Complete your roadmap" gate). Under an ACTIVE impersonation the leader must
// see the creator's REAL dashboard, not the gate — with a subtle note carrying
// the creator's real onboarding %. The creator's OWN experience is unchanged.
describe("DashboardPage — onboarding gate under impersonation", () => {
  it("NOT impersonating + focusMode:true → still gated (body hidden, 'Complete your roadmap' subtitle, no note)", async () => {
    impersonationRef.current = {
      impersonating: false,
      name: null,
      creatorId: null,
      image: null,
      loading: false,
    };
    roadmapRef.current = {
      roadmap: { focusMode: true, done: 1, total: 5, pct: 20 },
      loading: false,
    };
    const { container } = render(<DashboardPage />);
    await waitFor(() =>
      expect(screen.getByText(/Complete your roadmap/i)).toBeTruthy(),
    );
    // The gate hides the whole dashboard body (stat strip absent).
    expect(container.querySelector('[data-tutorial="stat-cards"]')).toBeNull();
    // No impersonation note for the creator's own session.
    expect(screen.queryByText(/Onboarding incomplete/i)).toBeNull();
  });

  it("impersonating + focusMode:true → gate BYPASSED (full dashboard) + 'Onboarding incomplete (N%)' note with the creator's real %", async () => {
    impersonationRef.current = {
      impersonating: true,
      name: "Ada",
      creatorId: "creator-1",
      image: null,
      loading: false,
    };
    roadmapRef.current = {
      roadmap: { focusMode: true, done: 1, total: 5, pct: 20 },
      loading: false,
    };
    const { container } = render(<DashboardPage />);
    // The full dashboard body renders despite focusMode:true.
    await waitFor(() => expect(screen.getByTestId("top-videos")).toBeTruthy());
    expect(
      container.querySelector('[data-tutorial="stat-cards"]'),
    ).toBeTruthy();
    // The gate subtitle is replaced by the normal overview copy.
    expect(screen.queryByText(/Complete your roadmap/i)).toBeNull();
    // A quiet note surfaces the creator's real onboarding percentage.
    expect(screen.getByText(/Onboarding incomplete \(20%\)/i)).toBeTruthy();
  });

  it("impersonating + roadmap complete → full dashboard, NO onboarding note", async () => {
    impersonationRef.current = {
      impersonating: true,
      name: "Ada",
      creatorId: "creator-1",
      image: null,
      loading: false,
    };
    roadmapRef.current = {
      roadmap: { focusMode: false, done: 5, total: 5, pct: 100 },
      loading: false,
    };
    const { container } = render(<DashboardPage />);
    await waitFor(() => expect(screen.getByTestId("top-videos")).toBeTruthy());
    expect(
      container.querySelector('[data-tutorial="stat-cards"]'),
    ).toBeTruthy();
    expect(screen.queryByText(/Onboarding incomplete/i)).toBeNull();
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

describe("DashboardPage — header control row (owner: 'Move the time selector to the same row as the button')", () => {
  it("the analytics range selector and the Refresh views button share ONE flex row", async () => {
    render(<DashboardPage />);
    await waitFor(() =>
      expect(
        screen.getByRole("group", { name: "Analytics range" }),
      ).toBeTruthy(),
    );
    const group = screen.getByRole("group", { name: "Analytics range" });
    const row = group.parentElement!;
    // Same immediate row container hosts the Refresh views button — the old
    // stacked layout put the button in a SIBLING block above the selector.
    expect(
      within(row).getByRole("button", { name: /Refresh views/ }),
    ).toBeInTheDocument();
    // The row lays out horizontally and collapses by wrapping, not stacking.
    expect(row.className).toContain("flex-wrap");
    expect(row.className).toContain("items-center");
    expect(row.className).not.toContain("flex-col");
    // OVERFLOW (owner 2026-08-08: "if I decrease the viewport width the
    // refresh veiews button goes off screen"). This row is PageHeader's
    // `actions` block. `shrink-0` on it meant that when it wrapped onto its
    // own line it stayed at its max-content width instead of shrinking to the
    // line — i.e. it scrolled the page sideways. It must stay shrinkable.
    expect(row.className).not.toContain("shrink-0");
    expect(row.className).toContain("min-w-0");
  });

  it("labels the refresh control in SENTENCE case, never Title Case", async () => {
    // Was "Refresh Views". A control is not a heading (V2 § Type); Title Case
    // on a control is the same class of defect as caps on a control.
    render(<DashboardPage />);
    const btn = await screen.findByRole("button", { name: /refresh views/i });
    expect(btn.textContent).toContain("Refresh views");
    expect(btn.textContent).not.toContain("Refresh Views");
  });
});

describe("DashboardPage — layout restructure (owner: 'there are still these weird gaps' — pairing a tall stack against a short one kept leaving them)", () => {
  it("gives Views by Campaign and Posting consistency their own full-width rows — the old 5-col Charts Row grid and its col-span stacks are gone", async () => {
    const { container } = render(<DashboardPage />);
    await waitFor(() =>
      expect(screen.getByText("Views by UGC Deal")).toBeTruthy(),
    );

    expect(container.querySelector(".lg\\:grid-cols-5")).toBeNull();
    expect(container.querySelector(".lg\\:col-span-3")).toBeNull();
    expect(container.querySelector(".lg\\:col-span-2")).toBeNull();

    // Posting consistency (stubbed heatmap) no longer sits inside a
    // flex-column stack paired against a shorter sibling — it's a bare
    // full-width row of its own.
    const heatmap = screen.getByTestId("heatmap");
    expect(heatmap.closest(".flex-col")).toBeNull();

    // Videos by status (owner 2026-11-14) sits between the two, its own row.
    const pipeline = screen.getByTestId("pipeline-status");
    expect(
      screen.getByText("Views by UGC Deal").compareDocumentPosition(pipeline) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      pipeline.compareDocumentPosition(heatmap) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("pairs Engagement with Earnings-over-time in their own balanced 2-up row (comparable-height 'totals so far' cards) — not with the 280px-tall platform-mix trio", async () => {
    render(<DashboardPage />);
    await waitFor(() => expect(screen.getByText("Engagement")).toBeTruthy());

    expect(screen.getByText("Engagement & earnings")).toBeInTheDocument();

    const engagementHeading = screen.getByText("Engagement");
    const row = engagementHeading.closest(".lg\\:grid-cols-2");
    expect(row).not.toBeNull();
    // Default grid stretch (NOT items-start): the "comparable-height"
    // premise this row was built on turned out stale — EarningsOverTimeCard's
    // ChartCard shell runs ~60px taller than the plain stat-tile Engagement
    // card, so items-start visibly misaligned their bottom edges (owner:
    // "weird spacing gap" around this section). Default stretch matches both
    // cards to the row's tallest member; the Engagement card fills that
    // height via its own `h-full` (see below) instead of leaving dead space.
    expect(row!.className).not.toContain("items-start");

    // The Engagement card's motion.div wrapper stretches to the row height
    // (h-full) so it actually fills whatever height the grid gives it.
    const engagementCard = engagementHeading.closest(".h-full");
    expect(engagementCard).not.toBeNull();

    // EarningsOverTimeCard's lazy-loaded slot (stubbed by the next/dynamic
    // mock, same as every other lazy chart on this page) lives INSIDE that
    // same row, as a sibling of the Engagement card.
    const lazySlotsInRow = within(row as HTMLElement).getAllByTestId(
      "campaign-views-chart",
    );
    expect(lazySlotsInRow.length).toBeGreaterThanOrEqual(1);

    // The analytics band further down the page must NOT also render
    // "Earnings over time" — it moved, it didn't get copied. (The band
    // itself is a lazy stub here too, so this only guards against a stray
    // duplicate heading rendered directly by page.tsx.)
    expect(screen.queryAllByText("Earnings over time")).toHaveLength(0);
  });
});
