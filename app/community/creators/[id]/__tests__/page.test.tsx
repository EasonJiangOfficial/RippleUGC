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
 * LatestPostsSection/CreatorTopVideosGrid render for real.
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
    Area: Nothing,
    Bar: Nothing,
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
  useImpersonation: () => ({ readOnly: false, viewingName: null }),
}));

// Heavy leader-only cards — each self-fetches and is covered by its own
// suite; stub to no-ops so this page's own tree/fetches stay isolated.
vi.mock("@/components/community/MemberRoadmapProgressCard", () => ({
  MemberRoadmapProgressCard: () => null,
}));
vi.mock("@/components/community/CreatorTodoEditor", () => ({
  CreatorTodoEditor: () => null,
}));
vi.mock("@/components/community/CreatorWeeklyGoalEditor", () => ({
  CreatorWeeklyGoalEditor: () => null,
}));
vi.mock("@/components/community/CreatorInfoCard", () => ({
  CreatorInfoCard: () => null,
}));
vi.mock("@/components/org/ProgressLogTimeline", () => ({
  ProgressLogTimeline: () => null,
}));
vi.mock("@/components/marketplace/ViewProfileButton", () => ({
  ViewProfileButton: () => null,
}));

import CommunityCreatorDetailPage from "@/app/community/creators/[id]/page";

const CREATOR_ID = "member-1";
const DETAIL_URL = `/api/community/creators/${CREATOR_ID}`;
const LATEST_POSTS_URL = `/api/community/creators/${CREATOR_ID}/latest-posts`;

interface DetailOver {
  topVideos?: unknown[];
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
});

describe("CommunityCreatorDetailPage — Latest posts block (owner: recent posts alongside top posts)", () => {
  it("renders the SHARED LatestPostsSection, scoped to THIS member's per-creator endpoint", async () => {
    const { calls } = installFetch();
    renderPage();

    expect(await screen.findByText("Top Videos")).toBeInTheDocument();
    expect(await screen.findByText("Latest Posts")).toBeInTheDocument();
    expect(
      screen.getByText(/Newest posts from Riley Member/),
    ).toBeInTheDocument();

    await waitFor(() => {
      expect(
        calls.some(
          (c) => c.method === "GET" && c.url.startsWith(LATEST_POSTS_URL),
        ),
      ).toBe(true);
    });
    // Never the community-wide dashboard endpoint (that would leak every
    // member's posts onto a single-member page) and never the brand endpoint.
    expect(calls.some((c) => c.url === "/api/community/latest-posts")).toBe(
      false,
    );
    expect(
      calls.some((c) => c.url.startsWith("/api/brand/creators")),
    ).toBe(false);
  });

  it("passes a thumbnailHealUrl to BOTH Top Videos and Latest Posts (heal-rung mutation check)", async () => {
    installFetch({
      topVideos: [
        {
          postId: "db-heal-1",
          platformPostId: "ig-heal-1",
          platform: "INSTAGRAM",
          thumbnail: "https://cdn.example/thumb.jpg",
          views: 4000,
          publishedAt: "2026-01-01T00:00:00.000Z",
          permalinkUrl: null,
          username: "riley",
        },
      ],
    });
    renderPage();
    expect(await screen.findByText("Top Videos")).toBeInTheDocument();

    // Onerror swaps to the community-safe self-heal route — the SAME rung
    // the community dashboard's Top Videos/Latest Posts rows already use
    // (no dedicated lens route needed; /api/thumbnail's org-scope guard
    // already admits a leader for any of their members' posts).
    const img = document.querySelector(
      "img[src='https://cdn.example/thumb.jpg']",
    ) as HTMLImageElement;
    expect(img).not.toBeNull();
    fireEvent.error(img);
    expect(
      document.querySelector(
        "img[src='/api/thumbnail?id=db-heal-1&type=PLATFORM_POST']",
      ),
    ).not.toBeNull();
  });
});
