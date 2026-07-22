// @vitest-environment jsdom
/**
 * Component smoke tests for the CREATOR-FACING community leaderboard UI
 * (`MemberLeaderboardClient`). Covers:
 *   - fetches the member-guarded API and renders the ranked list (views-desc).
 *   - the viewer's row is highlighted with a "You" badge + their rank shown.
 *   - tapping a member expands their video grid + metric breakdown.
 *   - a 403 (non-member) renders the access-denied state.
 *   - NO money/earnings/payout text leaks into the rendered DOM.
 *
 * `fetch` and framer-motion are mocked; the real component logic runs.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemberLeaderboardClient } from "@/app/community-view/[communityId]/MemberLeaderboardClient";
import type { MemberViewResponse } from "@/lib/community/member-view/types";
import type { MemberDashboardData } from "@/lib/community/member-view/dashboard-types";
import type { BrandThemeColors } from "@/lib/brand-theme";

// framer-motion → plain elements (AnimatePresence renders children, motion.* are divs).
vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const {
        initial,
        animate,
        exit,
        transition,
        whileTap,
        ...rest
      } = props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

// The lazy `next/dynamic` chart bundle pulls recharts (heavy, jsdom-unfriendly).
// Stub it to a marker so the page logic (hero KPIs, leaderboard, wiring) is what
// we test — the chart components have their own coverage. The stub still proves
// the money-free dashboard data is threaded to the charts.
vi.mock("next/dynamic", () => ({
  default: () => {
    const React = require("react");
    const Stub = (props: {
      trends?: unknown;
      window?: string;
      onWindowChange?: (w: string) => void;
    }) =>
      React.createElement(
        "div",
        { "data-testid": "member-dashboard-charts" },
        props.trends ? "charts" : "",
        // Surface the window toggle so the parent's refetch (and its
        // error-handling on a failed toggle) can be exercised from a test. Each
        // click flips to the OTHER window so every click is a REAL window
        // change (the parent only refetches when `window` actually changes).
        React.createElement(
          "button",
          {
            "data-testid": "toggle-window",
            onClick: () =>
              props.onWindowChange?.(props.window === "30d" ? "90d" : "30d"),
          },
          "toggle window",
        ),
      );
    return Stub;
  },
}));

const VIEWER = "viewer";
const A = "creator-a";
const B = "creator-b";

/** A fully-shaped MONEY-FREE dashboard bundle (no earnings field anywhere). */
function sampleDashboard(): MemberDashboardData {
  return {
    window: "30d",
    hero: {
      totalMembers: 3,
      totalVideos: 4,
      totalViews: 16000,
      deltas: {
        members: { current: 1, previous: 0, deltaPct: null, direction: "up" },
        videos: { current: 4, previous: 2, deltaPct: 100, direction: "up" },
        views: { current: 16000, previous: 8000, deltaPct: 100, direction: "up" },
      },
    },
    trends: {
      window: "30d",
      viewsByPlatform: [
        {
          date: "2026-01-01",
          INSTAGRAM: 6000,
          TIKTOK: 4000,
          YOUTUBE: 0,
          FACEBOOK: 0,
          total: 10000,
        },
      ],
      cadence: [{ date: "2026-01-01", posts: 2 }],
      newMembers: [{ date: "2026-01-01", joined: 1, cumulative: 3 }],
    },
    creators: {
      activity: { activeWindowDays: 30, active: 2, dormant: 1, total: 3 },
      engagement: [
        { creatorId: "creator-a", name: "Alice", image: null, views: 10000, interactions: 800, rate: 0.08 },
      ],
      momentum: [
        {
          creatorId: "creator-a",
          name: "Alice",
          image: null,
          recentViews: 10000,
          priorViews: 0,
          delta: 10000,
          deltaPct: null,
          direction: "up",
        },
      ],
      avgViews: [
        { creatorId: "creator-a", name: "Alice", image: null, totalViews: 10000, videoCount: 2, avgViews: 5000 },
      ],
    },
    content: {
      topVideos: [
        {
          postId: "row-a1",
          platformPostId: "a1",
          platform: "INSTAGRAM",
          thumbnailUrl: "https://t/a1.jpg",
          permalinkUrl: null,
          caption: "A1",
          views: 6000,
          likes: 400,
          comments: 80,
          creatorId: "creator-a",
          creatorName: "Alice",
          username: "alice_ig",
          creatorEmail: null,
          postedAt: "2026-01-08T00:00:00.000Z",
        },
      ],
      platformViews: [
        { platform: "INSTAGRAM", views: 11000, videos: 2, pct: 69 },
        { platform: "TIKTOK", views: 5000, videos: 2, pct: 31 },
        { platform: "YOUTUBE", views: 0, videos: 0, pct: 0 },
      ],
      // ContentData requires the posted-video COUNT slice + de-duped total
      // (added by the brand/community content-enrichment work). The member
      // dashboard ignores these tiles, but the fixture must still satisfy the
      // type — mirror the platformViews video counts above.
      platformVideos: [
        { platform: "INSTAGRAM", videos: 2, pct: 50 },
        { platform: "TIKTOK", videos: 2, pct: 50 },
        { platform: "YOUTUBE", videos: 0, pct: 0 },
      ],
      totalVideosDeduped: 4,
      viewDistribution: [
        { label: "1K–10K", min: 1000, max: 10000, count: 3 },
      ],
    },
  };
}

function sampleResponse(
  theme: BrandThemeColors | null = null,
): MemberViewResponse {
  return {
    communityName: "The Pod",
    communityLogo: null,
    theme,
    totalMembers: 3,
    totalVideos: 4,
    totalViews: 16000,
    viewerRank: 2,
    dashboard: sampleDashboard(),
    leaderboard: [
      {
        rank: 1,
        creatorId: A,
        name: "Alice",
        image: null,
        platforms: ["INSTAGRAM", "TIKTOK"],
        totalViews: 10000,
        videoCount: 2,
        avgViews: 5000,
        postsPerWeek: 2,
        engagementRate: 0.08,
        followers: 50000,
        isViewer: false,
        videos: [
          {
            id: "a1",
            platform: "INSTAGRAM",
            thumbnailUrl: "https://t/a1.jpg",
            caption: "A1",
            views: 6000,
            likes: 400,
            comments: 80,
            engagementRate: 0.08,
            postedAt: "2026-01-08T00:00:00.000Z",
          },
        ],
      },
      {
        rank: 2,
        creatorId: VIEWER,
        name: "Me",
        image: null,
        platforms: ["INSTAGRAM"],
        totalViews: 5000,
        videoCount: 1,
        avgViews: 5000,
        postsPerWeek: 0,
        engagementRate: 0.03,
        followers: 12000,
        isViewer: true,
        videos: [
          {
            id: "v1",
            platform: "INSTAGRAM",
            thumbnailUrl: null,
            caption: "V1",
            views: 5000,
            likes: 100,
            comments: 50,
            engagementRate: 0.03,
            postedAt: "2026-01-05T00:00:00.000Z",
          },
        ],
      },
      {
        rank: 3,
        creatorId: B,
        name: "Bob",
        image: null,
        platforms: ["TIKTOK"],
        totalViews: 1000,
        videoCount: 1,
        avgViews: 1000,
        postsPerWeek: 0,
        engagementRate: 0.015,
        followers: 800,
        isViewer: false,
        videos: [],
      },
    ],
  };
}

function mockFetchOk(body: MemberViewResponse) {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve(body),
      } as Response),
    ),
  );
}

function mockFetchError(status: number, error: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve({
        ok: false,
        status,
        json: () => Promise.resolve({ error }),
      } as Response),
    ),
  );
}

/**
 * First call resolves OK with `body`; every subsequent call (e.g. a window
 * toggle refetch) rejects with `status`/`error`. Models "good first load, then
 * a failed window toggle".
 */
function mockFetchOkThenError(
  body: MemberViewResponse,
  status: number,
  error: string,
) {
  const f = vi.fn();
  f.mockResolvedValueOnce({
    ok: true,
    json: () => Promise.resolve(body),
  } as Response).mockResolvedValue({
    ok: false,
    status,
    json: () => Promise.resolve({ error }),
  } as Response);
  vi.stubGlobal("fetch", f);
  return f;
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("MemberLeaderboardClient", () => {
  it("fetches the member-guarded endpoint with the communityId", async () => {
    const f = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve(sampleResponse()),
      } as Response),
    );
    vi.stubGlobal("fetch", f);

    render(<MemberLeaderboardClient communityId="community-1" />);
    await waitFor(() => expect(f).toHaveBeenCalled());
    // The window is threaded into the query so the dashboard trend band scopes
    // to the selected range (defaults to 30d on first load).
    expect(f).toHaveBeenCalledWith(
      "/api/community/community-1/members-view?window=30d",
    );
  });

  it("renders the money-free hero KPI row (Members · Videos · Views, NO Earnings)", async () => {
    mockFetchOk(sampleResponse());
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() => expect(screen.getByText("The Pod")).toBeTruthy());
    // The three money-free hero KPI labels render; there is NO "Earnings" card.
    expect(screen.getAllByText(/^Members$/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/^Videos$/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/^Views$/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/^Earnings$/i)).toBeNull();
  });

  it("threads the money-free dashboard bundle into the chart bands", async () => {
    mockFetchOk(sampleResponse());
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() =>
      expect(screen.getByTestId("member-dashboard-charts")).toBeTruthy(),
    );
    // The stub renders "charts" only when it actually received the trends prop
    // (it also renders a window-toggle button, hence `toContain` not `toBe`).
    expect(
      screen.getByTestId("member-dashboard-charts").textContent,
    ).toContain("charts");
  });

  it("renders the leaderboard ranked by views with the community name", async () => {
    mockFetchOk(sampleResponse());
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() => expect(screen.getByText("The Pod")).toBeTruthy());
    expect(screen.getByText("Alice")).toBeTruthy();
    expect(screen.getByText("Bob")).toBeTruthy();
    // The leaderboard header announces the view-ranked ordering.
    expect(screen.getByText(/ranked by views/i)).toBeTruthy();
  });

  it("highlights the viewer's row with a 'You' badge and shows their rank", async () => {
    mockFetchOk(sampleResponse());
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() => expect(screen.getByText("Me")).toBeTruthy());
    // Exactly one "You" badge.
    expect(screen.getAllByText("You")).toHaveLength(1);
    // Header summary surfaces the viewer's rank (#2 of 3).
    expect(screen.getByText(/#2/)).toBeTruthy();
  });

  it("expands a member to reveal their videos + metric breakdown", async () => {
    mockFetchOk(sampleResponse());
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() => expect(screen.getByText("Alice")).toBeTruthy());

    // Click Alice's row (find the button containing her name).
    const aliceName = screen.getByText("Alice");
    const aliceButton = aliceName.closest("button");
    expect(aliceButton).toBeTruthy();
    fireEvent.click(aliceButton!);

    // The metric breakdown labels appear once expanded.
    await waitFor(() => {
      expect(screen.getAllByText(/Engagement/i).length).toBeGreaterThan(0);
      expect(screen.getAllByText(/Followers/i).length).toBeGreaterThan(0);
      expect(screen.getAllByText(/Cadence/i).length).toBeGreaterThan(0);
    });
  });

  it("renders the FULL-SCREEN access-denied state on an INITIAL-load 403", async () => {
    mockFetchError(403, "You are not a member of this community");
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() =>
      expect(
        screen.getByText(/not a member of this community/i),
      ).toBeTruthy(),
    );
    // Initial-load failure → full-screen: no leaderboard, no dashboard, and the
    // access-denied helper copy is shown (only the full-screen block renders it).
    expect(screen.queryByText(/ranked by views/i)).toBeNull();
    expect(
      screen.getByText(/only view communities you belong to/i),
    ).toBeTruthy();
    expect(screen.queryByTestId("member-dashboard-charts")).toBeNull();
  });

  it("KEEPS the dashboard + shows an INLINE error when a window toggle FAILS", async () => {
    // Good first load, then the 90d toggle refetch fails.
    mockFetchOkThenError(sampleResponse(), 500, "Trend refetch failed");
    render(<MemberLeaderboardClient communityId="community-1" />);

    // First load succeeded: the dashboard + leaderboard are on screen.
    await waitFor(() => expect(screen.getByText("The Pod")).toBeTruthy());
    expect(screen.getByText("Alice")).toBeTruthy();
    expect(screen.getByTestId("member-dashboard-charts")).toBeTruthy();

    // Toggle the window → triggers the failing refetch.
    fireEvent.click(screen.getByTestId("toggle-window"));

    // The inline window-toggle error appears...
    await waitFor(() =>
      expect(screen.getByText(/couldn’t update the trend window/i)).toBeTruthy(),
    );
    // ...but the dashboard and leaderboard STAY (good data not wiped)...
    expect(screen.getByText("The Pod")).toBeTruthy();
    expect(screen.getByText("Alice")).toBeTruthy();
    expect(screen.getByTestId("member-dashboard-charts")).toBeTruthy();
    // ...and it is NOT the full-screen error (that copy never renders here).
    expect(
      screen.queryByText(/only view communities you belong to/i),
    ).toBeNull();
  });

  it("clears the inline window-toggle error once a later toggle SUCCEEDS", async () => {
    // OK first load, fail the next toggle, succeed the one after.
    const f = vi.fn();
    f.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(sampleResponse()),
    } as Response)
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: () => Promise.resolve({ error: "Trend refetch failed" }),
      } as Response)
      .mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(sampleResponse()),
      } as Response);
    vi.stubGlobal("fetch", f);

    render(<MemberLeaderboardClient communityId="community-1" />);
    await waitFor(() => expect(screen.getByText("The Pod")).toBeTruthy());

    // First toggle (30d → 90d) FAILS → inline error.
    fireEvent.click(screen.getByTestId("toggle-window"));
    await waitFor(() =>
      expect(screen.getByText(/couldn’t update the trend window/i)).toBeTruthy(),
    );

    // Second toggle (90d → 30d) is a REAL window change → fresh refetch that
    // SUCCEEDS → the inline error must clear (setError(null) at fetch start).
    fireEvent.click(screen.getByTestId("toggle-window"));
    await waitFor(() =>
      expect(
        screen.queryByText(/couldn’t update the trend window/i),
      ).toBeNull(),
    );
    expect(screen.getByText("The Pod")).toBeTruthy();
  });

  it("re-arms the one-time viewer auto-expand AND clears a stale selection when communityId changes", async () => {
    // Same payload for both communities — the point is the auto-expand/selection
    // RESET on navigation, not differing data.
    mockFetchOk(sampleResponse());

    const { rerender } = render(
      <MemberLeaderboardClient communityId="community-1" />,
    );

    // Helper: the row button is the element with aria-expanded that contains
    // the creator's name.
    const rowButton = (name: string): HTMLElement => {
      const btn = screen.getByText(name).closest("button");
      expect(btn).toBeTruthy();
      return btn!;
    };

    // First community: the viewer's OWN row ("Me") auto-expands once on load.
    await waitFor(() =>
      expect(rowButton("Me").getAttribute("aria-expanded")).toBe("true"),
    );
    expect(rowButton("Alice").getAttribute("aria-expanded")).toBe("false");

    // Viewer manually browses to a DIFFERENT row (Alice) — this selection is now
    // "stale" and must NOT survive navigating to another community.
    fireEvent.click(rowButton("Alice"));
    await waitFor(() =>
      expect(rowButton("Alice").getAttribute("aria-expanded")).toBe("true"),
    );
    expect(rowButton("Me").getAttribute("aria-expanded")).toBe("false");

    // Navigate to a DIFFERENT community (same mounted component, new prop).
    rerender(<MemberLeaderboardClient communityId="community-2" />);

    // The new community re-auto-expands the viewer's row...
    await waitFor(() =>
      expect(rowButton("Me").getAttribute("aria-expanded")).toBe("true"),
    );
    // ...and the prior manual selection (Alice) did NOT carry over.
    expect(rowButton("Alice").getAttribute("aria-expanded")).toBe("false");

    // And the new community's data WAS refetched with its own id.
    expect(fetch).toHaveBeenCalledWith(
      "/api/community/community-2/members-view?window=30d",
    );
  });

  it("applies the community's brand theme (CSS vars) while KEEPING the Ripple logo", async () => {
    mockFetchOk(sampleResponse({ primary: "#ff0066", background: "#101820" }));
    render(<MemberLeaderboardClient communityId="community-1" />);
    await waitFor(() => expect(screen.getByText("The Pod")).toBeTruthy());

    // The theme <style> mount is present with the community's colors…
    const style = document.querySelector("style[data-brand-theme]");
    expect(style).toBeTruthy();
    expect(style!.textContent).toContain("--color-primary: #ff0066");
    expect(style!.textContent).toContain("--background: #101820");
    // …with dark/light parity (same selectors as the brand-side login theming).
    expect(style!.textContent).toContain(".dark");
    expect(style!.textContent).toContain(".light");

    // NO brand-logo SWAP: the member view renders no brand logo element of its
    // own (the swap lives in Sidebar.tsx and is brand-session-gated).
    expect(screen.queryByAltText(/logo/i)).toBeNull();
    // It DOES keep the RIPPLE logo correct on the themed background: the CSS
    // emits data-logo-variant display rules so a dark brand bg in light mode
    // still shows the light wordmark (owner-reported fix) — it picks the right
    // Ripple variant, never substitutes a brand logo.
    expect(style!.textContent).toMatch(/data-logo-variant/);
  });

  it("renders the DEFAULT styling (no injected style) when the community has no theme", async () => {
    mockFetchOk(sampleResponse(null));
    render(<MemberLeaderboardClient communityId="community-1" />);
    await waitFor(() => expect(screen.getByText("The Pod")).toBeTruthy());

    expect(document.querySelector("style[data-brand-theme]")).toBeNull();
  });

  it("tolerates a payload MISSING the theme field (older/cached responses)", async () => {
    const legacy = sampleResponse() as unknown as Record<string, unknown>;
    delete legacy.theme;
    mockFetchOk(legacy as unknown as MemberViewResponse);
    render(<MemberLeaderboardClient communityId="community-1" />);
    await waitFor(() => expect(screen.getByText("The Pod")).toBeTruthy());

    expect(document.querySelector("style[data-brand-theme]")).toBeNull();
  });

  it("removes the theme on unmount — navigating away restores the Ripple default", async () => {
    mockFetchOk(sampleResponse({ primary: "#ff0066" }));
    const { unmount } = render(
      <MemberLeaderboardClient communityId="community-1" />,
    );
    await waitFor(() =>
      expect(document.querySelector("style[data-brand-theme]")).toBeTruthy(),
    );

    unmount();
    expect(document.querySelector("style[data-brand-theme]")).toBeNull();
  });

  it("never renders money/earnings/payout text in the DOM", async () => {
    mockFetchOk(sampleResponse());
    const { container } = render(
      <MemberLeaderboardClient communityId="community-1" />,
    );
    await waitFor(() => expect(screen.getByText("The Pod")).toBeTruthy());

    // Expand every member to surface all conditionally-rendered content.
    for (const name of ["Alice", "Me", "Bob"]) {
      const btn = screen.getByText(name).closest("button");
      if (btn) fireEvent.click(btn);
    }

    const text = (container.textContent ?? "").toLowerCase();
    for (const banned of [
      "earning",
      "earnings",
      "payout",
      "payment",
      "revenue",
      "$",
      "bonus",
      "balance",
    ]) {
      expect(text.includes(banned), `"${banned}" leaked into the UI`).toBe(
        false,
      );
    }
  });
});

// ─────────────── COMMUNITY-WIDE ANALYTICS VISIBILITY (owner flag) ──────────
describe("MemberLeaderboardClient — community analytics visibility", () => {
  it("hidden: drops the hero/bands/peer leaderboard but keeps the member's OWN rank + a neutral eyebrow", async () => {
    const hidden: MemberViewResponse = {
      ...sampleResponse(),
      totalVideos: 0,
      totalViews: 0,
      leaderboard: [],
      dashboard: null,
      communityAnalyticsHidden: true,
    };
    mockFetchOk(hidden);
    render(<MemberLeaderboardClient communityId="community-1" />);

    // The member's OWN standing is kept ("You're #2 of 3").
    await waitFor(() => expect(screen.getByText("Your standing")).toBeTruthy());
    expect(screen.getByText("#2")).toBeTruthy();
    expect(document.body.textContent).toContain("of 3");

    // Community-WIDE surfaces are gone.
    expect(screen.queryByText("Community analytics")).toBeNull();
    expect(screen.queryByText("Leaderboard, ranked by views")).toBeNull();
    expect(screen.queryByTestId("member-dashboard-charts")).toBeNull();
    // No hero KPI row (its "Views" label is absent) and no fallback stat cards.
    expect(screen.queryByText(/^Views$/i)).toBeNull();
    expect(screen.queryByText(/^Total Views$/i)).toBeNull();
  });

  it("shown (flag false): renders the analytics eyebrow, hero, and leaderboard as before", async () => {
    mockFetchOk({ ...sampleResponse(), communityAnalyticsHidden: false });
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() =>
      expect(screen.getByText("Community analytics")).toBeTruthy(),
    );
    expect(screen.getByText("Leaderboard, ranked by views")).toBeTruthy();
    expect(screen.queryByText("Your standing")).toBeNull();
  });

  it("shown (flag absent — legacy payload): analytics render (default preserved)", async () => {
    const legacy = sampleResponse();
    // Older payloads never carried the field.
    delete (legacy as { communityAnalyticsHidden?: boolean })
      .communityAnalyticsHidden;
    mockFetchOk(legacy);
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() =>
      expect(screen.getByText("Community analytics")).toBeTruthy(),
    );
    expect(screen.getByText("Leaderboard, ranked by views")).toBeTruthy();
  });
});
