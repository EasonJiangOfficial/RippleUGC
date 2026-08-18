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
 *    only, plain numbers beyond; the AVATAR renders (image, or an initial
 *    fallback) and NO @handle chip does — INVERTED 2026-08-08 after PR #1265
 *    removed the avatars when the owner had asked for the usernames to go
 *    ("I only wanted the usernames removed").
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

    fireEvent.click(screen.getByRole("button", { name: "7 days" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/community/leaderboard?window=7d",
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "30 days" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/community/leaderboard?window=30d",
      ),
    );
  });

  it("renders the empty state when the window has no published videos", async () => {
    stubFetch([]);
    render(<CommunityLeaderboard apiPath="/api/community/leaderboard" />);
    expect(
      await screen.findByText("No published videos in this window"),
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

  // INVERTED (was: "renders @handles when the payload carries them, and stays
  // money-free"). PR #1265 removed the AVATAR when the owner had asked for the
  // USERNAMES to go — "I only wanted the usernames removed". This windowed
  // list renders the shared `RankedCreatorRows`, so it inherits the corrected
  // contract: avatar + name, no @handle list. See
  // components/leaderboard/__tests__/avatar-not-handles.test.tsx.
  it("renders NO @handles even when the payload carries them, and stays money-free", async () => {
    stubFetch([
      entry(1, {
        accounts: [{ platform: "TIKTOK", username: "winner.tt" }],
      }),
      entry(2),
    ]);
    const { container } = render(
      <CommunityLeaderboard apiPath="/api/community/leaderboard" />,
    );
    expect(await screen.findByText("Member 1")).toBeInTheDocument();
    expect(screen.queryByText("@winner.tt")).toBeNull();
    expect(container.innerHTML).not.toContain("winner.tt");
    expect(container.textContent ?? "").not.toContain("@");
    expect(container.textContent).not.toContain("$");
    expect(container.textContent?.toLowerCase()).not.toContain("earn");
  });

  it("renders the AVATAR per row — the payload image, and an initial fallback when null", async () => {
    stubFetch([
      entry(1, { image: "https://cdn.example.invalid/m1.png" }),
      entry(2, { image: null }),
    ]);
    const { container } = render(
      <CommunityLeaderboard apiPath="/api/community/leaderboard" />,
    );
    await screen.findByText("Member 1");
    const imgs = Array.from(container.querySelectorAll("img"));
    expect(imgs).toHaveLength(1);
    expect(imgs[0]).toHaveAttribute(
      "src",
      "https://cdn.example.invalid/m1.png",
    );
    expect(imgs[0]).toHaveAttribute("alt", "Member 1");
    // Member 2 has no image → the initial circle stands in.
    const row2 = screen.getAllByTestId("lb-row")[1];
    const fallback = within(row2).getByText("M");
    expect(fallback.className).toContain("rounded-full");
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
