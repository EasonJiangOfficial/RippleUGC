// @vitest-environment jsdom
/**
 * Community leader dashboard page (`app/community/dashboard/page.tsx`) — the
 * UNIFIED leaderboard integration, mirroring the brand dashboard.
 *
 * Pinned:
 *  - The top-5 band is now the combined `CreatorLeaderboard` (Top 5 /
 *    All creators + Most Views / Most Videos toggles) fed the FULL roster.
 *  - The MEMBERS TABLE IS KEPT — it carries management functions the
 *    leaderboard never will (the "View as" action button, earnings + brands
 *    columns), so it is NOT a pure ranking duplicate.
 *  - Leaderboard card/row clicks keep the community behavior: they START a
 *    read-only "View as" session (POST /api/community/impersonate/[id]) and
 *    navigate to the returned redirect.
 *
 * The dynamic recharts bundle, hero KPI row, and toasts are stubbed; the real
 * page + leaderboard logic runs against a mocked /api/community/dashboard.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn() }),
}));

const toastError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ error: toastError, success: vi.fn() }),
}));

// next/dynamic → inert stub (the recharts bundle never loads in jsdom).
vi.mock("next/dynamic", () => ({
  default: () => {
    const DynamicStub = () =>
      React.createElement("div", { "data-testid": "dynamic-stub" });
    return DynamicStub;
  },
}));

// Hero KPI row → stub (recharts-free but data-hungry; not under test here).
vi.mock("@/app/community/dashboard/charts/HeroKpiRow", () => ({
  HeroKpiRow: () => React.createElement("div", { "data-testid": "hero-stub" }),
}));

// framer-motion → plain elements, cached per tag.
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

import CommunityDashboardPage from "@/app/community/dashboard/page";

function lbEntry(i: number) {
  return {
    rank: i,
    creatorId: `m${i}`,
    name: `Member ${i}`,
    image: null,
    totalViews: (8 - i) * 500_000,
    videoCount: i,
    accounts: [],
  };
}

function memberRow(i: number) {
  return {
    creatorId: `m${i}`,
    name: `Member ${i}`,
    image: null,
    totalViews: (8 - i) * 500_000,
    videoCount: i,
    brandCount: 1,
    brands: ["BrandX"],
    campaigns: ["Camp"],
    campaignCount: 1,
    totalEarnings: 120 * i,
  };
}

function payload() {
  return {
    communityName: "Catalyst",
    window: "30d",
    hero: { totalMembers: 7 },
    trends: {},
    creators: {},
    campaigns: {},
    content: {},
    members: [memberRow(1), memberRow(2)],
    leaderboard: Array.from({ length: 7 }, (_, i) => lbEntry(i + 1)),
  };
}

/** fetch stub: dashboard GET + impersonate POST. */
function stubFetch() {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (typeof url === "string" && url.includes("/api/community/impersonate/")) {
      expect(init?.method).toBe("POST");
      return { ok: true, json: async () => ({ redirect: "/dashboard" }) };
    }
    return { ok: true, json: async () => payload() };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("CommunityDashboardPage · unified leaderboard band", () => {
  it("renders the combined leaderboard with both toggles and the full roster in rows view", async () => {
    stubFetch();
    render(<CommunityDashboardPage />);
    expect(await screen.findByText("All-Time Leaderboard")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Top 5" })).toBeInTheDocument();
    expect(screen.getAllByTestId("top5-card")).toHaveLength(5);

    fireEvent.click(screen.getByRole("button", { name: "All creators" }));
    expect(screen.getAllByTestId("lb-row")).toHaveLength(7);
    expect(
      screen.getAllByTestId("lb-rank-badge")[2].getAttribute("data-medal"),
    ).toBe("bronze");
  });

  it("an all-creators row click STARTS a View-as session (POST + redirect)", async () => {
    const fetchMock = stubFetch();
    render(<CommunityDashboardPage />);
    await screen.findByText("All-Time Leaderboard");

    fireEvent.click(screen.getByRole("button", { name: "All creators" }));
    fireEvent.click(screen.getAllByTestId("lb-row")[5]); // rank 6 — deep row

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/community/impersonate/m6",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    await waitFor(() => expect(push).toHaveBeenCalledWith("/dashboard"));
  });
});

describe("CommunityDashboardPage · members management table is KEPT", () => {
  it("still renders the Members table with its View-as action and earnings column", async () => {
    stubFetch();
    render(<CommunityDashboardPage />);
    await screen.findByText("All-Time Leaderboard");

    expect(screen.getByText("Members")).toBeInTheDocument();
    expect(screen.getByRole("table")).toBeInTheDocument();
    // Management functions the leaderboard never carries:
    expect(screen.getAllByRole("button", { name: /View as/ })).toHaveLength(2);
    expect(screen.getByText("Earnings")).toBeInTheDocument();
    expect(screen.getByText("Brands")).toBeInTheDocument();
    // Leader-only money renders in the TABLE (the leaderboard stays clean).
    expect(screen.getByText("$120")).toBeInTheDocument();
  });
});
