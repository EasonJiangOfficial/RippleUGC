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
 *   3. no <select> may fall back to the user agent's own dropdown arrow,
 *      because the UA draws it in the UA's colour and it does not follow the
 *      theme;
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
   * Every element inside every card, with a status ASSIGNED (so the filled
   * pill is in the tree, not just the empty-state face) and the account chips
   * expanded (so the handle chips are too). The sweep is only as good as the
   * subtree it can see.
   */
  function cardElements(): HTMLElement[] {
    renderRoster({
      creators: [stressCreator({ status: STATUS })],
      statusOptions: [STATUS],
      onStatusChange: vi.fn(),
    });
    fireEvent.click(
      screen.getByRole("button", { name: /show connected accounts for/i }),
    );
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

  it("caps the connected-accounts summary at the card width so its count label cannot escape", () => {
    renderRoster();
    const toggle = screen.getByRole("button", {
      name: /show connected accounts for/i,
    });
    const t = tokens(toggle);
    // It is a WRAPPING row of indivisible atoms; capped, it wraps to a second
    // line — uncapped, "7 ACCOUNTS" ran past its own border.
    expect(t.has("flex-wrap")).toBe(true);
    expect(t.has("max-w-full")).toBe(true);
    // …and the atoms themselves must not be squeezed into unreadable slivers.
    const summaryAtoms = Array.from(toggle.children).filter(
      (el) => el.tagName === "SPAN",
    );
    expect(summaryAtoms.length).toBeGreaterThan(0);
    for (const atom of summaryAtoms) {
      expect(tokens(atom).has("shrink-0")).toBe(true);
    }
  });

  it("ellipses a long deal chip inside the card instead of overflowing it", () => {
    renderRoster();
    const chipText = screen.getByText(`${LONG_CAMPAIGN} — ${LONG_BRAND}`);
    expect(tokens(chipText).has("truncate")).toBe(true);
    expect(tokens(chipText).has("min-w-0")).toBe(true);
    // The full value stays reachable on hover, since the visible text is cut.
    expect(chipText.parentElement!.getAttribute("title")).toBe(
      `${LONG_CAMPAIGN} — ${LONG_BRAND}`,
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

/* -------------------------------------------------------------------------- */
/* 3 · The selects                                                             */
/* -------------------------------------------------------------------------- */

describe("OrgCreatorsRoster · selects own their chevron in both themes", () => {
  it("suppresses the user-agent dropdown arrow on EVERY select it renders", () => {
    renderRoster({ statusOptions: [STATUS], onStatusChange: vi.fn() });
    const selects = Array.from(document.querySelectorAll("select"));
    expect(selects.length).toBeGreaterThan(0);
    // Derived over the whole tree, so a select added later is covered too.
    // The UA arrow is painted in the UA's own colour and does NOT follow the
    // theme, so on Night it sat dark-on-dark.
    const leaking = selects
      .filter((s) => !tokens(s).has("appearance-none"))
      .map((s) => s.getAttribute("aria-label") ?? s.id);
    expect(leaking).toEqual([]);
  });

  it("gives the sort control exactly ONE chevron, and keeps it a real labelled select", () => {
    renderRoster();
    const select = screen.getByLabelText("Sort by");
    expect(select.tagName).toBe("SELECT");
    // Still a native control: focusable and operable from the keyboard, with
    // a programmatic label. Nothing here may become a <div>.
    expect(select.getAttribute("id")).toBe("creator-sort");
    expect((select as HTMLSelectElement).options.length).toBeGreaterThan(1);

    // One glyph in the control, not the old ArrowUpDown + native arrow pair.
    const shell = select.parentElement!;
    expect(shell.querySelectorAll("svg")).toHaveLength(1);
    // Room for it, so the selected label never crowds the chevron.
    expect(tokens(select).has("pr-8")).toBe(true);
  });

  it("labels the sort control through a real <label for>, not a placeholder", () => {
    renderRoster();
    const label = document.querySelector('label[for="creator-sort"]');
    expect(label).not.toBeNull();
    expect(label!.textContent).toBe("Sort by");
  });
});

/* -------------------------------------------------------------------------- */
/* 4 · The status control shows its label once                                 */
/* -------------------------------------------------------------------------- */

describe("OrgCreatorsRoster · the status control is ONE chip, not two", () => {
  it("overlays the select on the pill so the status label is painted once", () => {
    renderRoster({
      creators: [stressCreator({ status: STATUS })],
      statusOptions: [STATUS],
      onStatusChange: vi.fn(),
    });

    const select = screen.getByRole("combobox", {
      name: /set status for/i,
    }) as HTMLSelectElement;

    // A native select paints its OWN selected-option text. Side by side with
    // the pill that is the SAME phrase twice — once filled, once outlined —
    // and the outlined one is intrinsically sized to the longest option, so
    // it was the copy hanging off the card edge. The control therefore has to
    // be transparent and stretched over the pill, never a second visible box.
    const t = tokens(select);
    expect(t.has("opacity-0")).toBe(true);
    expect(t.has("absolute")).toBe(true);
    expect(t.has("inset-0")).toBe(true);

    // The pill is still the visible face, and still carries the org colour.
    const pill = screen.getByTitle(STATUS.label);
    expect(pill.textContent).toContain(STATUS.label);
  });

  it("keeps the overlaid control fully accessible", () => {
    const onStatusChange = vi.fn();
    renderRoster({
      creators: [stressCreator({ status: STATUS })],
      statusOptions: [STATUS],
      onStatusChange,
    });

    const select = screen.getByRole("combobox", {
      name: /set status for/i,
    }) as HTMLSelectElement;
    // Real select: exposed to the a11y tree with a name, focusable, and
    // carrying every option. An `opacity-0` element is still focusable —
    // `display:none`/`hidden` would not be, which is why neither is used.
    expect(select.tagName).toBe("SELECT");
    expect(select.disabled).toBe(false);
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      "No status",
      STATUS.label,
    ]);
    select.focus();
    expect(document.activeElement).toBe(select);
  });

  it("hides the decorative face from assistive tech so the status is not read twice", () => {
    renderRoster({
      creators: [stressCreator({ status: STATUS })],
      statusOptions: [STATUS],
      onStatusChange: vi.fn(),
    });
    const pill = screen.getByTitle(STATUS.label);
    // The select above already announces the value.
    expect(pill.closest("[aria-hidden]")).not.toBeNull();
  });

  it("still shows a face when no status is set, so the control is visible at all", () => {
    renderRoster({
      creators: [stressCreator({ status: null })],
      statusOptions: [STATUS],
      onStatusChange: vi.fn(),
    });
    // Previously the bare select carried this text itself; with the select
    // transparent, something visible must take its place or the affordance
    // disappears entirely.
    expect(screen.getAllByText("No status").length).toBeGreaterThan(0);
  });
});
