// @vitest-environment jsdom
/**
 * GUARD — leaderboard identity is AVATAR + NAME, and nothing else.
 *
 * HISTORY (read this before touching either assertion — the two halves are
 * opposites and they were once inverted):
 *
 *   Owner, first pass: "on leaderboard can you remove the visuals for the user
 *   names, looks hella ugly". That was read as the AVATARS, and #1265
 *   (commit 0cc569df) deleted them from both shared views plus the campaign
 *   board. This file shipped WITH that change, as `no-name-visuals.test.tsx`,
 *   pinning "no <img>, no initial circle".
 *
 *   Owner, correcting it verbatim: "for the profile picture on the leaderboard
 *   why did you remove the profile picture, I only wanted the usernames
 *   removed." The clutter was the @HANDLE LIST — a creator with seven
 *   connected accounts stacked seven `@handle` lines under their name. The
 *   profile picture was never the problem.
 *
 * So the contract this file guards is now the OPPOSITE of what it guarded on
 * the day it was written, and it is renamed to match:
 *
 *   - the AVATAR MUST render in BOTH views (the payload image, or the shared
 *     `components/ui/Avatar` monogram plate when `entry.image` is null);
 *   - the per-platform @HANDLE LIST MUST NOT render in either view, even when
 *     the payload carries accounts;
 *   - the RANKING AFFORDANCES survive either way (numbered chips, the #1
 *     crown, the podium `data-medal` semantics). Deleting the leaderboard is
 *     not a way to make this file pass.
 *
 * Both views are SHARED, so this covers every surface that mounts them: the
 * brand dashboard, the community dashboard (both via
 * `WindowedCreatorLeaderboard`), the Top-5 cards on /community/leaderboard,
 * and the windowed full list there (`CommunityLeaderboard` →
 * `RankedCreatorRows`).
 *
 * BEHAVIOURAL first (render with real avatar URLs + real handles and inspect
 * the DOM), source-derived second (the module list comes from the directory
 * listing, so a NEW leaderboard view that re-adds a handle list is caught
 * too).
 *
 * Mutation-proof (verified when re-written): dropping the `<Avatar>` from
 * either view turns this file RED; re-adding an `accounts.map(...)` handle
 * list to either view turns it RED; a new module in components/leaderboard
 * that renders `@{a.username}` turns it RED.
 */
import { readdirSync, readFileSync } from "fs";
import path from "path";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { CreatorLeaderboard } from "@/components/leaderboard/CreatorLeaderboard";
import { RankedCreatorRows } from "@/components/leaderboard/RankedCreatorRows";
import { avatarInitials } from "@/components/ui/Avatar";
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

/** A host that only an avatar render can put in the DOM. */
const AVATAR_HOST = "avatars.guard-fixture.invalid";

const NAMES = [
  "Zeta Okonkwo",
  "Quill Vasquez",
  "Juniper Fox",
  "Xavier Bloom",
  "Wren Halloway",
  "Vesper Lund",
];

/** EVERY entry carries an avatar URL AND several connected accounts — the
 *  exact shape the owner complained about (one creator, many @handles). */
function entry(i: number): CreatorLeaderboardEntry {
  return {
    creatorId: `c${i}`,
    name: NAMES[(i - 1) % NAMES.length],
    image: `https://${AVATAR_HOST}/creator-${i}.png`,
    totalViews: (20 - i) * 1_000_000,
    videoCount: i,
    // SEVEN accounts, not three. This is the EXACT shape the owner complained
    // about — "a creator with seven connected accounts stacked seven @handle
    // lines under their name" — so the no-handles assertions below are run
    // against the worst case rather than a token one. Carried forward on
    // 2026-08-08 from origin/main's `avatar-not-handles.test.tsx` (PR #1269),
    // which tested seven where this file tested three; that file was the
    // production-shaped twin of this one and was replaced by it at the V2
    // merge (it asserted `rounded-full`, and V2's shared Avatar is a square
    // plate). Everything it covered is covered here.
    accounts: [
      { platform: "TIKTOK", username: `handle${i}` },
      { platform: "INSTAGRAM", username: `ig${i}` },
      { platform: "YOUTUBE", username: `yt${i}` },
      { platform: "FACEBOOK", username: `fb${i}` },
      { platform: "TIKTOK", username: `alt${i}` },
      { platform: "INSTAGRAM", username: `ig2_${i}` },
      { platform: "YOUTUBE", username: `yt2_${i}` },
    ],
  };
}

/** Same roster with NO avatar URL — the monogram-fallback path. */
function imagelessEntry(i: number): CreatorLeaderboardEntry {
  return { ...entry(i), image: null };
}

const ROSTER = Array.from({ length: 6 }, (_, i) => entry(i + 1));
const IMAGELESS = Array.from({ length: 6 }, (_, i) => imagelessEntry(i + 1));

function switchToAllCreators() {
  fireEvent.click(screen.getByRole("button", { name: "All creators" }));
}

/** The avatar image for creator `rank` in the rendered scope. */
function avatarImages(scope: HTMLElement): HTMLImageElement[] {
  return Array.from(
    scope.querySelectorAll<HTMLImageElement>(`img[src*="${AVATAR_HOST}"]`),
  );
}

/** NO @handle chip may render — no text node starting with "@", and no
 *  outbound profile link. Also proves no link was left dangling (an <a> with
 *  an empty/undefined href) when the handles were pulled. */
function expectNoHandleList(container: HTMLElement) {
  const atNodes = Array.from(container.querySelectorAll("*")).filter((el) =>
    (el.textContent ?? "").trim().startsWith("@"),
  );
  expect(atNodes.map((el) => el.outerHTML)).toEqual([]);
  expect(container.textContent).not.toContain("@");
  // Nothing in either view links out any more; whatever links DO exist must
  // never carry an empty or undefined href.
  for (const a of Array.from(container.querySelectorAll("a"))) {
    expect(a.getAttribute("href")).toBeTruthy();
  }
}

describe("leaderboard · the profile picture renders (Top-5 CARD view)", () => {
  it("renders EVERY card's avatar image from entry.image", () => {
    const { container } = render(<CreatorLeaderboard entries={ROSTER} />);
    const cards = screen.getAllByTestId("top5-card");
    expect(cards).toHaveLength(5);
    for (const card of cards) {
      const rank = Number(card.getAttribute("data-rank"));
      const imgs = avatarImages(card);
      expect(imgs).toHaveLength(1);
      expect(imgs[0].getAttribute("src")).toBe(
        `https://${AVATAR_HOST}/creator-${rank}.png`,
      );
    }
    expect(avatarImages(container)).toHaveLength(5);
  });

  it("falls back to the shared monogram plate when the payload has no image", () => {
    const { container } = render(<CreatorLeaderboard entries={IMAGELESS} />);
    expect(container.querySelectorAll("img")).toHaveLength(0);
    for (const card of screen.getAllByTestId("top5-card")) {
      const rank = Number(card.getAttribute("data-rank"));
      const name = NAMES[(rank - 1) % NAMES.length];
      expect(within(card).getByText(avatarInitials(name))).toBeTruthy();
    }
  });

  it("keeps the avatar DECORATIVE — alt='' inside an aria-hidden plate, so the name is announced once", () => {
    render(<CreatorLeaderboard entries={ROSTER} />);
    for (const card of screen.getAllByTestId("top5-card")) {
      const img = avatarImages(card)[0];
      expect(img.getAttribute("alt")).toBe("");
      expect(img.closest("[aria-hidden='true']")).toBeTruthy();
      const rank = Number(card.getAttribute("data-rank"));
      // The NAME is still the accessible identity, exactly once per card.
      expect(
        within(card).getAllByText(NAMES[(rank - 1) % NAMES.length]),
      ).toHaveLength(1);
    }
  });

  it("gives #1 — and only #1 — the medal-gold avatar ring", () => {
    render(<CreatorLeaderboard entries={ROSTER} />);
    const cards = screen.getAllByTestId("top5-card");
    const plateOf = (card: HTMLElement) =>
      avatarImages(card)[0].closest("[aria-hidden='true']")!;
    expect(plateOf(cards[0]).className).toContain("ring-amber-400");
    for (const card of cards.slice(1)) {
      expect(plateOf(card).className).not.toContain("amber");
    }
  });
});

describe("leaderboard · the @handle list is GONE (Top-5 CARD view)", () => {
  it("renders no @handle anywhere, even though every entry carries SEVEN accounts", () => {
    const { container } = render(<CreatorLeaderboard entries={ROSTER} />);
    expect(screen.getAllByTestId("top5-card").length).toBeGreaterThan(0);
    expectNoHandleList(container);
  });

  it("keeps the identity TEXT down to the NAME alone on every card", () => {
    render(<CreatorLeaderboard entries={ROSTER} />);
    for (const card of screen.getAllByTestId("top5-card")) {
      const rank = Number(card.getAttribute("data-rank"));
      expect(
        within(card).getByText(NAMES[(rank - 1) % NAMES.length]),
      ).toBeTruthy();
      expect(within(card).queryByText(`@handle${rank}`)).toBeNull();
      expect(within(card).queryByText(`@ig${rank}`)).toBeNull();
      expect(within(card).queryByText(`@yt${rank}`)).toBeNull();
    }
  });
});

describe("leaderboard · ranking affordances survive (Top-5 CARD view)", () => {
  it("KEEPS a numbered chip per card and the crown on #1 only", () => {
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

  it("anchors the card layout crown-row → avatar → rank chip → name", () => {
    render(<CreatorLeaderboard entries={ROSTER} />);
    for (const card of screen.getAllByTestId("top5-card")) {
      const rank = Number(card.getAttribute("data-rank"));
      const crownRow = card.firstElementChild!;
      const plate = crownRow.nextElementSibling!;
      const chip = plate.nextElementSibling!;
      const name = chip.nextElementSibling!;
      // The crown row is present on EVERY card (it reserves the crown's
      // height so all five avatars share a baseline) and holds the crown on
      // #1 only.
      expect(crownRow.querySelectorAll("svg").length).toBe(rank === 1 ? 1 : 0);
      expect(avatarImages(plate as HTMLElement)).toHaveLength(1);
      expect(chip.getAttribute("data-testid")).toBe("top5-rank-chip");
      expect(name.textContent).toBe(NAMES[(rank - 1) % NAMES.length]);
    }
  });
});

describe("leaderboard · all-creators ROW view", () => {
  it("renders the avatar and NO @handles in the unified rows view", () => {
    const { container } = render(
      <CreatorLeaderboard entries={ROSTER} showAllCreatorsView />,
    );
    switchToAllCreators();
    const rows = screen.getAllByTestId("lb-row");
    expect(rows).toHaveLength(ROSTER.length);
    for (const row of rows) expect(avatarImages(row)).toHaveLength(1);
    expectNoHandleList(container);
  });

  it("renders the avatar when RankedCreatorRows is mounted directly (the /community/leaderboard windowed list)", () => {
    const { container } = render(<RankedCreatorRows entries={ROSTER} />);
    const rows = screen.getAllByTestId("lb-row");
    expect(rows).toHaveLength(ROSTER.length);
    rows.forEach((row, i) => {
      const img = avatarImages(row)[0];
      expect(img.getAttribute("src")).toBe(
        `https://${AVATAR_HOST}/creator-${i + 1}.png`,
      );
      expect(img.getAttribute("alt")).toBe("");
    });
    expectNoHandleList(container);
  });

  it("falls back to the monogram plate on rows with no image", () => {
    const { container } = render(<RankedCreatorRows entries={IMAGELESS} />);
    expect(container.querySelectorAll("img")).toHaveLength(0);
    screen.getAllByTestId("lb-row").forEach((row, i) => {
      expect(
        within(row).getByText(avatarInitials(NAMES[i % NAMES.length])),
      ).toBeTruthy();
    });
  });

  it("KEEPS the rank chips (incl. podium medal semantics) and puts the AVATAR between the chip and the name", () => {
    render(<RankedCreatorRows entries={ROSTER} />);
    const rows = screen.getAllByTestId("lb-row");
    rows.forEach((row, i) => {
      const chip = within(row).getByTestId("lb-rank-badge");
      expect(chip.textContent).toBe(String(i + 1));
      const plate = chip.nextElementSibling as HTMLElement;
      expect(avatarImages(plate)).toHaveLength(1);
      // …and the identity block right after it is the NAME, alone.
      expect(plate.nextElementSibling?.textContent).toBe(NAMES[i % NAMES.length]);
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

const VIEW_MODULES = [
  `${LEADERBOARD_DIR}/CreatorLeaderboard.tsx`,
  `${LEADERBOARD_DIR}/RankedCreatorRows.tsx`,
];

describe("leaderboard · source-derived (from the tree)", () => {
  it("derives a NON-EMPTY module list that includes BOTH leaderboard views", () => {
    // A guard that cannot fail is worse than no guard: if this derivation ever
    // goes empty (dir renamed / files moved), fix the path — don't delete it.
    expect(LEADERBOARD_MODULES.length).toBeGreaterThanOrEqual(3);
    for (const view of VIEW_MODULES) {
      expect(LEADERBOARD_MODULES).toContain(view);
    }
  });

  it.each(LEADERBOARD_MODULES)(
    "%s renders no per-platform @handle list",
    (relPath) => {
      const src = stripComments(
        readFileSync(path.resolve(process.cwd(), relPath), "utf8"),
      );
      // The chip component itself is gone from the leaderboard barrel…
      expect(src).not.toMatch(/\bAccountHandle\b/);
      // …and no view may re-inline it: `@{a.username}` / `@{account.username}`.
      expect(src).not.toMatch(/@\{[\w.]*\busername\b/);
      // …nor map the payload's accounts into markup.
      expect(src).not.toMatch(/\baccounts\s*\.\s*map\b/);
    },
  );

  it.each(VIEW_MODULES)("%s renders the payload avatar", (relPath) => {
    const src = stripComments(
      readFileSync(path.resolve(process.cwd(), relPath), "utf8"),
    );
    expect(src).toMatch(/\bfrom\s+["']@\/components\/ui\/Avatar["']/);
    expect(src).toMatch(/src=\{entry\.image\}/);
  });
});
