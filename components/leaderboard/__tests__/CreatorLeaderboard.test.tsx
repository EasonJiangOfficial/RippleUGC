// @vitest-environment jsdom
/**
 * Component tests for the unified creator leaderboard
 * (`components/leaderboard/CreatorLeaderboard.tsx` — formerly
 * TopFiveLeaderboard) and its shared all-creators rows
 * (`components/leaderboard/RankedCreatorRows.tsx`). Covers:
 *
 * CARD view (the original coverage, preserved):
 *   - top-5 cap: a 10-row payload renders exactly FIVE cards, views-ranked.
 *   - rank styling hooks: #1 carries the crown + gold treatment; #3 the warm
 *     chip; data-rank attributes drive the assertions.
 *   - "Most Videos" toggle re-sorts CLIENT-side (no refetch): a row outside
 *     the views top-5 surfaces when it leads on videos.
 *   - per-platform @handles render NOWHERE (INVERTED 2026-08-08 — see below);
 *     a payload carrying accounts must surface no chip at all.
 *   - empty roster → empty state; short roster (3) → 3 cards.
 *   - money-free: no "$" anywhere in the rendered card DOM.
 *   - `onSelect` fires with the card's creatorId.
 *
 * UNIFIED view toggle (`showAllCreatorsView`):
 *   - defaults to the Top-5 CARDS; the toggle only renders when opted in.
 *   - "All creators" swaps to ranked ROWS for the FULL roster (beyond 5).
 *   - GOLD / SILVER / BRONZE medal chips on ranks 1/2/3 ONLY; plain numbers
 *     beyond.
 *   - long rosters collapse to 15 rows with a "Show more" expander.
 *   - the metric toggle re-sorts the ROWS view too.
 *   - rows stay money- and email-free; row clicks fire `onSelect`.
 *
 * SECONDARY "View as" action (`onViewAs`, the brand↔community parity fix):
 *   - absent prop → no control at all (backwards compatible).
 *   - present → one control per CARD and per ROW, labeled per creator, firing
 *     `onViewAs` WITHOUT the primary `onSelect`, and never nested inside the
 *     card/row button.
 *
 * INVERSION NOTE (2026-08-08). PR #1265 read the owner's "on leaderboard can
 * you remove the visuals for the user names, looks hella ugly" as "remove the
 * avatars" and shipped that to production. The owner corrected it: "for the
 * profile picture on the leaderboard why did you remove the profile picture, I
 * only wanted the usernames removed." So the contract flipped: the AVATAR is
 * back on every surface, and the per-platform @handle LIST is what must never
 * render. The three @handle assertions in this file were INVERTED rather than
 * deleted, and the FACEBOOK-tint fall-through guard was RE-HOMED to
 * `__tests__/components/BrandTopCreators.component.test.tsx` (the surface that
 * still renders a tinted platform chip) so the bug it caught stays caught. The
 * positive avatar contract lives in
 * `components/leaderboard/__tests__/avatar-not-handles.test.tsx`.
 *
 * framer-motion (via GlassCard) is mocked; the real component logic runs.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import {
  CreatorLeaderboard,
  type CreatorLeaderboardEntry,
} from "@/components/leaderboard/CreatorLeaderboard";

// framer-motion → plain elements (GlassCard wraps children in motion.div).
// Passthroughs are cached PER TAG so re-renders don't remount the subtree.
vi.mock("framer-motion", () => {
  const React = require("react");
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

/** One money-free entry; views default to a rank-decreasing ladder. */
function entry(
  i: number,
  overrides: Partial<CreatorLeaderboardEntry> = {},
): CreatorLeaderboardEntry {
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

/** N entries with a views ladder where ci has (N+1-i)M views and i videos. */
function roster(n: number): CreatorLeaderboardEntry[] {
  return Array.from({ length: n }, (_, i) =>
    entry(i + 1, { totalViews: (n - i) * 1_000_000 }),
  );
}

function cards() {
  return screen.getAllByTestId("top5-card");
}

function rows() {
  return screen.getAllByTestId("lb-row");
}

function switchToAllCreators() {
  fireEvent.click(screen.getByRole("button", { name: "All creators" }));
}

describe("CreatorLeaderboard · top-5 cap + ranking", () => {
  it("renders exactly FIVE cards from a 10-row payload, views-ranked", () => {
    render(<CreatorLeaderboard entries={TEN} />);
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
    render(<CreatorLeaderboard entries={TEN} />);
    expect(screen.getByText("All-Time Leaderboard")).toBeTruthy();
    expect(screen.getByRole("img", { name: "trophy" })).toBeTruthy();
  });

  it("a short roster (3) renders 3 cards without crashing", () => {
    render(<CreatorLeaderboard entries={TEN.slice(0, 3)} />);
    expect(cards()).toHaveLength(3);
  });

  it("an empty roster renders the empty state, no cards", () => {
    render(<CreatorLeaderboard entries={[]} />);
    expect(screen.queryAllByTestId("top5-card")).toHaveLength(0);
    expect(screen.getByText("No leaderboard activity yet")).toBeTruthy();
  });
});

describe("CreatorLeaderboard · rank styling hooks", () => {
  it("#1 carries the crown + gold treatment; others do not", () => {
    render(<CreatorLeaderboard entries={TEN} />);
    const first = cards()[0];
    expect(first.getAttribute("data-rank")).toBe("1");
    expect(within(first).getByTestId("top5-crown")).toBeTruthy();
    expect(first.className).toContain("border-amber-400");
    expect(screen.getAllByTestId("top5-crown")).toHaveLength(1);
  });

  it("only #1 carries the gold 'top' chip; #2/#3 are neutral", () => {
    render(<CreatorLeaderboard entries={TEN} />);
    const chips = screen.getAllByTestId("top5-rank-chip");
    expect(chips[0].textContent).toBe("1");
    expect(chips[0].className).toContain("amber");
    // #2 and #3 neutralized — no off-palette orange, no amber "top" tint.
    expect(chips[2].textContent).toBe("3");
    expect(chips[2].className).not.toContain("orange");
    expect(chips[2].className).not.toContain("amber");
    expect(chips[1].className).not.toContain("orange");
    expect(chips[1].className).not.toContain("amber");
  });
});

describe("CreatorLeaderboard · Most Views / Most Videos toggle", () => {
  it("re-sorts client-side: a videos-leader OUTSIDE the views top-5 surfaces", () => {
    render(<CreatorLeaderboard entries={TEN} />);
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
    render(<CreatorLeaderboard entries={TEN} />);
    fireEvent.click(screen.getByRole("button", { name: "Most Videos" }));
    fireEvent.click(screen.getByRole("button", { name: "Most Views" }));
    expect(within(cards()[0]).getByText("Creator 1")).toBeTruthy();
  });
});

describe("CreatorLeaderboard · handles + money-freedom + selection", () => {
  // INVERTED (was: "renders per-platform @handles on cards that carry
  // accounts"). PR #1265 removed the AVATAR when the owner had asked for the
  // USERNAMES to go — "I only wanted the usernames removed". The @handle list
  // is now the thing that must NOT render; the avatar is back. See
  // components/leaderboard/__tests__/avatar-not-handles.test.tsx.
  it("renders NO @handle chips on cards, even when the payload carries accounts", () => {
    const rowsWithHandles = [
      entry(1, {
        accounts: [
          { platform: "INSTAGRAM", username: "alice.ig" },
          { platform: "TIKTOK", username: "alice.tt" },
        ],
      }),
      entry(2),
    ];
    const { container } = render(<CreatorLeaderboard entries={rowsWithHandles} />);
    expect(screen.queryByText("@alice.ig")).toBeNull();
    expect(screen.queryByText("@alice.tt")).toBeNull();
    expect(screen.queryAllByText(/^@/)).toHaveLength(0);
    // …and the usernames don't survive under any other guise (href, label).
    expect(container.innerHTML).not.toContain("alice.ig");
    expect(container.innerHTML).not.toContain("alice.tt");
    // Identity is still there: name (+ the restored avatar fallback initial).
    expect(screen.getByText("Creator 1")).toBeTruthy();
  });

  it("tolerates rows without an accounts key (optional field)", () => {
    const { accounts: _drop, ...bare } = entry(1);
    render(<CreatorLeaderboard entries={[bare]} />);
    expect(cards()).toHaveLength(1);
  });

  // INVERTED + RE-HOMED (was: "renders a FACEBOOK handle chip in FB blue (no
  // YouTube fall-through)"). The leaderboard renders no handle chip at all
  // now, so the FB-tint fall-through bug can no longer FAIL here — a guard
  // that cannot fail is worse than no guard. The tint assertion moved to the
  // surface that still renders a tinted platform chip: see
  // `__tests__/components/BrandTopCreators.component.test.tsx`
  // ("handle chip tints — re-homed from the leaderboard"), which pins
  // BrandTopCreatorsSection's `accountChipParts` FACEBOOK branch. What stays
  // HERE is the inverse: a FACEBOOK account must not surface any chip.
  it("renders NO chip for a FACEBOOK account (tint guard re-homed to BrandTopCreators)", () => {
    const rows = [
      entry(1, {
        accounts: [{ platform: "FACEBOOK", username: "alice.fb" }],
      }),
    ];
    const { container } = render(<CreatorLeaderboard entries={rows} />);
    expect(screen.queryByText("@alice.fb")).toBeNull();
    expect(container.innerHTML).not.toContain("alice.fb");
    expect(container.innerHTML).not.toContain("chart-facebook");
  });

  it("renders NO money anywhere on the cards", () => {
    const { container } = render(<CreatorLeaderboard entries={TEN} />);
    expect(container.textContent).not.toContain("$");
    expect(container.textContent?.toLowerCase()).not.toContain("earn");
  });

  it("fires onSelect with the clicked card's creatorId", () => {
    const onSelect = vi.fn();
    render(<CreatorLeaderboard entries={TEN} onSelect={onSelect} />);
    fireEvent.click(cards()[1]);
    expect(onSelect).toHaveBeenCalledWith("c2");
  });

  it("renders skeletons (no cards) while loading", () => {
    render(<CreatorLeaderboard entries={[]} isLoading />);
    expect(screen.queryAllByTestId("top5-card")).toHaveLength(0);
    expect(screen.queryByText("No leaderboard activity yet")).toBeNull();
  });
});

describe("CreatorLeaderboard · Top 5 / All creators view toggle", () => {
  it("hides the view toggle entirely without showAllCreatorsView (cards-only surfaces)", () => {
    render(<CreatorLeaderboard entries={TEN} />);
    expect(screen.queryByRole("button", { name: "All creators" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Top 5" })).toBeNull();
  });

  it("defaults to the Top-5 CARD view (no rows) with the toggle pressed on Top 5", () => {
    render(<CreatorLeaderboard entries={TEN} showAllCreatorsView />);
    expect(cards()).toHaveLength(5);
    expect(screen.queryAllByTestId("lb-row")).toHaveLength(0);
    expect(
      screen
        .getByRole("button", { name: "Top 5" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("'All creators' swaps cards for ranked ROWS covering the FULL roster", () => {
    render(<CreatorLeaderboard entries={TEN} showAllCreatorsView />);
    switchToAllCreators();

    expect(screen.queryAllByTestId("top5-card")).toHaveLength(0);
    const rendered = rows();
    expect(rendered).toHaveLength(10); // every creator, not just 5
    // Views-ranked: Creator 1 first, Creator 10 (1M views) last.
    expect(within(rendered[0]).getByText("Creator 1")).toBeTruthy();
    expect(rendered[9].getAttribute("data-rank")).toBe("10");
    expect(within(rendered[9]).getByText("Creator 10")).toBeTruthy();
  });

  it("'Top 5' returns to the card view", () => {
    render(<CreatorLeaderboard entries={TEN} showAllCreatorsView />);
    switchToAllCreators();
    fireEvent.click(screen.getByRole("button", { name: "Top 5" }));
    expect(cards()).toHaveLength(5);
    expect(screen.queryAllByTestId("lb-row")).toHaveLength(0);
  });
});

describe("CreatorLeaderboard · all-creators medal rows", () => {
  it("keeps the podium data-medal semantics; only #1 gets the amber 'top' hue", () => {
    render(<CreatorLeaderboard entries={TEN} showAllCreatorsView />);
    switchToAllCreators();

    const badges = screen.getAllByTestId("lb-rank-badge");
    expect(badges).toHaveLength(10);
    // Podium semantics (AT labels / data hooks) are preserved…
    expect(badges[0].getAttribute("data-medal")).toBe("gold");
    expect(badges[1].getAttribute("data-medal")).toBe("silver");
    expect(badges[2].getAttribute("data-medal")).toBe("bronze");
    // …but only #1 keeps the deliberate amber "top" hue; #2/#3 are neutralized
    // (off-palette silver/bronze tints dropped for the single blue identity).
    expect(badges[0].className).toContain("amber");
    expect(badges[1].className).not.toContain("slate");
    expect(badges[1].className).not.toContain("amber");
    expect(badges[2].className).not.toContain("orange");
    expect(badges[2].className).not.toContain("amber");
    // Plain numbered chips beyond the podium.
    for (const plain of badges.slice(3)) {
      expect(plain.getAttribute("data-medal")).toBeNull();
      expect(plain.className).not.toContain("amber");
      expect(plain.className).not.toContain("orange");
    }
    expect(badges[3].textContent).toBe("4");
  });

  // INVERTED (was: "renders @handles on rows that carry accounts (at any
  // depth)"). Same correction as the card view — the USERNAME lines are what
  // the owner asked to remove; the avatar is back.
  it("renders NO @handles on rows that carry accounts (at any depth)", () => {
    const withHandles = TEN.map((e, i) =>
      i === 7
        ? {
            ...e,
            accounts: [
              { platform: "TIKTOK" as const, username: "deep.row" },
            ],
          }
        : e,
    );
    const { container } = render(
      <CreatorLeaderboard entries={withHandles} showAllCreatorsView />,
    );
    switchToAllCreators();
    // No handle at ANY depth (row #8 here) — not just the top rows.
    expect(screen.queryByText("@deep.row")).toBeNull();
    expect(container.innerHTML).not.toContain("deep.row");
    // The row itself still renders (this is handle removal, not row removal).
    expect(rows()).toHaveLength(10);
  });

  it("collapses long rosters to 15 rows and expands via Show more", () => {
    render(<CreatorLeaderboard entries={roster(40)} showAllCreatorsView />);
    switchToAllCreators();

    expect(rows()).toHaveLength(15);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(rows()).toHaveLength(30);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(rows()).toHaveLength(40);
    // Roster exhausted — the expander is gone.
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("the metric toggle re-sorts the ROWS view too (videos leader takes gold)", () => {
    render(<CreatorLeaderboard entries={TEN} showAllCreatorsView />);
    switchToAllCreators();
    fireEvent.click(screen.getByRole("button", { name: "Most Videos" }));

    const rendered = rows();
    expect(rendered).toHaveLength(10);
    // Creator 10 leads on videos (10) → rank 1 with the gold medal; the views
    // king (Creator 1, 1 video) drops to the bottom.
    expect(within(rendered[0]).getByText("Creator 10")).toBeTruthy();
    expect(
      within(rendered[0])
        .getByTestId("lb-rank-badge")
        .getAttribute("data-medal"),
    ).toBe("gold");
    expect(within(rendered[9]).getByText("Creator 1")).toBeTruthy();
    // Primary metric shows VIDEOS ("10" + "videos"), views quiet beneath.
    expect(within(rendered[0]).getByText("videos")).toBeTruthy();
  });

  it("rows fire onSelect with the clicked creatorId (beyond the top 5 too)", () => {
    const onSelect = vi.fn();
    render(
      <CreatorLeaderboard
        entries={TEN}
        showAllCreatorsView
        onSelect={onSelect}
      />,
    );
    switchToAllCreators();
    fireEvent.click(rows()[7]);
    expect(onSelect).toHaveBeenCalledWith("c8");
  });

  it("rows render NO money and NO emails", () => {
    const withHandles = TEN.map((e) => ({
      ...e,
      accounts: [
        { platform: "INSTAGRAM" as const, username: `ig-${e.creatorId}` },
      ],
    }));
    const { container } = render(
      <CreatorLeaderboard entries={withHandles} showAllCreatorsView />,
    );
    switchToAllCreators();
    expect(container.textContent).not.toContain("$");
    expect(container.textContent?.toLowerCase()).not.toContain("earn");
    // No email-shaped TEXT NODE anywhere.
    expect(screen.queryByText(/\S+@\S+\.\S+/)).toBeNull();
    // Stronger since the @handle chips left: NOTHING renders an "@" at all,
    // so an email can't hide behind a "that's just a handle" exception.
    // (`queryAllByText` — `getAllByText` THROWS on an empty match, which is
    // exactly the state we now expect.)
    expect(screen.queryAllByText(/@/)).toEqual([]);
    expect(container.textContent ?? "").not.toContain("@");
  });
});

// ── Leader-only earnings (totalEarnings) ────────────────────────────────────

/** TEN with leader-only earnings: c10 (lowest views) out-earns everyone. */
const TEN_EARNING = TEN.map((e, i) => ({
  ...e,
  totalEarnings: (i + 1) * 100, // c1 = $100 … c10 = $1,000
}));

describe("CreatorLeaderboard · leader-only earnings", () => {
  it("does NOT offer the Top Earning toggle for a money-free payload", () => {
    render(<CreatorLeaderboard entries={TEN} />);
    expect(
      screen.queryByRole("button", { name: "Top Earning" }),
    ).toBeNull();
  });

  it("offers Top Earning when entries carry earnings; cards show an always-on earned line", () => {
    render(<CreatorLeaderboard entries={TEN_EARNING} />);
    expect(
      screen.getByRole("button", { name: "Top Earning" }),
    ).toBeTruthy();
    // Views is still the default metric — but the money line already shows.
    const first = cards()[0];
    expect(within(first).getByText("Creator 1")).toBeTruthy();
    expect(within(first).getByText("$100 earned")).toBeTruthy();
  });

  it("Top Earning re-sorts the cards by earnings and makes money the big metric", () => {
    render(<CreatorLeaderboard entries={TEN_EARNING} />);
    fireEvent.click(screen.getByRole("button", { name: "Top Earning" }));
    const first = cards()[0];
    // c10: 1M views (last on views) but $1,000 (first on earnings).
    expect(within(first).getByText("Creator 10")).toBeTruthy();
    expect(within(first).getByText("$1,000")).toBeTruthy();
    expect(within(first).getByText("earned")).toBeTruthy();
  });

  it("the rows view sorts by earnings too and renders the earned line", () => {
    render(
      <CreatorLeaderboard entries={TEN_EARNING} showAllCreatorsView />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Top Earning" }));
    switchToAllCreators();
    const all = rows();
    expect(all).toHaveLength(10);
    expect(within(all[0]).getByText("Creator 10")).toBeTruthy();
    expect(within(all[0]).getByText("$1,000")).toBeTruthy();
    // A views-sorted roster still shows the quiet earned line per row.
    fireEvent.click(screen.getByRole("button", { name: "Most Views" }));
    expect(within(rows()[0]).getByText("Creator 1")).toBeTruthy();
    expect(within(rows()[0]).getByText("$100 earned")).toBeTruthy();
  });
});

// ── The secondary "View as" affordance (brand ↔ community parity) ───────────

/**
 * The SAME shared leaderboard used to be given OPPOSITE click behavior by its
 * two callers: the brand dashboard navigated to the creator detail page, the
 * community dashboard started a read-only impersonation session. Neither side
 * could do what the other did. The component now exposes BOTH: `onSelect`
 * (primary — the detail page) and `onViewAs` (secondary — an explicit control
 * on every card AND row).
 */
describe("CreatorLeaderboard · onViewAs (secondary explicit action)", () => {
  it("renders NO View-as control when the caller omits onViewAs (backwards compatible)", () => {
    render(
      <CreatorLeaderboard
        entries={TEN}
        onSelect={vi.fn()}
        showAllCreatorsView
      />,
    );
    expect(screen.queryAllByTestId("lb-view-as")).toHaveLength(0);
    switchToAllCreators();
    expect(screen.queryAllByTestId("lb-view-as")).toHaveLength(0);
  });

  it("renders one View-as control per CARD, labeled with the creator", () => {
    render(<CreatorLeaderboard entries={TEN} onViewAs={vi.fn()} />);
    expect(screen.getAllByTestId("lb-view-as")).toHaveLength(cards().length);
    expect(
      screen.getByRole("button", { name: "View as Creator 1" }),
    ).toBeTruthy();
  });

  it("renders one View-as control per ROW in the all-creators view", () => {
    render(
      <CreatorLeaderboard
        entries={TEN}
        onViewAs={vi.fn()}
        showAllCreatorsView
      />,
    );
    switchToAllCreators();
    expect(screen.getAllByTestId("lb-view-as")).toHaveLength(rows().length);
  });

  it("a card's View-as fires onViewAs ONLY — never the primary onSelect", () => {
    const onSelect = vi.fn();
    const onViewAs = vi.fn();
    render(
      <CreatorLeaderboard
        entries={TEN}
        onSelect={onSelect}
        onViewAs={onViewAs}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "View as Creator 3" }));
    expect(onViewAs).toHaveBeenCalledWith("c3");
    expect(onSelect).not.toHaveBeenCalled();

    // …and the card itself still fires the primary action.
    fireEvent.click(cards()[0]);
    expect(onSelect).toHaveBeenCalledWith("c1");
  });

  it("a row's View-as fires onViewAs ONLY — never the primary onSelect", () => {
    const onSelect = vi.fn();
    const onViewAs = vi.fn();
    render(
      <CreatorLeaderboard
        entries={TEN}
        onSelect={onSelect}
        onViewAs={onViewAs}
        showAllCreatorsView
      />,
    );
    switchToAllCreators();
    fireEvent.click(screen.getByRole("button", { name: "View as Creator 7" }));
    expect(onViewAs).toHaveBeenCalledWith("c7");
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.click(rows()[6]);
    expect(onSelect).toHaveBeenCalledWith("c7");
  });

  it("never nests the View-as button inside the clickable card/row button (invalid HTML)", () => {
    const { container } = render(
      <CreatorLeaderboard
        entries={TEN}
        onSelect={vi.fn()}
        onViewAs={vi.fn()}
        showAllCreatorsView
      />,
    );
    // Cards view…
    expect(container.querySelectorAll("button button")).toHaveLength(0);
    for (const control of screen.getAllByTestId("lb-view-as")) {
      expect(
        cards().some((card) => card.contains(control)),
      ).toBe(false);
    }
    // …and the rows view.
    switchToAllCreators();
    expect(container.querySelectorAll("button button")).toHaveLength(0);
    for (const control of screen.getAllByTestId("lb-view-as")) {
      expect(rows().some((row) => row.contains(control))).toBe(false);
    }
  });

  it("keeps the View-as control on non-clickable cards too (onViewAs without onSelect)", () => {
    const onViewAs = vi.fn();
    render(<CreatorLeaderboard entries={TEN.slice(0, 3)} onViewAs={onViewAs} />);
    expect(screen.getAllByTestId("lb-view-as")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "View as Creator 2" }));
    expect(onViewAs).toHaveBeenCalledWith("c2");
  });
});
