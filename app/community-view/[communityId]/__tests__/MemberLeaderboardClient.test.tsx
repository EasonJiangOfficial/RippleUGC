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
import { ANALYTICS_MASTER_BLOCK_KEYS } from "@/lib/org/member-blocks";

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
    // NO `creators` band and NO `content.topVideos` — both are per-peer
    // analytics (named rows / named video cards) and the member payload no
    // longer carries them at all (owner, 2026-08-08). The types enforce it:
    // adding either key here would not compile.
    content: {
      platformViews: [
        { platform: "INSTAGRAM", views: 11000, videos: 2, pct: 69 },
        { platform: "TIKTOK", views: 5000, videos: 2, pct: 31 },
        { platform: "YOUTUBE", views: 0, videos: 0, pct: 0 },
      ],
      // ContentData requires the posted-video COUNT slice + de-duped total
      // (added by the brand/community content-enrichment work). Mirror the
      // platformViews video counts above.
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
    // The peer LEADERBOARD is BACK (owner, 2026-08-08, second instruction:
    // "there shouldnt just be a member list it should be the leaderboard").
    // VIEWS-RANKED, as the server sends it. Peers carry rank + the two headline
    // metrics and NOTHING else — no cadence, no followers, no engagement, no
    // videos, and above all NO MONEY: the shape has no earnings field to
    // populate, and adding one here would not compile.
    leaderboard: [
      {
        rank: 1,
        creatorId: A,
        name: "Alice",
        image: null,
        totalViews: 9000,
        videoCount: 2,
        isViewer: false,
      },
      {
        rank: 2,
        creatorId: VIEWER,
        name: "Me",
        image: null,
        totalViews: 5000,
        videoCount: 1,
        isViewer: true,
      },
      {
        rank: 3,
        creatorId: B,
        name: "Bob",
        image: null,
        totalViews: 2000,
        videoCount: 1,
        isViewer: false,
      },
    ],
    // The viewer's OWN row keeps its metrics.
    viewerStats: {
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

  it("renders the NAMES-ONLY member roster with the community name", async () => {
    mockFetchOk(sampleResponse());
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() => expect(screen.getByText("The Pod")).toBeTruthy());
    // Every member is listed…
    expect(screen.getByText("Alice")).toBeTruthy();
    expect(screen.getByText("Bob")).toBeTruthy();
    // …as RANKED rows, through the SHARED leaderboard component.
    expect(screen.getAllByTestId("lb-row")).toHaveLength(3);
    // RE-INVERTED (owner's second instruction the same day): this file
    // previously asserted a neutral "Members" heading and that the ranked
    // leaderboard header was GONE. The board is the point again, so the
    // heading names it — and the assertion flipped back with the product.
    expect(screen.getAllByText("Leaderboard").length).toBeGreaterThan(0);
    // The server's ranking is what renders, top-to-bottom.
    expect(
      screen.getAllByTestId("lb-row").map((r) => r.getAttribute("data-rank")),
    ).toEqual(["1", "2", "3"]);
  });

  it("flags the viewer's own roster entry with a 'You' badge and shows their rank", async () => {
    mockFetchOk(sampleResponse());
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() => expect(screen.getAllByText("Me").length).toBeGreaterThan(0));
    // Exactly one "You" badge (the viewer's roster entry).
    expect(screen.getAllByText("You")).toHaveLength(1);
    // Header summary surfaces the viewer's rank (#2 of 3).
    expect(screen.getByText(/#2/)).toBeTruthy();
  });

  /**
   * RE-INVERTED, twice now, and the history is the point.
   *
   * v1 "expands a member to reveal their videos + metric breakdown".
   * v2 (owner: remove the other members' analytics) → "NOT interactive and
   *    shows NO metrics", because the payload carried none.
   * v3 (owner: "there shouldnt just be a member list it should be the
   *    leaderboard") → a peer row shows its RANK and the two headline metrics
   *    again, because a creator on a brand campaign already sees exactly that.
   *
   * What did NOT come back, and is asserted here: the row is still not a
   * button and still has no expander, because the per-peer VIDEO DRILL-DOWN
   * and the deeper metrics (cadence / followers / engagement) are still
   * withheld at the SERVER. v2's real lesson survives — only the half the
   * owner reversed was reversed.
   */
  it("a peer's row shows rank + views/videos, but is NOT expandable and carries no deeper metrics", async () => {
    mockFetchOk(sampleResponse());
    const { container } = render(
      <MemberLeaderboardClient communityId="community-1" />,
    );

    await waitFor(() => expect(screen.getByText("Alice")).toBeTruthy());

    const aliceRow = screen.getByText("Alice").closest("[data-testid='lb-row']");
    expect(aliceRow).toBeTruthy();
    // Alice is #1 by views, and her headline metrics DO render now.
    expect(aliceRow!.getAttribute("data-rank")).toBe("1");
    expect(within(aliceRow as HTMLElement).getByText("9.0K")).toBeTruthy();
    expect(within(aliceRow as HTMLElement).getByText(/2 videos/)).toBeTruthy();
    // …but there is nothing to open: no button, no expander.
    expect(screen.getByText("Alice").closest("button")).toBeNull();
    expect(aliceRow!.querySelector("[aria-expanded]")).toBeNull();
    // And the WITHHELD peer numbers are still absent from the DOM entirely —
    // not hidden, ABSENT, because the server never sent them.
    const text = container.textContent ?? "";
    for (const withheld of ["50,000", "50.0K", "8.0%"]) {
      expect(
        text.includes(withheld),
        `withheld peer metric "${withheld}" rendered`,
      ).toBe(false);
    }
  });

  it("renders the viewer's OWN stats card (their metrics survive)", async () => {
    mockFetchOk(sampleResponse());
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() => expect(screen.getByText("Your stats")).toBeTruthy());
    // The metric breakdown for the VIEWER renders without any interaction.
    expect(screen.getAllByText(/Engagement/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Followers/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Cadence/i).length).toBeGreaterThan(0);
    // Their own follower count (12,000 → "12.0K") is shown.
    expect(screen.getByText("12.0K")).toBeTruthy();
  });

  it("renders NO stats card when the payload carries no viewerStats", async () => {
    mockFetchOk({ ...sampleResponse(), viewerStats: null });
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() => expect(screen.getByText("The Pod")).toBeTruthy());
    expect(screen.queryByText("Your stats")).toBeNull();
    // The board still renders (the guard can fail).
    expect(screen.getAllByTestId("lb-row")).toHaveLength(3);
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

  it("refetches for a NEW communityId and does not keep the prior community's payload", async () => {
    // REPLACED the old "re-arms the one-time viewer auto-expand AND clears a
    // stale selection" case: there is no per-row expansion left to re-arm (peer
    // rows carry no metrics to expand into). What still matters on navigation
    // is that the new community is fetched and the old payload is dropped.
    const f = vi.fn();
    f.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(sampleResponse()),
    } as Response).mockResolvedValue({
      ok: false,
      status: 403,
      json: () => Promise.resolve({ error: "You are not a member of this community" }),
    } as Response);
    vi.stubGlobal("fetch", f);

    const { rerender } = render(
      <MemberLeaderboardClient communityId="community-1" />,
    );
    await waitFor(() => expect(screen.getByText("The Pod")).toBeTruthy());

    // Navigate to a DIFFERENT community (same mounted component, new prop) that
    // the viewer may NOT see.
    rerender(<MemberLeaderboardClient communityId="community-2" />);

    // The new community's data WAS refetched with its own id…
    await waitFor(() =>
      expect(f).toHaveBeenCalledWith(
        "/api/community/community-2/members-view?window=30d",
      ),
    );
    // …and the prior community's roster/name is gone rather than lingering.
    await waitFor(() =>
      expect(screen.getByText(/not a member of this community/i)).toBeTruthy(),
    );
    expect(screen.queryByText("The Pod")).toBeNull();
    expect(screen.queryAllByTestId("lb-row")).toHaveLength(0);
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
    // …and with a dark block distinct from the light one, so the theme
    // toggle actually changes something on a branded page.
    expect(style!.textContent).toContain(":root.dark");
    expect(style!.textContent).not.toContain(":root, .light, .dark");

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

    // Everything the member can reach is rendered unconditionally now (the
    // viewer's stats card is always open; roster rows have nothing to open).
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
  it("hidden: drops the hero/bands/roster but keeps the member's OWN rank + a neutral eyebrow", async () => {
    const hidden: MemberViewResponse = {
      ...sampleResponse(),
      totalVideos: 0,
      totalViews: 0,
      leaderboard: [],
      viewerStats: null,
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
    expect(screen.queryAllByTestId("lb-row")).toHaveLength(0);
    expect(screen.queryByText("Your stats")).toBeNull();
    expect(screen.queryByTestId("member-dashboard-charts")).toBeNull();
    // No hero KPI row (its "Views" label is absent) and no fallback stat cards.
    expect(screen.queryByText(/^Views$/i)).toBeNull();
    expect(screen.queryByText(/^Total Views$/i)).toBeNull();
  });

  it("shown (flag false): renders the analytics eyebrow, hero, roster and own stats", async () => {
    mockFetchOk({ ...sampleResponse(), communityAnalyticsHidden: false });
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() =>
      expect(screen.getByText("Community analytics")).toBeTruthy(),
    );
    expect(screen.getAllByTestId("lb-row")).toHaveLength(3);
    expect(screen.getByText("Your stats")).toBeTruthy();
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
    expect(screen.getAllByTestId("lb-row")).toHaveLength(3);
  });

  /**
   * RE-INVERTED with the key rename. This used to assert that a cached payload
   * carrying the then-removed `leaderboard` key was IGNORED. `leaderboard` is
   * the real key again, so the stale shape a deploy can now serve is the
   * INTERIM one — `roster`, the identity-only list.
   *
   * The requirement is unchanged in spirit: a payload from the other side of a
   * deploy must degrade safely, never throw and never render a shape the
   * current code does not understand. An interim payload has no `leaderboard`,
   * so the board renders EMPTY (its empty state), and nothing from the stale
   * `roster` key is treated as leaderboard data.
   */
  it("degrades safely on an INTERIM payload that still carries the old `roster` key", async () => {
    const interim = {
      ...sampleResponse(),
      leaderboard: undefined,
      roster: [
        { creatorId: A, name: "Alice", image: null, isViewer: false },
        { creatorId: B, name: "Bob", image: null, isViewer: false },
      ],
    } as unknown as MemberViewResponse;
    mockFetchOk(interim);
    const { container } = render(
      <MemberLeaderboardClient communityId="community-1" />,
    );

    await waitFor(() => expect(screen.getByText("The Pod")).toBeTruthy());
    // No board rows at all — the current key is absent, and the stale one is
    // NOT silently reinterpreted as leaderboard entries.
    expect(screen.queryAllByTestId("lb-row")).toHaveLength(0);
    // The board's own empty state, not a crash and not a stale render. (Regex,
    // because this surface's empty copy is one sentence — "No members yet.
    // You're early." — rather than a title/description pair.)
    expect(screen.getByText(/No members yet/)).toBeTruthy();
    // The page still renders (no crash) and the viewer's own card survives.
    expect(screen.getByText("Your stats")).toBeTruthy();
    expect(container.textContent).toBeTruthy();
  });

});

// ───────── PER-BLOCK MEMBER VISIBILITY (owner, 2026-08-08) ────────────────
// "allow managers to turn off or on what blocks students see". The server has
// already WITHHELD the data by the time the client sees it — these tests feed
// the client the exact payloads the route produces and pin that the matching UI
// disappears, and (just as important) that ONE block off does not take the
// others with it. The security assertion lives on the payload, in
// app/api/community/[communityId]/members-view/__tests__/member-blocks.test.ts.
describe("MemberLeaderboardClient — per-block visibility", () => {
  /** The payload the route sends when exactly `keys` are hidden. */
  function withBlocksHidden(keys: string[]): MemberViewResponse {
    const base = sampleResponse();
    const dashboard = base.dashboard ? { ...base.dashboard } : null;
    if (dashboard) {
      if (keys.includes("hero")) delete dashboard.hero;
      if (keys.includes("trends")) delete dashboard.trends;
      if (keys.includes("content")) delete dashboard.content;
    }
    const bandsLeft =
      dashboard && (dashboard.hero || dashboard.trends || dashboard.content);
    return {
      ...base,
      totalVideos: keys.includes("hero") ? 0 : base.totalVideos,
      totalViews: keys.includes("hero") ? 0 : base.totalViews,
      leaderboard: keys.includes("leaderboard") ? [] : base.leaderboard,
      viewerStats: keys.includes("ownStats") ? null : base.viewerStats,
      dashboard: bandsLeft ? dashboard : null,
      communityAnalyticsHidden: false,
      hiddenBlocks: keys,
    };
  }

  it("hero OFF: no hero KPI row and NO fallback stat cards either", async () => {
    mockFetchOk(withBlocksHidden(["hero"]));
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() => expect(screen.getAllByTestId("lb-row").length).toBe(3));
    expect(screen.queryByText(/^Total Views$/i)).toBeNull();
    // The other blocks are untouched — this is per-block, not all-or-nothing.
    expect(screen.getByTestId("member-dashboard-charts")).toBeTruthy();
    expect(screen.getByText("Your stats")).toBeTruthy();
  });

  it("leaderboard OFF: no board and NO misleading 'No members yet' empty state", async () => {
    mockFetchOk(withBlocksHidden(["leaderboard"]));
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() => expect(screen.getByText("Your stats")).toBeTruthy());
    expect(screen.queryAllByTestId("lb-row")).toHaveLength(0);
    // The heading and the empty state are BOTH gone: an empty state would tell
    // the member the community has nobody in it, which is false.
    expect(screen.queryByText(/No members yet/)).toBeNull();
    expect(screen.queryByText("Leaderboard")).toBeNull();
    // The member's own standing survives.
    expect(screen.getByText("#2")).toBeTruthy();
  });

  it("standing OFF: the #N of M line goes, hero and board stay", async () => {
    mockFetchOk(withBlocksHidden(["standing"]));
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() => expect(screen.getAllByTestId("lb-row").length).toBe(3));
    expect(screen.queryByText("#2")).toBeNull();
    expect(screen.getByText("Your stats")).toBeTruthy();
    expect(screen.getByText("Leaderboard")).toBeTruthy();
  });

  it("ownStats OFF: the 'Your stats' card goes, the leaderboard stays", async () => {
    mockFetchOk(withBlocksHidden(["ownStats"]));
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() => expect(screen.getAllByTestId("lb-row").length).toBe(3));
    expect(screen.queryByText("Your stats")).toBeNull();
    expect(screen.getByText("#2")).toBeTruthy();
  });

  it("trends + content OFF: the whole chart bundle is not mounted", async () => {
    mockFetchOk(withBlocksHidden(["trends", "content"]));
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() => expect(screen.getAllByTestId("lb-row").length).toBe(3));
    expect(screen.queryByTestId("member-dashboard-charts")).toBeNull();
    // Hero + leaderboard + own stats survive.
    expect(screen.getByText("Your stats")).toBeTruthy();
  });

  it("the analytics eyebrow only flips when EVERY analytics block is off", async () => {
    mockFetchOk(withBlocksHidden(["hero"]));
    const { unmount } = render(
      <MemberLeaderboardClient communityId="community-1" />,
    );
    await waitFor(() =>
      expect(screen.getByText("Community analytics")).toBeTruthy(),
    );
    unmount();

    mockFetchOk(
      withBlocksHidden([...ANALYTICS_MASTER_BLOCK_KEYS]),
    );
    render(<MemberLeaderboardClient communityId="community-1" />);
    await waitFor(() => expect(screen.getByText("Your standing")).toBeTruthy());
  });

  it("a payload with NO hiddenBlocks key renders everything (legacy safety)", async () => {
    const legacy = sampleResponse();
    delete (legacy as { hiddenBlocks?: string[] }).hiddenBlocks;
    mockFetchOk(legacy);
    render(<MemberLeaderboardClient communityId="community-1" />);

    await waitFor(() => expect(screen.getAllByTestId("lb-row").length).toBe(3));
    expect(screen.getByText("Your stats")).toBeTruthy();
  });

  it("hiding blocks NEVER surfaces money (no toggle can)", async () => {
    for (const keys of [[], ["hero"], ["leaderboard"], ["ownStats"]]) {
      mockFetchOk(withBlocksHidden(keys));
      const { unmount } = render(
        <MemberLeaderboardClient communityId="community-1" />,
      );
      await waitFor(() => expect(screen.getByText("The Pod")).toBeTruthy());
      const text = (document.body.textContent ?? "").toLowerCase();
      for (const term of ["earning", "payout", "$"]) {
        expect(text.includes(term), `"${term}" leaked with ${keys}`).toBe(false);
      }
      unmount();
    }
  });
});
