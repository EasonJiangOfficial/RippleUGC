// @vitest-environment jsdom
/**
 * Component tests for the shared top-5 card leaderboard
 * (`components/leaderboard/TopFiveLeaderboard.tsx`). Covers:
 *   - top-5 cap: a 10-row payload renders exactly FIVE cards, views-ranked.
 *   - rank styling hooks: #1 carries the crown + gold treatment; #3 the warm
 *     chip; data-rank attributes drive the assertions.
 *   - "Most Videos" toggle re-sorts CLIENT-side (no refetch): a row outside
 *     the views top-5 surfaces when it leads on videos.
 *   - per-platform @handles render; rows without handles render none.
 *   - empty roster → empty state; short roster (3) → 3 cards.
 *   - money-free: no "$" anywhere in the rendered card DOM.
 *   - `onSelect` fires with the card's creatorId.
 *
 * framer-motion (via GlassCard) is mocked; the real component logic runs.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import {
  TopFiveLeaderboard,
  type TopFiveLeaderboardEntry,
} from "@/components/leaderboard/TopFiveLeaderboard";

// framer-motion → plain elements (GlassCard wraps children in motion.div).
vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, whileTap, ...rest } = props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

/** One money-free entry; views default to a rank-decreasing ladder. */
function entry(
  i: number,
  overrides: Partial<TopFiveLeaderboardEntry> = {},
): TopFiveLeaderboardEntry {
  return {
    creatorId: `c${i}`,
    name: `Creator ${i}`,
    image: null,
    totalViews: (11 - i) * 1_000_000, // c1 = 10M … c10 = 1M
    videoCount: i, // c10 leads on videos
    accounts: [],
    ...overrides,
  };
}

const TEN = Array.from({ length: 10 }, (_, i) => entry(i + 1));

function cards() {
  return screen.getAllByTestId("top5-card");
}

describe("TopFiveLeaderboard · top-5 cap + ranking", () => {
  it("renders exactly FIVE cards from a 10-row payload, views-ranked", () => {
    render(<TopFiveLeaderboard entries={TEN} />);
    const rendered = cards();
    expect(rendered).toHaveLength(5);
    // Views desc: Creator 1 (10M) first, Creator 5 fifth; Creator 6+ hidden.
    expect(within(rendered[0]).getByText("Creator 1")).toBeTruthy();
    expect(within(rendered[4]).getByText("Creator 5")).toBeTruthy();
    expect(screen.queryByText("Creator 6")).toBeNull();
    // Big metric formats compact ("10.0M") with a "views" label.
    expect(within(rendered[0]).getByText("10.0M")).toBeTruthy();
    expect(within(rendered[0]).getByText("views")).toBeTruthy();
  });

  it("renders the header title + trophy", () => {
    render(<TopFiveLeaderboard entries={TEN} />);
    expect(screen.getByText("All-Time Leaderboard")).toBeTruthy();
    expect(screen.getByRole("img", { name: "trophy" })).toBeTruthy();
  });

  it("a short roster (3) renders 3 cards without crashing", () => {
    render(<TopFiveLeaderboard entries={TEN.slice(0, 3)} />);
    expect(cards()).toHaveLength(3);
  });

  it("an empty roster renders the empty state, no cards", () => {
    render(<TopFiveLeaderboard entries={[]} />);
    expect(screen.queryAllByTestId("top5-card")).toHaveLength(0);
    expect(screen.getByText("No leaderboard activity yet")).toBeTruthy();
  });
});

describe("TopFiveLeaderboard · rank styling hooks", () => {
  it("#1 carries the crown + gold treatment; others do not", () => {
    render(<TopFiveLeaderboard entries={TEN} />);
    const first = cards()[0];
    expect(first.getAttribute("data-rank")).toBe("1");
    expect(within(first).getByTestId("top5-crown")).toBeTruthy();
    expect(first.className).toContain("border-amber-400");
    expect(screen.getAllByTestId("top5-crown")).toHaveLength(1);
  });

  it("#3 shows the warm/orange chip tint; #2 stays neutral", () => {
    render(<TopFiveLeaderboard entries={TEN} />);
    const chips = screen.getAllByTestId("top5-rank-chip");
    expect(chips[2].textContent).toBe("3");
    expect(chips[2].className).toContain("orange");
    expect(chips[1].className).not.toContain("orange");
    expect(chips[1].className).not.toContain("amber");
  });
});

describe("TopFiveLeaderboard · Most Views / Most Videos toggle", () => {
  it("re-sorts client-side: a videos-leader OUTSIDE the views top-5 surfaces", () => {
    render(<TopFiveLeaderboard entries={TEN} />);
    // Views sort hides Creator 10 (1M views) …
    expect(screen.queryByText("Creator 10")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Most Videos" }));

    // … but it leads on videos (10), so it tops the re-sorted cards, showing
    // the VIDEO metric ("10" + "videos" label).
    const rendered = cards();
    expect(within(rendered[0]).getByText("Creator 10")).toBeTruthy();
    expect(rendered[0].getAttribute("data-rank")).toBe("1");
    expect(within(rendered[0]).getByText("10")).toBeTruthy();
    expect(within(rendered[0]).getByText("videos")).toBeTruthy();
    expect(screen.queryByText("Creator 1")).toBeNull(); // views-king drops out
    expect(
      screen
        .getByRole("button", { name: "Most Videos" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("toggling back to Most Views restores the views ranking", () => {
    render(<TopFiveLeaderboard entries={TEN} />);
    fireEvent.click(screen.getByRole("button", { name: "Most Videos" }));
    fireEvent.click(screen.getByRole("button", { name: "Most Views" }));
    expect(within(cards()[0]).getByText("Creator 1")).toBeTruthy();
  });
});

describe("TopFiveLeaderboard · handles + money-freedom + selection", () => {
  it("renders per-platform @handles on cards that carry accounts", () => {
    const rows = [
      entry(1, {
        accounts: [
          { platform: "INSTAGRAM", username: "alice.ig" },
          { platform: "TIKTOK", username: "alice.tt" },
        ],
      }),
      entry(2),
    ];
    render(<TopFiveLeaderboard entries={rows} />);
    expect(screen.getByText("@alice.ig")).toBeTruthy();
    expect(screen.getByText("@alice.tt")).toBeTruthy();
    // Creator 2 has no handles — exactly the two chips above render.
    expect(screen.getAllByText(/^@/)).toHaveLength(2);
  });

  it("tolerates rows without an accounts key (optional field)", () => {
    const { accounts: _drop, ...bare } = entry(1);
    render(<TopFiveLeaderboard entries={[bare]} />);
    expect(cards()).toHaveLength(1);
  });

  it("renders NO money anywhere on the cards", () => {
    const { container } = render(<TopFiveLeaderboard entries={TEN} />);
    expect(container.textContent).not.toContain("$");
    expect(container.textContent?.toLowerCase()).not.toContain("earn");
  });

  it("fires onSelect with the clicked card's creatorId", () => {
    const onSelect = vi.fn();
    render(<TopFiveLeaderboard entries={TEN} onSelect={onSelect} />);
    fireEvent.click(cards()[1]);
    expect(onSelect).toHaveBeenCalledWith("c2");
  });

  it("renders skeletons (no cards) while loading", () => {
    render(<TopFiveLeaderboard entries={[]} isLoading />);
    expect(screen.queryAllByTestId("top5-card")).toHaveLength(0);
    expect(screen.queryByText("No leaderboard activity yet")).toBeNull();
  });
});
