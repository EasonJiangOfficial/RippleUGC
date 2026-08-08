// @vitest-environment jsdom
/**
 * Community windowed leaderboard list (`app/community/CommunityLeaderboard.tsx`)
 * — the fuller member list on /community/leaderboard, now rendering the SHARED
 * medal-badge ranked rows (`RankedCreatorRows`) so it matches the unified
 * dashboards' "All creators" view.
 *
 * Pinned:
 *  - Mounts with ONE all-time fetch (`?window=all`) against the supplied
 *    apiPath; the 7d/30d/all WINDOW control stays and refetches on change.
 *  - Rows carry the medal treatment: GOLD/SILVER/BRONZE chips on ranks 1/2/3
 *    only, plain numbers beyond; identity is the member AVATAR + name, with
 *    NO @handle list (owner, 2026-08).
 *  - Row click delegates to `onSelect(creatorId)` (the page starts "View as")
 *    — unchanged surface behavior.
 *  - Long windows collapse to 15 rows with the shared "Show more" expander.
 *  - Empty window → the existing empty state; payload stays money-free in the
 *    DOM.
 *
 * framer-motion (via GlassCard) is mocked; fetch is stubbed per test.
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
import type { CommunityLeaderboardEntry } from "@/lib/community/types";

// framer-motion → plain elements; passthroughs cached PER TAG so re-renders
// don't remount the subtree.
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

import { CommunityLeaderboard } from "@/app/community/CommunityLeaderboard";

/** One server-ranked, money-free entry (views desc by construction). */
function entry(
  rank: number,
  overrides: Partial<CommunityLeaderboardEntry> = {},
): CommunityLeaderboardEntry {
  return {
    rank,
    creatorId: `m${rank}`,
    name: `Member ${rank}`,
    image: null,
    totalViews: (50 - rank) * 10_000,
    videoCount: rank,
    accounts: [],
    ...overrides,
  };
}

function entriesOf(n: number): CommunityLeaderboardEntry[] {
  return Array.from({ length: n }, (_, i) => entry(i + 1));
}

/** Stub global fetch to answer the leaderboard endpoint with `payload`. */
function stubFetch(payload: CommunityLeaderboardEntry[]) {
  const fetchMock = vi.fn(async () => ({
    ok: true,
    json: async () => payload,
  }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("CommunityLeaderboard · fetch + window control", () => {
  it("mounts with ONE all-time fetch against the supplied apiPath", async () => {
    const fetchMock = stubFetch(entriesOf(3));
    render(<CommunityLeaderboard apiPath="/api/community/leaderboard" />);
    expect(await screen.findByText("Member 1")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/community/leaderboard?window=all",
    );
  });

  it("keeps the 7d / 30d / all window control and refetches on change", async () => {
    const fetchMock = stubFetch(entriesOf(2));
    render(<CommunityLeaderboard apiPath="/api/community/leaderboard" />);
    await screen.findByText("Member 1");

    // The window control is now the shared `ui/Tabs` segmented primitive, so
    // each option is a `role="tab"` rather than a bare button. Same behaviour,
    // same labels, same refetch — one canonical control instead of a fourth
    // hand-rolled tray.
    fireEvent.click(screen.getByRole("tab", { name: "7 days" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/community/leaderboard?window=7d",
      ),
    );

    fireEvent.click(screen.getByRole("tab", { name: "30 days" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/community/leaderboard?window=30d",
      ),
    );
  });

  it("renders the empty state when the window has no published videos", async () => {
    stubFetch([]);
    render(<CommunityLeaderboard apiPath="/api/community/leaderboard" />);
    // The bespoke centred-icon block was replaced by the shared
    // `ui/EmptyState` display surface; the assertion follows the copy, it is
    // not dropped.
    expect(await screen.findByText("Nothing published yet")).toBeInTheDocument();
    expect(
      screen.getByText(/No member published a video inside this window/),
    ).toBeInTheDocument();
    expect(screen.queryAllByTestId("lb-row")).toHaveLength(0);
  });
});

describe("CommunityLeaderboard · medal-badge rows", () => {
  it("gives ranks 1/2/3 gold/silver/bronze chips; plain numbers beyond", async () => {
    stubFetch(entriesOf(5));
    render(<CommunityLeaderboard apiPath="/api/community/leaderboard" />);
    await screen.findByText("Member 1");

    const badges = screen.getAllByTestId("lb-rank-badge");
    expect(badges).toHaveLength(5);
    expect(badges[0].getAttribute("data-medal")).toBe("gold");
    expect(badges[1].getAttribute("data-medal")).toBe("silver");
    expect(badges[2].getAttribute("data-medal")).toBe("bronze");
    expect(badges[3].getAttribute("data-medal")).toBeNull();
    expect(badges[3].textContent).toBe("4");
  });

  /**
   * INVERTED 2026-08 (was "renders @handles when the payload carries them").
   * The owner, correcting the first pass verbatim: "for the profile picture on
   * the leaderboard why did you remove the profile picture, I only wanted the
   * usernames removed." A member with several connected accounts stacked one
   * @handle line each under their name, so the shared rows dropped the handle
   * list and kept the AVATAR. The payload is unchanged — this list just
   * renders identity as avatar + name now.
   */
  it("renders the member AVATAR and NO @handles, and stays money-free", async () => {
    stubFetch([
      entry(1, {
        image: "https://cdn.example.invalid/winner.png",
        accounts: [{ platform: "TIKTOK", username: "winner.tt" }],
      }),
      entry(2),
    ]);
    const { container } = render(
      <CommunityLeaderboard apiPath="/api/community/leaderboard" />,
    );
    await screen.findByText("Member 1");
    // The profile picture renders (decorative — the name is right beside it).
    const avatar = container.querySelector<HTMLImageElement>(
      'img[src="https://cdn.example.invalid/winner.png"]',
    );
    expect(avatar).not.toBeNull();
    expect(avatar!.getAttribute("alt")).toBe("");
    // …and the @handle list does not.
    expect(screen.queryByText("@winner.tt")).toBeNull();
    expect(container.textContent).not.toContain("@");
    expect(container.textContent).not.toContain("$");
    expect(container.textContent?.toLowerCase()).not.toContain("earn");
  });

  it("row click delegates to onSelect with the member's creatorId", async () => {
    stubFetch(entriesOf(4));
    const onSelect = vi.fn();
    render(
      <CommunityLeaderboard
        apiPath="/api/community/leaderboard"
        onSelect={onSelect}
      />,
    );
    await screen.findByText("Member 1");

    const second = screen.getAllByTestId("lb-row")[1];
    fireEvent.click(within(second).getByText("Member 2"));
    expect(onSelect).toHaveBeenCalledWith("m2");
  });

  it("collapses past 15 rows with the shared Show more expander", async () => {
    stubFetch(entriesOf(20));
    render(<CommunityLeaderboard apiPath="/api/community/leaderboard" />);
    await screen.findByText("Member 1");

    expect(screen.getAllByTestId("lb-row")).toHaveLength(15);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getAllByTestId("lb-row")).toHaveLength(20);
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });
});
