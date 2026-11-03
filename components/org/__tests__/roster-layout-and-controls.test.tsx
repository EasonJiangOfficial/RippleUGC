// @vitest-environment jsdom
/**
 * ROSTER LAYOUT + CONTROL CORRECTNESS (owner: "creators page on brand side and
 * community side ui is broken … make the grid changeable depending on
 * viewport … also the sort by selector there's something wrong too").
 *
 * The sibling file components/org/__tests__/OrgCreatorsRoster.test.tsx guards
 * WHAT the roster shows. This one guards whether it can be RENDERED without
 * falling out of its own box, which is a different failure mode and the one
 * the owner actually hit. jsdom has no layout engine, so nothing here pretends
 * to measure pixels — every assertion is a CSS invariant that is decidable
 * from the rendered tree and that, had it held, would have prevented the
 * reported breakage:
 *
 *   1. the column count must be derived from available space, not from a
 *      fixed ladder that stops at 3;
 *   2. `truncate` must never be applied to a flex CONTAINER (text-overflow
 *      does not apply to one — this is why the deal chip clipped instead of
 *      ellipsing), and a truncating flex ITEM must be allowed to shrink;
 *   3. no dropdown may fall back to the user agent's own control. The UA
 *      draws its arrow and its popup in the UA's colours, which do not follow
 *      the theme, and the popup does not match the app's other dropdowns
 *      (owner 2026-10-29: "the ui need to match"). Every dropdown here is the
 *      app's standard one (components/ui/SelectField);
 *   4. the status control must show its label ONCE — the pill and the native
 *      select's own rendering of the selected option were two visible copies
 *      of the same phrase, the second of which is sized to the LONGEST option
 *      and was the thing hanging off the card edge.
 *
 * Every set here is DERIVED from the rendered tree. There is no restated list
 * of class names to keep in sync, and each assertion fails if the fix is
 * reverted.
 */
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, within, fireEvent } from "@testing-library/react";
import { closeOptions, openOptions } from "@/__tests__/helpers/select-field";
import {
  OrgCreatorsRoster,
  type OrgCreatorsRosterProps,
} from "@/components/org/OrgCreatorsRoster";
import type { OrgRosterCreator } from "@/lib/org/roster-row";

vi.mock("framer-motion", () => {
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, whileHover, ...rest } =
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

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn(), replace: vi.fn() }),
}));

/* -------------------------------------------------------------------------- */
/* Fixtures — deliberately the WIDEST content the card can be asked to hold    */
/* -------------------------------------------------------------------------- */

const LONG_CAMPAIGN =
  "Spring Skincare Always-On Retainer Programme 2026 Wave Two";
const LONG_BRAND = "An Extremely Long Brand Name Incorporated";

/** A member whose every row is long enough to overflow a 288px track. */
function stressCreator(over: Partial<OrgRosterCreator> = {}): OrgRosterCreator {
  return {
    id: "stress",
    creatorId: "stress",
    name: "Wilhelmina Featherstonehaugh-Cholmondeley",
    email: "wilhelmina.featherstonehaugh@averylongdomainname.example.com",
    image: null,
    username: "wilhelmina_featherstonehaugh_cholmondeley",
    totalViews: 123456789,
    videoCount: 4321,
    connectedAccountCount: 7,
    platforms: ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"],
    accounts: [
      ...Array.from({ length: 3 }, (_, i) => ({
        platform: "INSTAGRAM",
        username: `insta_handle_number_${i}`,
        profileUrl: null,
      })),
      ...Array.from({ length: 2 }, (_, i) => ({
        platform: "TIKTOK",
        username: `tiktok_handle_number_${i}`,
        profileUrl: null,
      })),
      { platform: "YOUTUBE", username: "youtube_handle", profileUrl: null },
      { platform: "FACEBOOK", username: "facebook_handle", profileUrl: null },
    ],
    about: {
      headline: "A headline long enough to need the ellipsis it asks for",
      bio: "A bio that runs on and on and on so the line clamp has work to do.",
    },
    portfolioUrl: "/creators/portfolio",
    publicProfileUrl: "/creators/public",
    deals: [
      { campaignName: LONG_CAMPAIGN, brandName: LONG_BRAND },
      { campaignName: "Second Campaign", brandName: "Second Brand" },
    ],
    joinedAt: "2024-01-01T00:00:00.000Z",
    status: null,
    latestEntry: null,
    totalPaid: 123456,
    ...over,
  } as OrgRosterCreator;
}

const STATUS = { id: "s1", label: "Posting for deals", color: "#112233" };

function renderRoster(props: Partial<OrgCreatorsRosterProps> = {}) {
  return render(
    <OrgCreatorsRoster
      orgKind="brand"
      creators={[stressCreator()]}
      showEarnings
      viewingAs={null}
      onViewAs={vi.fn()}
      canRemove
      onRemove={vi.fn()}
      {...props}
    />,
  );
}

function cards(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      "[role='link'][aria-label$='analytics']",
    ),
  );
}

/** className as an exact token set — `flex-1` must never count as `flex`. */
function tokens(el: Element): Set<string> {
  return new Set((el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean));
}

/** Does this element establish a flex formatting context for its children? */
function isFlexContainer(el: Element): boolean {
  const t = tokens(el);
  return t.has("flex") || t.has("inline-flex");
}

afterEach(cleanup);

/* -------------------------------------------------------------------------- */
/* 1 · The grid adapts to the space it is given                                */
/* -------------------------------------------------------------------------- */

describe("OrgCreatorsRoster · the grid is intrinsic, not a fixed ladder", () => {
  it("derives its column count from available space (auto-fill + minmax)", () => {
    renderRoster();
    const grid = cards()[0].parentElement!;
    const cls = grid.getAttribute("class") ?? "";

    expect(cls).toContain("grid");
    // The column count is a function of the container width…
    expect(cls).toMatch(/repeat\(auto-fill,/);
    expect(cls).toMatch(/minmax\(/);
  });

  it("carries NO fixed column-count utility at any breakpoint", () => {
    renderRoster();
    const grid = cards()[0].parentElement!;

    // Derived, not a restated list: ANY `grid-cols-<N>` token — bare or
    // breakpoint-prefixed — reintroduces the hand-picked ladder that capped
    // the roster at 3-up on every screen from a laptop to an ultrawide.
    const fixed = [...tokens(grid)].filter((t) =>
      /(^|:)grid-cols-\d+$/.test(t),
    );
    expect(fixed).toEqual([]);
  });

  it("never lets a track be wider than its container (no overflow at 320px)", () => {
    renderRoster();
    const cls = cards()[0].parentElement!.getAttribute("class") ?? "";
    // The minimum track is clamped by the container itself, so the grid
    // degrades to one column instead of pushing a horizontal scrollbar.
    expect(cls).toContain("minmax(min(100%,");
  });

  it("pins every card to its track so nothing can be pushed past the edge", () => {
    renderRoster({ creators: [stressCreator(), stressCreator({ id: "b" })] });
    // A grid item's automatic minimum size is its min-content width; without
    // `min-w-0` the card grows past its own 1fr track and overlaps its
    // neighbour, which is what "content overflows the card" looked like.
    for (const card of cards()) {
      expect(tokens(card).has("min-w-0")).toBe(true);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 2 · Nothing inside a card can clip                                          */
/* -------------------------------------------------------------------------- */

describe("OrgCreatorsRoster · every card row wraps or ellipses, never clips", () => {
  /**
   * Every element inside every card. The sweep is only as good as the subtree
   * it can see.
   *
   * No longer assigns a status or passes `statusOptions`/`onStatusChange`
   * (owner, 2026-08-14, shipped in PR #1309: the status control moved off
   * this card entirely, onto the tracker's light system, which already
   * carries it — see "the status control is gone from the card" below) —
   * `OrgCreatorsRosterProps` no longer has those fields at all.
   *
   * It also no longer expands the connected-accounts disclosure first: that
   * whole summary was removed from the card (owner, 2026-08-20 — see "the
   * connected-account summary is gone" below), so there is no longer a
   * subtree hidden behind a toggle. Everything the card renders is already in
   * the tree, which makes this sweep strictly WIDER than before, not narrower.
   */
  function cardElements(): HTMLElement[] {
    renderRoster();
    return cards().flatMap((c) => Array.from(c.querySelectorAll<HTMLElement>("*")));
  }

  it("never puts `truncate` on a flex container", () => {
    // text-overflow does not apply to a flex container: its text is an
    // anonymous flex item, so the ellipsis silently does nothing and the
    // `white-space: nowrap` that `truncate` also sets makes the box
    // UNSHRINKABLE. That combination is exactly what pushed the deal chip
    // off the card, so it is banned outright.
    const offenders = cardElements()
      .filter((el) => tokens(el).has("truncate") && isFlexContainer(el))
      .map((el) => el.getAttribute("class"));
    expect(offenders).toEqual([]);
  });

  it("lets every truncating flex ITEM shrink below its content width", () => {
    // A flex item's automatic minimum size is its min-content width, which
    // for nowrap text is the WHOLE string — `min-w-0` is what allows the
    // ellipsis to engage at all.
    const offenders = cardElements()
      .filter(
        (el) =>
          tokens(el).has("truncate") &&
          el.parentElement !== null &&
          isFlexContainer(el.parentElement) &&
          !tokens(el).has("min-w-0"),
      )
      .map((el) => el.getAttribute("class"));
    expect(offenders).toEqual([]);
  });

  /**
   * MOVED, 2026-08-26. This case was "caps the connected-accounts summary at
   * the card width so its count label cannot escape" — the wrapping row of
   * "IG x5 TT x3 … 7 ACCOUNTS" atoms, whose count label ran past its own
   * border when the row was uncapped. That summary was REMOVED from the card
   * (owner, 2026-08-20: platform counts are not what a manager scanning a
   * roster needs) and REPLACED, in the same slot, by the assignment row —
   * phase + UGC deal chips, which is the same shape of thing: a wrapping row
   * of atoms that must not escape the card edge.
   *
   * So the property is carried onto its successor rather than deleted, and
   * the removal itself is pinned below in "the connected-account summary is
   * gone from the card" so it cannot silently come back.
   */
  it("caps the wrapping assignment row at the card width so no atom can escape", () => {
    renderRoster();
    const row = screen.getByLabelText(/^Phase and UGC deals for /);
    const t = tokens(row);
    // A WRAPPING row of indivisible atoms; wrapping, it takes a second line —
    // nowrap, the last atom ran past the border.
    expect(t.has("flex-wrap")).toBe(true);
    // …and every atom is either UNSHRINKABLE (short, fixed) or CAPPED at the
    // card width and allowed to ellipse. Anything that is neither is what
    // pushed content off the edge.
    const atoms = Array.from(row.children) as HTMLElement[];
    expect(atoms.length).toBeGreaterThan(0);
    const escapees = atoms
      .filter((a) => {
        const k = tokens(a);
        const unshrinkable = k.has("shrink-0");
        const capped = k.has("max-w-full") && k.has("min-w-0");
        return !unshrinkable && !capped;
      })
      .map((a) => a.getAttribute("class"));
    expect(escapees).toEqual([]);
  });

  it("ellipses a long deal chip inside the card instead of overflowing it", () => {
    renderRoster();
    // PARENTHESES, and this is the third and newest ruling on this string.
    // History: the V2 de-dash sweep (546d3b3fb, 2026-08-13) turned the chip
    // separator into ": "; a063d855f (2026-08-26) restored the em dash while
    // repairing this catchup merge; d4c5faf74 (2026-08-26, later the same day)
    // took it back out to "(brand)" because __tests__/copy/no-emdash-ui.test.ts
    // forbids an em dash in JSX text and its ALLOWED list is frozen and empty.
    // The em dash cannot come back without deleting that guard, so parentheses
    // are terminal here.
    //
    // The ASSERTION is unchanged and is the point of the case: the chip's text
    // span truncates and is min-width-collapsible, so a deal name wider than
    // the card ellipses INSIDE the border instead of overflowing it.
    const chipText = screen.getByText(`${LONG_CAMPAIGN} (${LONG_BRAND})`);
    expect(tokens(chipText).has("truncate")).toBe(true);
    expect(tokens(chipText).has("min-w-0")).toBe(true);
    // The full value stays reachable on hover, since the visible text is cut.
    expect(chipText.parentElement!.getAttribute("title")).toBe(
      `${LONG_CAMPAIGN} (${LONG_BRAND})`,
    );
  });

  it("keeps the rank badge and the action row intact at any column count", () => {
    renderRoster();
    const card = cards()[0];
    // The badge is a fixed-size leading atom: it must not be shrunk away when
    // the name beside it is long.
    const badge = within(card).getByLabelText(/^rank \d+$/);
    expect(tokens(badge).has("shrink-0")).toBe(true);
    // The action row wraps rather than pushing the destructive action out.
    const actionRow = within(card)
      .getByRole("button", { name: /^remove /i })
      .closest("div")!;
    expect(tokens(actionRow).has("flex-wrap")).toBe(true);
  });
});

/**
 * INVERTED, 2026-08-26 (owner, 2026-08-20). The card used to carry a
 * connected-account platform summary — "IG x5 TT x3 … 7 accounts" behind a
 * "Show connected accounts for <member>" disclosure. It is gone: platform
 * counts are not what a manager scanning a roster needs, and the assignment
 * row (phase + UGC deals) took the slot. Rather than delete the coverage, it
 * is inverted the same way the status block below is — pin that NO
 * connected-account summary of any kind renders here, so the decluttering
 * cannot silently regress by someone re-adding one to this surface.
 */
describe("OrgCreatorsRoster · the connected-account summary is gone from the card", () => {
  it("renders no accounts disclosure, however many accounts the member has", () => {
    // The fixture member carries seven accounts across four platforms.
    renderRoster();
    expect(
      screen.queryByRole("button", { name: /show connected accounts for/i }),
    ).toBeNull();
    for (const card of cards()) {
      expect(card.textContent).not.toMatch(/\d+\s*accounts?/i);
    }
  });

  it("renders no per-platform @handle chips on the card", () => {
    renderRoster();
    for (const card of cards()) {
      expect(card.textContent).not.toContain("insta_handle_number_0");
      expect(card.textContent).not.toContain("tiktok_handle_number_0");
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 3 · The selects                                                             */
/* -------------------------------------------------------------------------- */

describe("OrgCreatorsRoster · selects own their chevron in both themes", () => {
  /**
   * REWRITTEN ON PURPOSE, 2026-10-29. Owner, about native <select> dropdowns:
   * "the selector ui and the popup for selection is defualt, it hsould look
   * like the other ones across the ui for dropdown", then "the ui need to
   * match". This block used to pin the opposite: a native <select> with
   * `appearance-none` and a hand-placed chevron ("Nothing here may become a
   * <div>"). The arrow is now themed by construction, and the popup too: every
   * dropdown on the roster is the app's standard Radix one. What the old
   * guard protected is kept: a focusable, programmatically labelled control
   * with real options and exactly ONE chevron.
   */
  it("renders NO native <select> anywhere on the roster (staff with phases included)", () => {
    renderRoster({
      phaseOptions: [{ id: "p1", label: "Onboarding", sortOrder: 0 }],
      canEditPhase: true,
    });
    // Derived over the whole tree, so a native select added later is caught.
    expect(document.querySelectorAll("select")).toHaveLength(0);
    // Every dropdown it does render is a labelled combobox trigger.
    const triggers = screen.getAllByRole("combobox");
    expect(triggers.length).toBeGreaterThan(1); // sort + a phase chip
    for (const t of triggers) {
      expect(t.tagName).toBe("BUTTON");
      expect(t.getAttribute("aria-label") ?? t.id).toBeTruthy();
    }
  });

  it("gives the sort control exactly ONE chevron, and keeps it a real labelled control", () => {
    renderRoster();
    const select = screen.getByRole("combobox", { name: "Sort by" });
    expect(select).toBe(screen.getByLabelText("Sort by"));
    // Focusable and operable from the keyboard, with a programmatic label.
    expect(select.getAttribute("id")).toBe("creator-sort");
    expect(select.tagName).toBe("BUTTON");

    // One glyph, INSIDE the control (not the old ArrowUpDown + native arrow
    // pair, and not a hand-placed sibling chevron).
    expect(select.querySelectorAll("svg")).toHaveLength(1);
    expect(select.parentElement!.querySelectorAll("svg")).toHaveLength(1);
    // Room for it: the trigger spaces label and chevron apart (it replaces the
    // old pr-8), so the selected label never crowds the chevron.
    expect(tokens(select).has("justify-between")).toBe(true);
    expect(tokens(select).has("gap-2")).toBe(true);

    // Real options exist once it opens.
    expect(openOptions(select).length).toBeGreaterThan(1);
    closeOptions();
  });

  it("labels the sort control through a real <label for>, not a placeholder", () => {
    renderRoster();
    const label = document.querySelector('label[for="creator-sort"]');
    expect(label).not.toBeNull();
    expect(label!.textContent).toBe("Sort by");
  });
});

/* -------------------------------------------------------------------------- */
/* 4 · The status control is gone from the card                                */
/* -------------------------------------------------------------------------- */

/**
 * INVERTED, 2026-08-14 (owner, shipped in PR #1309, forward-merged into V2
 * the same night): "remove status, thats the light system in the tracker" —
 * the card duplicated a signal `CreatorTracker`'s Phase+Light column already
 * owns. This block used to pin the overlay-select-on-pill treatment that
 * fixed the status label painting TWICE on the card (once as the filled
 * pill, once as the native select's own selected-option text, sized to the
 * longest option and hanging off the card edge — see git history for the
 * original "ONE chip, not two" version of this block if that bug's shape is
 * ever needed again). That control no longer exists on this card at all —
 * `OrgCreatorsRosterProps` has no `statusOptions`/`onStatusChange` any more,
 * so the old tests, which relied on both, no longer even type-check. Rather
 * than delete the coverage, it is inverted: pin that NO status control of
 * any kind renders here, so the removal can't silently regress by someone
 * re-adding a status affordance to this specific surface. The equivalent
 * "one chip, not two" duplication guard for the SAME status data now belongs
 * on `CreatorTracker`'s Notes dropdown, the surface that actually renders it.
 */
describe("OrgCreatorsRoster · the status control is gone from the card", () => {
  it("renders no status combobox on any card, status assigned or not", () => {
    renderRoster({
      creators: [
        stressCreator({ id: "has-status", status: STATUS }),
        stressCreator({ id: "no-status", status: null }),
      ],
    });
    expect(
      screen.queryByRole("combobox", { name: /set status for/i }),
    ).toBeNull();
  });

  it("never renders the status label as a pill or a title attribute on the card", () => {
    renderRoster({
      creators: [stressCreator({ status: STATUS })],
    });
    // The old pill rendered the label as visible text AND as a `title`
    // attribute (for the overlay select's accessible name) — assert neither
    // survives, not just the combobox role above.
    expect(screen.queryByText(STATUS.label)).toBeNull();
    expect(screen.queryByTitle(STATUS.label)).toBeNull();
  });

  it("never renders the 'No status' empty-state face either", () => {
    renderRoster({
      creators: [stressCreator({ status: null })],
    });
    expect(screen.queryByText("No status")).toBeNull();
  });
});
