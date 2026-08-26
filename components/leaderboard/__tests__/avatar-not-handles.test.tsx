// @vitest-environment jsdom
/**
 * GUARD — leaderboard identity is AVATAR + NAME. The avatar RENDERS; the
 * per-platform @handle LIST does not.
 *
 * *** THIS FILE INVERTS `no-name-visuals.test.tsx` (PR #1265, 0cc569df). ***
 *
 * #1265 read the owner's "on leaderboard can you remove the visuals for the
 * user names, looks hella ugly" as "delete the avatars" and shipped a guard
 * pinning EXACTLY THE WRONG CONTRACT (no <img>, no initial circle). The owner
 * then corrected it, verbatim:
 *
 *   "for the profile picture on the leaderboard why did you remove the profile
 *    picture, I only wanted the usernames removed."
 *
 * The clutter was the USERNAMES: a creator with seven connected accounts
 * rendered seven stacked @handle lines under one name. So the contract is the
 * OPPOSITE of what #1265 pinned, and this file is that guard, inverted rather
 * than deleted:
 *
 *   - `CreatorLeaderboard` — the Top-5 CARD view MUST render a 64px avatar
 *     (payload image AND the coloured-initial fallback), the crown ABOVE it on
 *     #1, and the rank chip tucked UNDER it. It must render NO @handle.
 *   - `RankedCreatorRows` — the all-creators ROW view MUST render a 32px
 *     avatar between the rank chip and the name (image AND initial fallback),
 *     and NO @handle.
 *
 * Both are SHARED, so this guard covers every surface that mounts them: the
 * brand dashboard, the community dashboard (both via
 * `WindowedCreatorLeaderboard`), the Top-5 cards on /community/leaderboard,
 * and the windowed full list on /community/leaderboard (`CommunityLeaderboard`
 * → `RankedCreatorRows`).
 *
 * BEHAVIOURAL first (render with real avatar URLs and prove the DOM points at
 * them; render with `image: null` and prove the initial fallback appears;
 * render with accounts and prove no "@" text survives) and source-derived
 * second (the module list comes from the directory listing, so a NEW
 * leaderboard view that re-ships an @handle list is caught too).
 *
 * It deliberately also asserts the RANKING AFFORDANCES SURVIVE — the numbered
 * rank chips and the #1 crown. Deleting the leaderboard is not a way to make
 * this file pass.
 *
 * Mutation-proved RED (2026-08-08, then reverted): removing the <img> from
 * either view; removing the initial fallback from either view; removing the
 * ring-2 ring-amber-400 from the #1 card avatar; moving the crown out from
 * above the avatar; re-adding an `accounts.map(...)` @handle list to either
 * view; and dropping a new module with an @handle list into the directory.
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

/** Names whose INITIALS are unique letters, so the initial-circle text node is
 *  unambiguously detectable (no other copy of "Z"/"Q"/… in the tree). */
const NAMES = [
  "Zeta Okonkwo",
  "Quill Vasquez",
  "Juniper Fox",
  "Xavier Bloom",
  "Wren Halloway",
  "Vesper Lund",
];

/** The initial each name collapses to in the avatar fallback. */
const INITIALS = NAMES.map((n) => n[0].toUpperCase());

/** EVERY row carries a real avatar URL AND several connected accounts — the
 *  views must render the FORMER and refuse the LATTER. Seven accounts is the
 *  exact shape the owner complained about (seven stacked @handle lines). */
function entry(i: number, image: string | null): CreatorLeaderboardEntry {
  return {
    creatorId: `c${i}`,
    name: NAMES[(i - 1) % NAMES.length],
    image,
    totalViews: (20 - i) * 1_000_000,
    videoCount: i,
    accounts: [
      { platform: "TIKTOK", username: `handle${i}a` },
      { platform: "INSTAGRAM", username: `handle${i}b` },
      { platform: "YOUTUBE", username: `handle${i}c` },
      { platform: "FACEBOOK", username: `handle${i}d` },
      { platform: "TIKTOK", username: `handle${i}e` },
      { platform: "INSTAGRAM", username: `handle${i}f` },
      { platform: "YOUTUBE", username: `handle${i}g` },
    ],
  };
}

/** Roster WITH avatar images. */
const ROSTER = Array.from({ length: 6 }, (_, i) =>
  entry(i + 1, `https://${AVATAR_HOST}/creator-${i + 1}.png`),
);
/** Same roster with NO avatar image — exercises the initial fallback. */
const ROSTER_NO_IMAGE = Array.from({ length: 6 }, (_, i) => entry(i + 1, null));

function switchToAllCreators() {
  fireEvent.click(screen.getByRole("button", { name: "All creators" }));
}

/** The avatar MUST be in the DOM, pointed at the payload URL. */
function expectAvatarImages(container: HTMLElement, count: number) {
  const imgs = Array.from(container.querySelectorAll("img"));
  expect(imgs).toHaveLength(count);
  for (const img of imgs) {
    expect(img.getAttribute("src")).toContain(AVATAR_HOST);
    expect(img.className).toContain("rounded-full");
    // Alt text is the creator's name — never an empty/decorative alt.
    expect(NAMES).toContain(img.getAttribute("alt"));
  }
}

/** The coloured-initial circle MUST stand in when there is no image. */
function expectInitialFallbacks(container: HTMLElement, count: number) {
  expect(container.querySelectorAll("img")).toHaveLength(0);
  const circles = Array.from(container.querySelectorAll("*")).filter(
    (el) =>
      el.children.length === 0 &&
      INITIALS.includes((el.textContent ?? "").trim()) &&
      el.className.includes("rounded-full"),
  );
  expect(circles).toHaveLength(count);
}

/** NOT ONE @handle may survive anywhere in `container`. */
function expectNoHandleList(container: HTMLElement) {
  expect(container.textContent ?? "").not.toContain("@");
  expect(screen.queryAllByText(/^@/)).toEqual([]);
  // The handle usernames themselves must not appear under any other guise
  // (aria-label, title, href, …).
  expect(container.innerHTML).not.toContain("handle1a");
  expect(container.innerHTML).not.toContain("handle1g");
}

describe("leaderboard · identity is AVATAR + NAME (Top-5 CARD view)", () => {
  it("RENDERS the avatar image for every card when the payload carries one", () => {
    const { container } = render(<CreatorLeaderboard entries={ROSTER} />);
    expect(screen.getAllByTestId("top5-card")).toHaveLength(5);
    expectAvatarImages(container, 5);
    // The 64px card treatment specifically (not the 32px row size).
    for (const img of Array.from(container.querySelectorAll("img"))) {
      expect(img.className).toContain("h-16");
      expect(img.className).toContain("w-16");
    }
  });

  it("RENDERS the coloured-initial fallback on every card when image is null", () => {
    const { container } = render(
      <CreatorLeaderboard entries={ROSTER_NO_IMAGE} />,
    );
    expectInitialFallbacks(container, 5);
    // The fallback is the 64px hue circle, not the little rank chip.
    const circles = Array.from(container.querySelectorAll("*")).filter((el) =>
      INITIALS.includes((el.textContent ?? "").trim()),
    );
    for (const c of circles) {
      expect(c.className).toContain("h-16");
    }
  });

  it("gives ONLY #1's avatar the gold ring (image and fallback alike)", () => {
    const { container, unmount } = render(
      <CreatorLeaderboard entries={ROSTER} />,
    );
    const imgs = Array.from(container.querySelectorAll("img"));
    expect(imgs[0].className).toContain("ring-2");
    expect(imgs[0].className).toContain("ring-amber-400");
    for (const img of imgs.slice(1)) {
      expect(img.className).not.toContain("ring-amber-400");
    }
    unmount();

    const { container: c2 } = render(
      <CreatorLeaderboard entries={ROSTER_NO_IMAGE} />,
    );
    const circles = Array.from(c2.querySelectorAll("*")).filter((el) =>
      INITIALS.includes((el.textContent ?? "").trim()),
    );
    expect(circles[0].className).toContain("ring-amber-400");
    for (const c of circles.slice(1)) {
      expect(c.className).not.toContain("ring-amber-400");
    }
  });

  it("renders NO @handle list on any card, even with seven connected accounts", () => {
    const { container } = render(<CreatorLeaderboard entries={ROSTER} />);
    expectNoHandleList(container);
    // The NAME is still there — this is handle removal, not identity removal.
    for (const card of screen.getAllByTestId("top5-card")) {
      const rank = Number(card.getAttribute("data-rank"));
      expect(
        within(card).getByText(NAMES[(rank - 1) % NAMES.length]),
      ).toBeTruthy();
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
    expect(within(cards[0]).getByTestId("top5-crown")).toBeTruthy();
    // The #1 accent survives on the card chrome too.
    expect(cards[0].className).toContain("border-amber-400");
  });

  it("re-anchors the layout: crown/spacer ABOVE the avatar, rank chip UNDER it, name after", () => {
    const { container } = render(<CreatorLeaderboard entries={ROSTER} />);
    for (const card of screen.getAllByTestId("top5-card")) {
      const rank = Number(card.getAttribute("data-rank"));
      const [first, second, third, fourth] = Array.from(card.children);
      // 1. crown on #1, an invisible spacer of the SAME box on 2..5 — that
      //    spacer is what keeps every avatar on one baseline across the grid.
      if (rank === 1) {
        expect(first.getAttribute("data-testid")).toBe("top5-crown");
      } else {
        expect(first.getAttribute("aria-hidden")).toBe("true");
        expect((first.textContent ?? "").trim()).toBe("");
      }
      // `first` may be the lucide <svg> crown, whose `.className` is an
      // SVGAnimatedString — read the attribute so both branches compare.
      const firstClass = first.getAttribute("class") ?? "";
      expect(firstClass).toContain("h-5");
      expect(firstClass).toContain("w-5");
      // 2. the avatar.
      expect(second.tagName.toLowerCase()).toBe("img");
      expect(second.getAttribute("src")).toContain(AVATAR_HOST);
      // 3. the rank chip, tucked under the avatar with the negative margin.
      expect(third.getAttribute("data-testid")).toBe("top5-rank-chip");
      expect(third.className).toContain("-mt-2.5");
      // 4. the name — nothing else between chip and name.
      expect(fourth.textContent).toBe(NAMES[(rank - 1) % NAMES.length]);
    }
    expect(container.querySelectorAll("img")).toHaveLength(5);
  });
});

describe("leaderboard · identity is AVATAR + NAME (all-creators ROW view)", () => {
  it("RENDERS the avatar in the unified rows view", () => {
    const { container } = render(
      <CreatorLeaderboard entries={ROSTER} showAllCreatorsView />,
    );
    switchToAllCreators();
    expect(screen.getAllByTestId("lb-row")).toHaveLength(ROSTER.length);
    expectAvatarImages(container, ROSTER.length);
  });

  it("RENDERS the avatar when RankedCreatorRows is mounted directly (the /community/leaderboard windowed list)", () => {
    const { container } = render(<RankedCreatorRows entries={ROSTER} />);
    expect(screen.getAllByTestId("lb-row")).toHaveLength(ROSTER.length);
    expectAvatarImages(container, ROSTER.length);
    // The 32px row treatment (not the 64px card size).
    for (const img of Array.from(container.querySelectorAll("img"))) {
      expect(img.className).toContain("h-8");
      expect(img.className).toContain("w-8");
    }
  });

  it("RENDERS the initial fallback per row when image is null", () => {
    const { container } = render(
      <RankedCreatorRows entries={ROSTER_NO_IMAGE} />,
    );
    expectInitialFallbacks(container, ROSTER_NO_IMAGE.length);
  });

  it("renders NO @handle list on any row, even with seven connected accounts", () => {
    const { container } = render(<RankedCreatorRows entries={ROSTER} />);
    expectNoHandleList(container);
    for (const [i, row] of screen.getAllByTestId("lb-row").entries()) {
      expect(within(row).getByText(NAMES[i % NAMES.length])).toBeTruthy();
    }
  });

  it("KEEPS the rank chips (incl. podium medal semantics) and puts the AVATAR between chip and name", () => {
    render(<RankedCreatorRows entries={ROSTER} />);
    const rows = screen.getAllByTestId("lb-row");
    rows.forEach((row, i) => {
      const chip = within(row).getByTestId("lb-rank-badge");
      expect(chip.textContent).toBe(String(i + 1));
      // The avatar sits directly after the chip …
      const avatar = chip.nextElementSibling!;
      expect(avatar.tagName.toLowerCase()).toBe("img");
      expect(avatar.getAttribute("src")).toContain(AVATAR_HOST);
      // … and the name directly after the avatar.
      expect(avatar.nextElementSibling?.textContent).toContain(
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

describe("leaderboard · no @handle list in the source (derived from the tree)", () => {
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

  it.each(LEADERBOARD_MODULES)("%s renders no @handle chip", (relPath) => {
    const src = stripComments(
      readFileSync(path.resolve(process.cwd(), relPath), "utf8"),
    );
    // The chip component itself is gone from this directory …
    expect(src).not.toMatch(/\bAccountHandle\b/);
    // … and nothing maps `accounts` into markup.
    expect(src).not.toMatch(/\baccounts\s*\.\s*map\b/);
    // … and no module emits a literal "@" + handle template.
    expect(src).not.toMatch(/@\$\{[^}]*username[^}]*\}/);
    expect(src).not.toMatch(/@\{[^}]*username[^}]*\}/);
  });

  // The `<img>` and the `[0].toUpperCase()` initial USED to be inline in both
  // of these files. They moved (2026-08-24) into components/ui/UserAvatar.tsx,
  // which is a STRENGTHENING of what this guard was protecting, not a retreat
  // from it: the inline version handled "no image" and NOT "image that 404s",
  // so a dead URL painted the browser's broken-image glyph. UserAvatar routes
  // through ImageWithFallback and covers both. The assertion therefore pins the
  // shared home rather than the raw tag — drifting BACK to an inline <img>
  // here, which is what would reintroduce the glyph, still fails this.
  it("BOTH views render the avatar through the shared UserAvatar (image + initial fallback)", () => {
    for (const relPath of [
      `${LEADERBOARD_DIR}/CreatorLeaderboard.tsx`,
      `${LEADERBOARD_DIR}/RankedCreatorRows.tsx`,
    ]) {
      const src = stripComments(
        readFileSync(path.resolve(process.cwd(), relPath), "utf8"),
      );
      expect(src).toMatch(/<UserAvatar\b/);
      expect(src).toMatch(/from "@\/components\/ui\/UserAvatar"/);
      expect(src).toMatch(/\bentry\.image\b/);
      expect(src).toMatch(/rounded-full/);
      // A raw <img> here is the drift that brings the glyph back.
      expect(src).not.toMatch(/<img\b/);
    }
  });
});
