// @vitest-environment jsdom
/**
 * /community/leaderboard page (`app/community/leaderboard/page.tsx`) — the
 * dedicated leaderboard destination after the unified-leaderboard change.
 *
 * Pinned:
 *  - HERO: the shared card leaderboard stays CARDS-ONLY here — NO
 *    "Top 5 / All creators" view toggle, because the fuller windowed list
 *    below IS the all-creators view for this page.
 *  - The "Top members" list keeps its 7d/30d/all WINDOW control and renders
 *    the shared medal-badge rows (gold/silver/bronze on 1/2/3).
 *  - Clicking a row (or hero card) opens the MEMBER'S DETAIL PAGE
 *    (/community/creators/[id]) — the primary, non-destructive action. This
 *    INVERTS the old pin (row click === start a View-as session), which made
 *    the detail page unreachable from every community ranking while the brand
 *    ranking navigated to its equivalent page.
 *  - The explicit per-row / per-card "View as" control STARTS the read-only
 *    session (POST /api/community/impersonate/[id] → redirect). Both
 *    affordances exist on BOTH sides now.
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

const toastError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ error: toastError, success: vi.fn() }),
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

import CommunityLeaderboardPage from "@/app/community/leaderboard/page";

function lbEntry(i: number) {
  return {
    rank: i,
    creatorId: `m${i}`,
    name: `Member ${i}`,
    image: null,
    totalViews: (8 - i) * 250_000,
    videoCount: i,
    accounts: [],
  };
}

/** fetch stub: leaderboard GETs (hero + windowed list) + impersonate POST. */
function stubFetch(entries = Array.from({ length: 7 }, (_, i) => lbEntry(i + 1))) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (typeof url === "string" && url.includes("/api/community/impersonate/")) {
      expect(init?.method).toBe("POST");
      return {
        ok: true,
        json: async () => ({ redirect: "/dashboard" }),
      };
    }
    return { ok: true, json: async () => entries };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("CommunityLeaderboardPage · hero cards stay cards-only", () => {
  it("renders the hero top-5 cards WITHOUT the Top 5 / All creators toggle", async () => {
    stubFetch();
    render(<CommunityLeaderboardPage />);
    await waitFor(() =>
      expect(screen.getAllByTestId("top5-card")).toHaveLength(5),
    );
    // No view toggle here — the windowed list below IS the all-creators view.
    expect(screen.queryByRole("button", { name: "Top 5" })).toBeNull();
    expect(screen.queryByRole("button", { name: "All creators" })).toBeNull();
    // The metric toggle is still offered on the cards.
    expect(
      screen.getByRole("button", { name: "Most Videos" }),
    ).toBeInTheDocument();
  });
});

describe("CommunityLeaderboardPage · Top members list", () => {
  it("keeps the 7d/30d/all window control and renders medal-badge rows", async () => {
    stubFetch();
    render(<CommunityLeaderboardPage />);
    await waitFor(() =>
      expect(screen.getAllByTestId("lb-row")).toHaveLength(7),
    );

    // Window control intact.
    // Now the shared `ui/Tabs` segmented control → `role="tab"`, not a bare
    // button. Same three options, same labels.
    expect(screen.getByRole("tab", { name: "7 days" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "30 days" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "All time" })).toBeInTheDocument();

    // Medal treatment on the full list.
    const badges = screen.getAllByTestId("lb-rank-badge");
    expect(badges[0].getAttribute("data-medal")).toBe("gold");
    expect(badges[1].getAttribute("data-medal")).toBe("silver");
    expect(badges[2].getAttribute("data-medal")).toBe("bronze");
    expect(badges[3].getAttribute("data-medal")).toBeNull();
  });

  it("a row click opens the MEMBER'S DETAIL PAGE (not a View-as session)", async () => {
    const fetchMock = stubFetch();
    render(<CommunityLeaderboardPage />);
    await waitFor(() =>
      expect(screen.getAllByTestId("lb-row")).toHaveLength(7),
    );

    const row2 = screen.getAllByTestId("lb-row")[1];
    fireEvent.click(within(row2).getByText("Member 2"));

    expect(push).toHaveBeenCalledWith("/community/creators/m2");
    // The primary click must NOT mint an impersonation session.
    expect(
      fetchMock.mock.calls.filter((c) =>
        String(c[0]).includes("/api/community/impersonate/"),
      ),
    ).toHaveLength(0);
  });

  it("the row's explicit 'View as' control starts the read-only session and navigates to the redirect", async () => {
    const fetchMock = stubFetch();
    render(<CommunityLeaderboardPage />);
    await waitFor(() =>
      expect(screen.getAllByTestId("lb-row")).toHaveLength(7),
    );

    // Row 2's View-as sits BESIDE the row button (never nested inside it).
    const viewAs = screen.getAllByRole("button", { name: /^View as / })[1];
    expect(viewAs).toHaveAccessibleName("View as Member 2");
    fireEvent.click(viewAs);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/community/impersonate/m2",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    await waitFor(() => expect(push).toHaveBeenCalledWith("/dashboard"));
  });
});

describe("CommunityLeaderboardPage · hero cards carry the same pair of affordances", () => {
  it("a hero card click opens the detail page; its View-as control starts the session", async () => {
    const fetchMock = stubFetch();
    render(<CommunityLeaderboardPage />);
    await waitFor(() =>
      expect(screen.getAllByTestId("top5-card")).toHaveLength(5),
    );

    fireEvent.click(screen.getAllByTestId("top5-card")[0]);
    expect(push).toHaveBeenCalledWith("/community/creators/m1");

    // The FIRST "View as" in DOM order belongs to the hero card of Member 1.
    fireEvent.click(
      screen.getAllByRole("button", { name: "View as Member 1" })[0],
    );
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/community/impersonate/m1",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });
});
