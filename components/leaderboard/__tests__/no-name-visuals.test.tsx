// @vitest-environment jsdom
/**
 * GUARD — the leaderboard renders NO per-name visuals.
 *
 * Owner, verbatim: "on leaderboard can you remove the visuals for the user
 * names, looks hella ugly". The "visuals" were the avatar image / coloured
 * initial-circle rendered beside every creator's name in BOTH leaderboard
 * presentations:
 *
 *   - `CreatorLeaderboard` — the Top-5 CARD view (a 64px avatar circle with a
 *     per-rank initial-hue fallback, the crown above it, the rank chip tucked
 *     under it).
 *   - `RankedCreatorRows` — the all-creators ROW view (`chip · avatar · name`).
 *
 * Both are SHARED, so this guard covers every surface that mounts them: the
 * brand dashboard, the community dashboard (both via
 * `WindowedCreatorLeaderboard`), the Top-5 cards on /community/leaderboard,
 * and the windowed full list on /community/leaderboard (`CommunityLeaderboard`
 * → `RankedCreatorRows`).
 *
 * This guard is BEHAVIOURAL first (render with real avatar URLs and prove the
 * DOM never mentions them, and that the rank chip is followed DIRECTLY by the
 * name) and source-derived second (the module list comes from the directory
 * listing, so a NEW leaderboard view that ships an avatar is caught too).
 *
 * It deliberately also asserts the RANKING AFFORDANCES SURVIVE — the numbered
 * rank chips and the #1 crown. Deleting the leaderboard is not a way to make
 * this file pass.
 *
 * Mutation-proof (verified when written): re-adding an `<img src={entry.image}
 * …/>` to either view turns this file RED.
 */
import { readdirSync, readFileSync } from "fs";
import path from "path";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { CreatorLeaderboard } from "@/components/leaderboard/CreatorLeaderboard";
import { RankedCreatorRows } from "@/components/leaderboard/RankedCreatorRows";
import type { CreatorLeaderboardEntry } from "@/components/leaderboard/shared";

// framer-motion → plain elements (GlassCard wraps children in motion.div).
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

const LEADERBOARD_DIR = "components/leaderboard";

/** A host that only an avatar render could ever put in the DOM. */
const AVATAR_HOST = "avatars.guard-fixture.invalid";

/** Names whose INITIALS are unique letters, so a lone initial-circle text node
 *  is unambiguously detectable (no other copy of "Z"/"Q"/… in the tree). */
const NAMES = [
  "Zeta Okonkwo",
  "Quill Vasquez",
  "Juniper Fox",
  "Xavier Bloom",
  "Wren Halloway",
  "Vesper Lund",
];

function entry(i: number): CreatorLeaderboardEntry {
  return {
    creatorId: `c${i}`,
    name: NAMES[(i - 1) % NAMES.length],
    // EVERY row carries a real avatar URL — the payload still has one; the
    // views must simply refuse to render it.
    image: `https://${AVATAR_HOST}/creator-${i}.png`,
    totalViews: (20 - i) * 1_000_000,
    videoCount: i,
    accounts: [{ platform: "TIKTOK", username: `handle${i}` }],
  };
}

const ROSTER = Array.from({ length: 6 }, (_, i) => entry(i + 1));

/** The initial each name would have collapsed to in the old avatar fallback. */
const INITIALS = NAMES.map((n) => n[0].toUpperCase());

function switchToAllCreators() {
  fireEvent.click(screen.getByRole("button", { name: "All creators" }));
}

/** No <img>, no next/image, no CSS background pointing at the avatar, and no
 *  lone initial-letter node anywhere in `container`. */
function expectNoNameVisuals(container: HTMLElement) {
  expect(container.querySelectorAll("img")).toHaveLength(0);
  // Catches next/image, CSS `background-image`, srcset, data-attrs — anything
  // that would smuggle the avatar back in without a literal <img> tag.
  expect(container.innerHTML).not.toContain(AVATAR_HOST);
  expect(container.innerHTML.toLowerCase()).not.toContain("background-image");
  // The old fallback rendered a single upper-case initial in a coloured
  // circle. No element may have an initial as its ENTIRE text.
  const loneInitials = Array.from(container.querySelectorAll("*")).filter((el) =>
    INITIALS.includes((el.textContent ?? "").trim()),
  );
  expect(loneInitials.map((el) => el.outerHTML)).toEqual([]);
}

describe("leaderboard · no per-name visuals (Top-5 CARD view)", () => {
  it("renders no avatar image and no initial circle, even though every entry carries an image", () => {
    const { container } = render(<CreatorLeaderboard entries={ROSTER} />);
    expect(screen.getAllByTestId("top5-card").length).toBeGreaterThan(0);
    expectNoNameVisuals(container);
  });

  it("keeps the identity TEXT — name + @handle — on every card", () => {
    render(<CreatorLeaderboard entries={ROSTER} />);
    for (const card of screen.getAllByTestId("top5-card")) {
      const rank = Number(card.getAttribute("data-rank"));
      expect(within(card).getByText(NAMES[(rank - 1) % NAMES.length])).toBeTruthy();
      expect(within(card).getByText(`@handle${rank}`)).toBeTruthy();
    }
  });

  it("KEEPS the ranking affordances: a numbered chip per card and the crown on #1 only", () => {
    render(<CreatorLeaderboard entries={ROSTER} />);
    const cards = screen.getAllByTestId("top5-card");
    expect(cards).toHaveLength(5);
    cards.forEach((card, i) => {
      expect(within(card).getByTestId("top5-rank-chip").textContent).toBe(
        String(i + 1),
      );
    });
    expect(screen.getAllByTestId("top5-crown")).toHaveLength(1);
    expect(
      within(cards[0]).getByTestId("top5-crown"),
    ).toBeTruthy();
    // The #1 accent survives on the card chrome too.
    expect(cards[0].className).toContain("border-amber-400");
  });

  it("re-anchors the layout: the rank row is the card's FIRST element and the name follows it directly", () => {
    render(<CreatorLeaderboard entries={ROSTER} />);
    for (const card of screen.getAllByTestId("top5-card")) {
      const rank = Number(card.getAttribute("data-rank"));
      const chip = within(card).getByTestId("top5-rank-chip");
      const rankRow = card.firstElementChild!;
      // Nothing (no crown-spacer, no avatar column) sits above the rank row.
      expect(rankRow.contains(chip)).toBe(true);
      // …and the very next element is the NAME, not an avatar.
      expect(rankRow.nextElementSibling?.textContent).toBe(
        NAMES[(rank - 1) % NAMES.length],
      );
    }
  });

  it("leaves no orphaned invisible spacer behind in a card", () => {
    render(<CreatorLeaderboard entries={ROSTER} />);
    for (const card of screen.getAllByTestId("top5-card")) {
      const emptyHidden = Array.from(
        card.querySelectorAll("[aria-hidden]"),
      ).filter(
        (el) => el.children.length === 0 && (el.textContent ?? "") === "",
      );
      expect(emptyHidden.map((el) => el.outerHTML)).toEqual([]);
    }
  });
});

describe("leaderboard · no per-name visuals (all-creators ROW view)", () => {
  it("renders no avatar image and no initial circle in the unified rows view", () => {
    const { container } = render(
      <CreatorLeaderboard entries={ROSTER} showAllCreatorsView />,
    );
    switchToAllCreators();
    expect(screen.getAllByTestId("lb-row").length).toBeGreaterThan(0);
    expectNoNameVisuals(container);
  });

  it("renders no avatar when RankedCreatorRows is mounted directly (the /community/leaderboard windowed list)", () => {
    const { container } = render(<RankedCreatorRows entries={ROSTER} />);
    expect(screen.getAllByTestId("lb-row")).toHaveLength(ROSTER.length);
    expectNoNameVisuals(container);
  });

  it("KEEPS the rank chips (incl. podium medal semantics) and puts the NAME directly after the chip", () => {
    render(<RankedCreatorRows entries={ROSTER} />);
    const rows = screen.getAllByTestId("lb-row");
    rows.forEach((row, i) => {
      const chip = within(row).getByTestId("lb-rank-badge");
      expect(chip.textContent).toBe(String(i + 1));
      // No avatar node between the chip and the identity block.
      expect(chip.nextElementSibling?.textContent).toContain(
        NAMES[i % NAMES.length],
      );
    });
    expect(rows[0].querySelector("[data-medal='gold']")).toBeTruthy();
    expect(rows[1].querySelector("[data-medal='silver']")).toBeTruthy();
    expect(rows[2].querySelector("[data-medal='bronze']")).toBeTruthy();
  });
});

// ── Source-derived guard (catches a NEW leaderboard view too) ───────────────

/** Strip block and line comments so comment prose can never satisfy — or
 *  trip — a match. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** DERIVED — every non-test module in components/leaderboard, from the tree. */
const LEADERBOARD_MODULES: readonly string[] = readdirSync(
  path.resolve(process.cwd(), LEADERBOARD_DIR),
  { withFileTypes: true },
)
  .filter((d) => d.isFile() && /\.tsx?$/.test(d.name))
  .map((d) => `${LEADERBOARD_DIR}/${d.name}`)
  .sort();

describe("leaderboard · no avatar imagery in the source (derived from the tree)", () => {
  it("derives a NON-EMPTY module list that includes BOTH leaderboard views", () => {
    // A guard that cannot fail is worse than no guard: if this derivation ever
    // goes empty (dir renamed / files moved), fix the path — don't delete it.
    expect(LEADERBOARD_MODULES.length).toBeGreaterThanOrEqual(3);
    expect(LEADERBOARD_MODULES).toContain(
      `${LEADERBOARD_DIR}/CreatorLeaderboard.tsx`,
    );
    expect(LEADERBOARD_MODULES).toContain(
      `${LEADERBOARD_DIR}/RankedCreatorRows.tsx`,
    );
  });

  it.each(LEADERBOARD_MODULES)(
    "%s renders no avatar imagery and no initial fallback",
    (relPath) => {
      const src = stripComments(
        readFileSync(path.resolve(process.cwd(), relPath), "utf8"),
      );
      expect(src).not.toMatch(/<img[\s/>]/);
      expect(src).not.toMatch(/from\s+["']next\/image["']/);
      expect(src).not.toMatch(/\bentry\.image\b/);
      // The old initial fallback idiom: `(entry.name ?? "?")[0]?.toUpperCase()`.
      expect(src).not.toMatch(/\[0\][^\n]*toUpperCase/);
      // The old per-rank initial-hue map.
      expect(src).not.toMatch(/RANK_AVATAR_HUES/);
    },
  );
});
