// @vitest-environment jsdom
/**
 * Brand dashboard page (`app/brand/dashboard/page.tsx`) — the UNIFIED
 * leaderboard integration. The page used to carry THREE overlapping creator
 * rankings (the top-5 card band, the Top Creators section, and a bottom
 * creators table); they are now ONE combined `CreatorLeaderboard` section.
 *
 * Pinned:
 *  - The combined section renders with BOTH toggles (Top 5 / All creators +
 *    Most Views / Most Videos) and is fed the FULL roster from the payload.
 *  - The bottom creators table is GONE (no <table>).
 *  - BrandTopVideos and the (restored, owner-requested) BrandTopCreators card
 *    sit SIDE BY SIDE in a `lg:grid-cols-2` row; the Top-Creators fetcher
 *    targets /api/brand/top-creators with the top-5 page size.
 *  - Row/card clicks keep the brand behavior: router.push to
 *    `/brand/creators/[id]` — including all-creators rows BEYOND the top 5.
 *  - Each card/row ALSO carries the explicit "View as" control (parity with
 *    the community dashboard's leaderboard, which had impersonation but no
 *    detail-page click): it POSTs /api/brand/impersonate/[id] and follows the
 *    returned redirect, and it must NOT fire the detail-page navigation.
 *
 * Heavy siblings (overview band, cost tile, top videos, latest posts, the
 * dynamic recharts bundles) are stubbed; the real page + leaderboard logic
 * runs against a mocked /api/brand/dashboard fetch.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => React.createElement("a", { href }, children),
}));

// next/dynamic → inert stubs (the recharts bundles never load in jsdom).
vi.mock("next/dynamic", () => ({
  default: () => {
    const DynamicStub = () =>
      React.createElement("div", { "data-testid": "dynamic-stub" });
    return DynamicStub;
  },
}));

// framer-motion → plain elements, cached per tag (GlassCard wraps motion.div).
vi.mock("framer-motion", () => {
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, ...rest } =
            props;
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

// BrandDashboardPage now calls useToast(); the test renders the page bare
// (no ToastProvider), so stub the hook with no-op emitters.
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

// Self-fetching sibling sections → stubs (each owns its own endpoint).
vi.mock("@/app/brand/dashboard/BrandOverviewSection", () => ({
  BrandOverviewSection: () =>
    React.createElement("div", { "data-testid": "overview-stub" }),
}));
vi.mock("@/app/brand/dashboard/CostPerDownloadTile", () => ({
  CostPerDownloadTile: () =>
    React.createElement("div", { "data-testid": "cpd-stub" }),
}));
vi.mock("@/app/brand/dashboard/LatestPostsSection", () => ({
  LatestPostsSection: () =>
    React.createElement("div", { "data-testid": "latest-posts-stub" }),
}));
vi.mock("@/app/brand/dashboard/BrandTopVideosSection", () => ({
  BrandTopVideos: () =>
    React.createElement("div", { "data-testid": "top-videos-stub" }),
}));
const topCreatorsProps = vi.hoisted(
  () => ({ current: null as Record<string, unknown> | null }),
);
vi.mock("@/app/brand/dashboard/BrandTopCreatorsSection", () => ({
  BrandTopCreators: (props: Record<string, unknown>) => {
    topCreatorsProps.current = props;
    return React.createElement("div", { "data-testid": "top-creators-stub" });
  },
}));

import BrandDashboardPage from "@/app/brand/dashboard/page";

/** Money-free leaderboard entry i: views ladder desc, videos asc. */
function lbEntry(i: number) {
  return {
    rank: i,
    creatorId: `c${i}`,
    name: `Creator ${i}`,
    image: null,
    totalViews: (9 - i) * 1_000_000,
    videoCount: i,
    accounts: [],
  };
}

/** Minimal /api/brand/dashboard payload — 8 creators on the leaderboard. */
function payload() {
  return {
    communityName: "Acme",
    window: "30d",
    hero: { totalMembers: 8 },
    trends: {},
    creators: {},
    campaigns: {},
    content: { topVideos: [] },
    members: [],
    leaderboard: Array.from({ length: 8 }, (_, i) => lbEntry(i + 1)),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  // URL-aware: the page hits /api/brand/dashboard (the full object) for first
  // paint, while WindowedCreatorLeaderboard refetches the windowed
  // /api/brand/dashboard-leaderboard endpoint, which returns a BARE ARRAY of
  // entries. Returning the object for the array endpoint would make `entries`
  // non-iterable.
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown) => {
      const url = typeof input === "string" ? input : String(input);
      if (url.includes("dashboard-leaderboard")) {
        return {
          ok: true,
          json: async () => payload().leaderboard,
          // safeJson (lib/safe-json.ts) reads the body via `.text()` first,
          // not `.json()` — a real Response supports both, mock must too.
          text: async () => JSON.stringify(payload().leaderboard),
        };
      }
      return {
        ok: true,
        json: async () => payload(),
        text: async () => JSON.stringify(payload()),
      };
    }),
  );
});

describe("BrandDashboardPage · unified leaderboard section", () => {
  it("renders ONE combined leaderboard with the view + metric toggles, cards by default", async () => {
    render(<BrandDashboardPage />);
    expect(await screen.findByText("All-Time Leaderboard")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Top 5" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "All creators" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Most Views" }),
    ).toBeInTheDocument();
    expect(screen.getAllByTestId("top5-card")).toHaveLength(5);
  });

  it("the All-creators view ranks the FULL roster from the payload (8 rows)", async () => {
    render(<BrandDashboardPage />);
    await screen.findByText("All-Time Leaderboard");
    fireEvent.click(screen.getByRole("button", { name: "All creators" }));
    expect(screen.getAllByTestId("lb-row")).toHaveLength(8);
    expect(screen.getAllByTestId("lb-rank-badge")[0].getAttribute("data-medal")).toBe(
      "gold",
    );
  });

  it("clicking a card or a deep row opens the creator's detail page", async () => {
    render(<BrandDashboardPage />);
    await screen.findByText("All-Time Leaderboard");

    fireEvent.click(screen.getAllByTestId("top5-card")[0]);
    expect(push).toHaveBeenCalledWith("/brand/creators/c1");

    fireEvent.click(screen.getByRole("button", { name: "All creators" }));
    const rows = screen.getAllByTestId("lb-row");
    fireEvent.click(rows[6]); // rank 7 — beyond the old top-5 band
    expect(push).toHaveBeenCalledWith("/brand/creators/c7");
  });

  it("every card/row carries a 'View as' control (community-dashboard parity)", async () => {
    render(<BrandDashboardPage />);
    await screen.findByText("All-Time Leaderboard");

    expect(screen.getAllByTestId("lb-view-as")).toHaveLength(
      screen.getAllByTestId("top5-card").length,
    );

    fireEvent.click(screen.getByRole("button", { name: "All creators" }));
    expect(screen.getAllByTestId("lb-view-as")).toHaveLength(
      screen.getAllByTestId("lb-row").length,
    );
  });

  it("'View as' POSTs the BRAND impersonate route and follows the redirect (never the detail page)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = typeof input === "string" ? input : String(input);
        if (url.includes("/api/brand/impersonate/")) {
          expect(init?.method).toBe("POST");
          const body = { ok: true, redirect: "/dashboard" };
          return {
            ok: true,
            json: async () => body,
            text: async () => JSON.stringify(body),
          };
        }
        if (url.includes("dashboard-leaderboard")) {
          return {
            ok: true,
            json: async () => payload().leaderboard,
            text: async () => JSON.stringify(payload().leaderboard),
          };
        }
        return {
          ok: true,
          json: async () => payload(),
          text: async () => JSON.stringify(payload()),
        };
      }),
    );

    render(<BrandDashboardPage />);
    await screen.findByText("All-Time Leaderboard");

    fireEvent.click(screen.getByRole("button", { name: "View as Creator 1" }));

    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith(
        "/api/brand/impersonate/c1",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    await waitFor(() => expect(push).toHaveBeenCalledWith("/dashboard"));
    // The secondary action must not also open the detail page.
    expect(push).not.toHaveBeenCalledWith("/brand/creators/c1");
  });
});

describe("BrandDashboardPage · Top Videos + Top Creators row", () => {
  it("renders NO bottom creators table", async () => {
    render(<BrandDashboardPage />);
    await screen.findByText("All-Time Leaderboard");
    expect(screen.queryByRole("table")).toBeNull();
    // The exact old table heading is gone too ("All creators" stays a button).
    expect(screen.queryByText("Creators")).toBeNull();
  });

  it("Top Videos and Top Creators sit SIDE BY SIDE in one lg:grid-cols-2 row (owner ask)", async () => {
    const { container } = render(<BrandDashboardPage />);
    await screen.findByText("All-Time Leaderboard");
    const wrapper = container.querySelector(".lg\\:grid-cols-2");
    expect(wrapper).not.toBeNull();
    expect(
      within(wrapper as HTMLElement).getByTestId("top-videos-stub"),
    ).toBeInTheDocument();
    expect(
      within(wrapper as HTMLElement).getByTestId("top-creators-stub"),
    ).toBeInTheDocument();
  });

  it("the Top-Creators fetcher targets /api/brand/top-creators with the top-5 page size", async () => {
    render(<BrandDashboardPage />);
    await screen.findByText("All-Time Leaderboard");
    const fetcher = topCreatorsProps.current?.fetchTopCreators as (args: {
      range: string;
      offset: number;
    }) => Promise<unknown>;
    expect(typeof fetcher).toBe("function");
    await fetcher({ range: "week", offset: 0 });
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/brand/top-creators?range=week&offset=0&limit=5",
    );
  });

  it("a custom range forwards start/end to the Top-Creators endpoint", async () => {
    render(<BrandDashboardPage />);
    await screen.findByText("All-Time Leaderboard");
    const fetcher = topCreatorsProps.current?.fetchTopCreators as (args: {
      range: string;
      start?: string;
      end?: string;
      offset: number;
    }) => Promise<unknown>;
    await fetcher({
      range: "custom",
      start: "2026-01-01",
      end: "2026-01-31",
      offset: 0,
    });
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/brand/top-creators?range=custom&offset=0&limit=5&start=2026-01-01&end=2026-01-31",
    );
  });

  it("the leaderboard section itself stays money-free", async () => {
    render(<BrandDashboardPage />);
    const section = (await screen.findByText("All-Time Leaderboard")).closest(
      "div.p-0",
    );
    fireEvent.click(screen.getByRole("button", { name: "All creators" }));
    expect(section?.textContent).not.toContain("$");
    expect(section?.textContent?.toLowerCase()).not.toContain("earn");
  });
});
