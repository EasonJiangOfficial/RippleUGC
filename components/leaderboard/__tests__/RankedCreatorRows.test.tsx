// @vitest-environment jsdom
/**
 * Regression coverage for `RankedCreatorRows`'s collapse-depth reset
 * (components/leaderboard/RankedCreatorRows.tsx).
 *
 * The reset used to key off `entries` ARRAY IDENTITY (`useEffect(..., [entries,
 * pageSize])`). Both callers hand this component a roster:
 *   - `CreatorLeaderboard` memoizes it (`useMemo` — stable unless the metric
 *     or source entries change).
 *   - `CommunityLeaderboard` does NOT — `setEntries(...)` on every fetch
 *     produces a brand-new array even when the payload is byte-identical to
 *     what's already rendered (e.g. a refetch with no actual roster change).
 *
 * Array-identity reset meant ANY parent re-render handing over a freshly
 * constructed `entries` array collapsed an already-expanded list back to
 * `pageSize` — including a refetch that changed nothing. The fix derives a
 * stable roster key from the ordered creatorId sequence and resets on THAT
 * (plus `pageSize`), not on reference identity.
 *
 * These tests render `RankedCreatorRows` directly (no GlassCard/framer-motion
 * dependency) and drive prop changes with RTL's synchronous `rerender` — no
 * fetch, no timers, no `waitFor`, so there is no CPU-load-dependent timing to
 * flake on.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import {
  RankedCreatorRows,
  RANKED_ROWS_PAGE_SIZE,
} from "@/components/leaderboard/RankedCreatorRows";
import type { CreatorLeaderboardEntry } from "@/components/leaderboard/shared";

function entry(rank: number): CreatorLeaderboardEntry {
  return {
    creatorId: `c${rank}`,
    name: `Creator ${rank}`,
    image: null,
    totalViews: (100 - rank) * 1_000,
    videoCount: rank,
  };
}

function roster(n: number): CreatorLeaderboardEntry[] {
  return Array.from({ length: n }, (_, i) => entry(i + 1));
}

function showMoreButton() {
  return screen.queryByRole("button", { name: "Show more" });
}

describe("RankedCreatorRows · collapse depth reset", () => {
  it("does NOT collapse an expanded list when a refetch hands back a new array with the SAME roster in the SAME order", () => {
    const onSelect = vi.fn();
    const first = roster(20);
    const { rerender } = render(
      <RankedCreatorRows entries={first} onSelect={onSelect} />,
    );

    expect(screen.getAllByTestId("lb-row")).toHaveLength(
      RANKED_ROWS_PAGE_SIZE,
    );
    fireEvent.click(showMoreButton()!);
    expect(screen.getAllByTestId("lb-row")).toHaveLength(20);
    expect(showMoreButton()).toBeNull();

    // A refetch that returns byte-identical content in a BRAND-NEW array
    // (same creatorIds, same order, new object references throughout —
    // exactly what `CommunityLeaderboard`'s `setEntries(Array.isArray(data)
    // ? data : [])` produces on every poll).
    const refetched = first.map((e) => ({ ...e }));
    rerender(<RankedCreatorRows entries={refetched} onSelect={onSelect} />);

    // TODAY this collapses back to 15 rows because `entries` is a new array
    // reference. It must NOT: the roster is unchanged.
    expect(screen.getAllByTestId("lb-row")).toHaveLength(20);
    expect(showMoreButton()).toBeNull();
  });

  it("DOES reset to pageSize when the roster genuinely changes (different creator ids), and the Show more button returns", () => {
    const first = roster(20);
    const { rerender } = render(<RankedCreatorRows entries={first} />);
    fireEvent.click(showMoreButton()!);
    expect(screen.getAllByTestId("lb-row")).toHaveLength(20);

    // A genuinely different roster — different creatorIds entirely.
    const differentRoster = roster(20).map((e) => ({
      ...e,
      creatorId: `x${e.creatorId}`,
    }));
    rerender(<RankedCreatorRows entries={differentRoster} />);

    expect(screen.getAllByTestId("lb-row")).toHaveLength(
      RANKED_ROWS_PAGE_SIZE,
    );
    expect(showMoreButton()).not.toBeNull();
  });

  it("DOES reset to pageSize on a metric re-sort (same ids, different order) — intended behavior, preserved", () => {
    const first = roster(20);
    const { rerender } = render(<RankedCreatorRows entries={first} />);
    fireEvent.click(showMoreButton()!);
    expect(screen.getAllByTestId("lb-row")).toHaveLength(20);

    // Same 20 creatorIds, reversed order — a metric re-sort.
    const reordered = [...first].reverse();
    rerender(<RankedCreatorRows entries={reordered} />);

    expect(screen.getAllByTestId("lb-row")).toHaveLength(
      RANKED_ROWS_PAGE_SIZE,
    );
    expect(showMoreButton()).not.toBeNull();
    // Confirm it actually re-sorted (first row is now the old last one).
    expect(screen.getAllByTestId("lb-row")[0]).toHaveAttribute(
      "data-rank",
      "1",
    );
  });

  it("renders every remaining row and no Show more when the roster shrinks below the current collapse depth", () => {
    const first = roster(20);
    const { rerender } = render(<RankedCreatorRows entries={first} />);
    fireEvent.click(showMoreButton()!);
    expect(screen.getAllByTestId("lb-row")).toHaveLength(20);

    // Roster shrinks to 5 (different ids too — still exercises the guard
    // regardless of key-vs-identity path).
    const shrunk = roster(5);
    rerender(<RankedCreatorRows entries={shrunk} />);

    expect(screen.getAllByTestId("lb-row")).toHaveLength(5);
    expect(showMoreButton()).toBeNull();
  });

  it("resets the collapse depth when pageSize changes", () => {
    const twelve = roster(12);
    const { rerender } = render(
      <RankedCreatorRows entries={twelve} pageSize={5} />,
    );
    expect(screen.getAllByTestId("lb-row")).toHaveLength(5);
    fireEvent.click(showMoreButton()!);
    expect(screen.getAllByTestId("lb-row")).toHaveLength(10);

    // Same roster, same order — only pageSize changes.
    rerender(<RankedCreatorRows entries={twelve} pageSize={3} />);
    expect(screen.getAllByTestId("lb-row")).toHaveLength(3);
    expect(showMoreButton()).not.toBeNull();
  });
});
