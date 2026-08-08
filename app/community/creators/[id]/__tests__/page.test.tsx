// @vitest-environment jsdom
/**
 * Page-level tests for the community creator-detail page
 * (app/community/creators/[id]/page.tsx) — the new "Latest posts" block
 * (owner: "I should be able to see their most recent posts as well as their
 * top posts — right now it's just the library of their top posts").
 *
 * Mirrors the brand creator-detail page's test harness
 * (app/brand/creators/[id]/__tests__/page.test.tsx): recharts, framer-motion,
 * next/navigation, toast, impersonation and the heavy leader-only child cards
 * (roadmap/todos/info/progress-log) are stubbed; the page logic + the SHARED
 * BrandTopVideos/LatestPostsSection are mocked; page wiring is real.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Suspense } from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

// A STABLE toast object (vi.hoisted) — the mock below must return the SAME
// reference on every call. A fresh object per call breaks the page's
// `loadDetail` useCallback memoization ([creatorId, toast] deps), which
// retriggers the mount effect on every render and infinite-loops the page
// back into its loading spinner.
const state = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  // Mutable so a case can put the page into a read-only "View as" session.
  impersonation: { readOnly: false },
}));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            whileHover,
            ...rest
          } = props;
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
  const React = require("react");
  const Box = ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children);
  const Nothing = () => null;
  return {
    ResponsiveContainer: Box,
    AreaChart: Box,
    BarChart: Box,
    PieChart: Box,
    Pie: Box,
    Area: Nothing,
    Bar: Nothing,
    Cell: Nothing,
    XAxis: Nothing,
    YAxis: Nothing,
    CartesianGrid: Nothing,
    Tooltip: Nothing,
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => state.toast,
}));

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({
    readOnly: state.impersonation.readOnly,
    viewingName: null,
  }),
}));

// Heavy leader-only cards — each self-fetches and is covered by its own
// suite; stub to no-ops so this page's own tree/fetches stay isolated. The
// member-ops stub ECHOES the props this page is responsible for wiring.
const memberOpsProps = vi.hoisted(
  () => ({ current: null as Record<string, unknown> | null }),
);
vi.mock("@/components/community/CreatorMemberOpsCard", () => ({
  CreatorMemberOpsCard: (props: Record<string, unknown>) => {
    memberOpsProps.current = props;
    return null;
  },
}));
vi.mock("@/components/org/ProgressLogTimeline", () => ({
  ProgressLogTimeline: () => null,
}));
vi.mock("@/components/charts/CreatorDetailChartBand", () => ({
  CreatorDetailChartBand: () => null,
}));
vi.mock("@/components/marketplace/ViewProfileButton", () => ({
  ViewProfileButton: () => null,
}));

const topVideosProps = vi.hoisted(
  () => ({ current: null as Record<string, unknown> | null }),
);
vi.mock("@/app/brand/dashboard/BrandTopVideosSection", () => {
  const React = require("react");
  return {
    BrandTopVideos: (props: Record<string, unknown>) => {
      topVideosProps.current = props;
      return React.createElement("div", { "data-testid": "top-videos" }, "Top videos");
    },
    // The page imports this stable-reference seed constant alongside
    // BrandTopVideos (defect-1 fix) — a full mock replaces the whole module,
    // so it must be re-exported here too or the import throws.
    EMPTY_TOP_VIDEOS: [],
  };
});

const latestPostsProps = vi.hoisted(
  () => ({ current: null as Record<string, unknown> | null }),
);
vi.mock("@/app/brand/dashboard/LatestPostsSection", () => {
  const React = require("react");
  return {
    LatestPostsSection: (props: Record<string, unknown>) => {
      latestPostsProps.current = props;
      return React.createElement(
        "div",
        { "data-testid": "latest-posts" },
        "Latest Posts",
        props.subtitle
          ? React.createElement("span", null, String(props.subtitle))
          : null,
      );
    },
  };
});

import CommunityCreatorDetailPage from "@/app/community/creators/[id]/page";

const CREATOR_ID = "member-1";
const DETAIL_URL = `/api/community/creators/${CREATOR_ID}`;
const LATEST_POSTS_URL = `/api/community/creators/${CREATOR_ID}/latest-posts`;
const TOP_VIDEOS_URL = `/api/community/creators/${CREATOR_ID}/top-videos`;

interface DetailOver {
  topVideos?: unknown[];
  campaignOptions?: { id: string; name: string }[];
}

function detailPayload(over: DetailOver = {}) {
  return {
    creator: {
      id: CREATOR_ID,
      name: "Riley Member",
      image: null,
      username: "riley",
      joinedAt: "2026-01-01T00:00:00.000Z",
      totalViews: 8000,
      videoCount: 4,
      platforms: ["INSTAGRAM"],
      connectedAccountCount: 1,
      brands: [],
      brandCount: 0,
      campaigns: [],
      campaignCount: 0,
      publicProfileUrl: null,
    },
    viewsOverTime: [],
    viewsPerPlatform: { instagram: 8000, tiktok: 0 },
    postFrequency: [],
    topVideos: over.topVideos ?? [],
    campaignOptions: over.campaignOptions ?? [
      { id: "camp-c", name: "Community Program" },
    ],
  };
}

function installFetch(over: DetailOver = {}) {
  const calls: { url: string; method: string }[] = [];
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      const ok = (payload: unknown, status = 200) =>
        new Response(JSON.stringify(payload), { status });

      if (method === "GET" && url === DETAIL_URL) {
        return ok(detailPayload(over));
      }
      if (method === "GET" && url.startsWith(LATEST_POSTS_URL)) {
        return ok({ posts: [], nextOffset: null, total: 0 });
      }
      if (method === "GET" && url.startsWith(TOP_VIDEOS_URL)) {
        return ok({ videos: [], nextOffset: null, total: 0, range: "all" });
      }
      return ok({ error: "unexpected" }, 500);
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  return { calls };
}

function fulfilledParams(id: string): Promise<{ id: string }> {
  const value = { id };
  return Object.assign(Promise.resolve(value), {
    status: "fulfilled",
    value,
  });
}

function renderPage() {
  return render(
    <Suspense fallback={null}>
      <CommunityCreatorDetailPage params={fulfilledParams(CREATOR_ID)} />
    </Suspense>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  state.impersonation.readOnly = false;
  topVideosProps.current = null;
  latestPostsProps.current = null;
  memberOpsProps.current = null;
});

describe("CommunityCreatorDetailPage — Top Videos + Latest Posts parity", () => {
  it("mounts SHARED BrandTopVideos + LatestPostsSection side by side with campaign options", async () => {
    const { calls } = installFetch();
    renderPage();

    expect(await screen.findByTestId("top-videos")).toBeInTheDocument();
    expect(screen.getByTestId("latest-posts")).toBeInTheDocument();
    expect(
      screen.getByText(/Newest posts from Riley Member/),
    ).toBeInTheDocument();
    expect(topVideosProps.current?.campaignOptions).toEqual([
      { id: "camp-c", name: "Community Program" },
    ]);
    expect(latestPostsProps.current?.campaignOptions).toEqual([
      { id: "camp-c", name: "Community Program" },
    ]);

    const fetchLp = latestPostsProps.current?.fetchLatestPosts as (args: {
      offset: number;
      limit: number;
    }) => Promise<unknown>;
    await fetchLp({ offset: 0, limit: 5 });
    await waitFor(() => {
      expect(
        calls.some(
          (c) => c.method === "GET" && c.url.startsWith(LATEST_POSTS_URL),
        ),
      ).toBe(true);
    });
    expect(calls.some((c) => c.url === "/api/community/latest-posts")).toBe(
      false,
    );
    expect(
      calls.some((c) => c.url.startsWith("/api/brand/creators")),
    ).toBe(false);
  });

  it("passes a thumbnailHealUrl to BOTH Top Videos and Latest Posts (heal-rung mutation check)", async () => {
    installFetch();
    renderPage();
    expect(await screen.findByTestId("top-videos")).toBeInTheDocument();
    const tvHeal = topVideosProps.current?.thumbnailHealUrl as (
      id: string,
    ) => string;
    const lpHeal = latestPostsProps.current?.thumbnailHealUrl as (
      id: string,
    ) => string;
    expect(tvHeal("db-heal-1")).toBe(
      "/api/thumbnail?id=db-heal-1&type=PLATFORM_POST",
    );
    expect(lpHeal("db-heal-1")).toBe(
      "/api/thumbnail?id=db-heal-1&type=PLATFORM_POST",
    );
  });
});

describe("CommunityCreatorDetailPage — View-as threads readOnly into the member-ops card", () => {
  // Identical wiring to the brand twin: the card's To-dos / Weekly goals /
  // Notes panes all mutate, and the impersonation middleware 403s every one of
  // them, so the page hands the card the SAME readOnly flag it already hands
  // the progress log.
  it("passes readOnly=true during a read-only View-as session", async () => {
    state.impersonation.readOnly = true;
    installFetch();
    renderPage();
    expect(await screen.findByTestId("top-videos")).toBeInTheDocument();
    expect(memberOpsProps.current?.readOnly).toBe(true);
  });

  it("passes readOnly=false in a normal leader session (the guard can fail)", async () => {
    installFetch();
    renderPage();
    expect(await screen.findByTestId("top-videos")).toBeInTheDocument();
    expect(memberOpsProps.current?.readOnly).toBe(false);
    // Still this org's own route family, not the brand twin's.
    expect(memberOpsProps.current?.apiPrefix).toBe("/api/community/creators");
  });
});
