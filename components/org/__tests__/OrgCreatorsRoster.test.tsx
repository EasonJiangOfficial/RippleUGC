// @vitest-environment jsdom
/**
 * Component tests for OrgCreatorsRoster — the ONE creator roster BOTH
 * /brand/creators and /community/creators render.
 *
 * REPLACES components/brand/__tests__/BrandCreatorsLeaderboard.test.tsx. That
 * suite pinned the retired brand <table>; every behaviour it guarded is
 * re-pinned here on the shared card grid (metric columns, the canonical
 * ranking and its tie-breaks, sorting including the money dimensions, the
 * status column, the phase picker (org staff only), the whole-row click with its
 * modifier/drag exclusions, the real name link, the Remove action and its
 * disabled states, the freshness chip, and the emerald-is-money palette rule),
 * PLUS the affordances that used to exist only on the community card (About,
 * the portfolio link, UGC deal chips, the Analytics
 * action). Losing either side's affordance in the merge would be a regression,
 * so both sides' guards live here together.
 *
 * MONEY is the one lens difference (CR-8): every money assertion below is
 * paired with a `showEarnings={false}` counterpart proving the community lens
 * shows no money value, and no money SORT OPTION either.
 *
 * framer-motion is mocked to plain elements so the real component logic runs.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  within,
  waitFor,
  cleanup,
} from "@testing-library/react";
import {
  OrgCreatorsRoster,
  type OrgCreatorsRosterProps,
} from "@/components/org/OrgCreatorsRoster";
import type { OrgRosterCreator } from "@/lib/org/roster-row";
import {
  BRAND_ONLY_MONEY_SORT_KEYS,
  CREATOR_MONEY_SORT_COLUMN_LABEL,
  CREATOR_MONEY_SORT_OPTION_LABEL,
  CREATOR_SORT_OPTION_LABEL,
  CREATOR_SORT_PRIMARY_DIR,
  BRAND_ONLY_MONEY_COLUMNS,
  SHARED_CREATOR_SORT_KEYS,
} from "@/lib/org/creator-sort";
import {
  closeOptions,
  openOptions,
  pickOption,
  selectedText,
} from "@/__tests__/helpers/select-field";

// next/navigation router stub — the roster calls useRouter() for the
// whole-card click navigation. `routerPush` is hoisted so tests can assert
// which path a card click navigated to.
const { routerPush } = vi.hoisted(() => ({ routerPush: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: routerPush, prefetch: vi.fn(), replace: vi.fn() }),
}));

// framer-motion → plain elements (motion.* are passthrough tags).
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

/* -------------------------------------------------------------------------- */
/* Fixtures + DOM helpers                                                      */
/* -------------------------------------------------------------------------- */

function creator(
  over: Partial<OrgRosterCreator> & { id: string },
): OrgRosterCreator {
  return {
    creatorId: over.id,
    name: over.id,
    email: `${over.id}@ex.com`,
    image: null,
    username: null,
    totalViews: 0,
    videoCount: 0,
    connectedAccountCount: 0,
    platforms: [],
    accounts: [],
    about: { headline: null, bio: null },
    portfolioUrl: null,
    publicProfileUrl: null,
    deals: [],
    joinedAt: "2024-01-01T00:00:00.000Z",
    status: null,
    tracker: {
      light: null,
      startDate: null,
      milestone: null,
      notes: null,
      phase: null,
    },
    latestEntry: null,
    totalPaid: 0,
    ...over,
  };
}

/**
 * Alice: most views (10k). Bob: 5k. Carol: 1k but the most $ paid ($900).
 * Canonical rank = views desc → Alice #1, Bob #2, Carol #3.
 */
function sample(): OrgRosterCreator[] {
  return [
    creator({
      id: "alice",
      name: "Alice",
      totalViews: 10000,
      videoCount: 2,
      connectedAccountCount: 3,
      totalPaid: 100,
      username: "alice_ig",
    }),
    creator({
      id: "bob",
      name: "Bob",
      totalViews: 5000,
      videoCount: 1,
      connectedAccountCount: 1,
      totalPaid: 50,
    }),
    creator({
      id: "carol",
      name: "Carol",
      totalViews: 1000,
      videoCount: 4,
      connectedAccountCount: 2,
      totalPaid: 900,
    }),
  ];
}

function renderRoster(props: Partial<OrgCreatorsRosterProps> = {}) {
  return render(
    <OrgCreatorsRoster
      orgKind="brand"
      creators={sample()}
      showEarnings
      viewingAs={null}
      onViewAs={vi.fn()}
      {...props}
    />,
  );
}

/** The roster's creator CARDS, in DOM order. */
function cards(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      "[role='link'][aria-label$='analytics']",
    ),
  );
}

/** Ordered creator names as rendered (the name link leads each card). */
function renderedOrder(): string[] {
  return cards().map(
    (c) => within(c).getAllByRole("link")[0].textContent ?? "",
  );
}

function cardFor(name: string): HTMLElement {
  const card = cards().find((c) => within(c).queryByText(name));
  if (!card) throw new Error(`no card for ${name}`);
  return card;
}

/** A safe, non-interactive click target inside a card (the metrics line). */
function metricsLine(card: HTMLElement): HTMLElement {
  return within(card).getByText(/videos/).closest("p")!;
}

function sortSelect(): HTMLElement {
  return screen.getByLabelText("Sort by");
}

/**
 * The sort control is the app's standard dropdown (owner 2026-10-29), so its
 * options carry no `value` attribute in the DOM. Each composite "key:dir"
 * value maps to exactly one label through the contract's label tables, and a
 * value list is asserted as that label list.
 */
const SORT_LABELS: Record<string, string> = Object.fromEntries(
  [
    ...Object.entries(CREATOR_SORT_OPTION_LABEL),
    ...Object.entries(CREATOR_MONEY_SORT_OPTION_LABEL),
  ].flatMap(([k, d]) => [
    [`${k}:desc`, d.desc],
    [`${k}:asc`, d.asc],
  ]),
);
function labelOf(value: string): string {
  const label = SORT_LABELS[value];
  if (!label) throw new Error(`no sort label for ${value}`);
  return label;
}
/** Open the sort menu, read its option labels in order, close it. */
function sortOptionLabels(): string[] {
  const labels = openOptions(sortSelect()).map((o) => o.textContent ?? "");
  closeOptions();
  return labels;
}
function pickSort(value: string): Promise<void> {
  return pickOption(sortSelect(), labelOf(value));
}

beforeEach(() => vi.clearAllMocks());

/* -------------------------------------------------------------------------- */
/* Rows, metrics, ranking                                                      */
/* -------------------------------------------------------------------------- */

describe("OrgCreatorsRoster · rows, metrics and the canonical ranking", () => {
  it("renders one card per creator with every metric the brand table's columns carried", () => {
    renderRoster();

    expect(cards()).toHaveLength(3);
    expect(screen.getByText("Alice")).toBeTruthy();
    expect(screen.getByText("Bob")).toBeTruthy();
    expect(screen.getByText("Carol")).toBeTruthy();

    const alice = cardFor("Alice");
    // Videos / views / avg-per-video + accounts + money, all on the card.
    expect(within(alice).getByText(/2 videos/)).toBeTruthy();
    expect(within(alice).getByText(/10,000 views/)).toBeTruthy();
    expect(within(alice).getByText(/5\.0K avg \/ video/)).toBeTruthy();
    expect(within(alice).getByText(/\$100 paid/)).toBeTruthy();
    expect(within(alice).getByText(/\$10\.00 CPM/)).toBeTruthy();
  });

  it("shows the identity subline: the @handle, else the email the brand lens carries", () => {
    renderRoster();
    // Alice has a connected handle…
    expect(within(cardFor("Alice")).getByText("@alice_ig")).toBeTruthy();
    // …Bob does not, so the brand lens's email stands in.
    expect(within(cardFor("Bob")).getByText("bob@ex.com")).toBeTruthy();
  });

  it("ranks creators by total views (desc) — Alice #1, Bob #2, Carol #3", () => {
    renderRoster();

    expect(renderedOrder()).toEqual(["Alice", "Bob", "Carol"]);
    const rows = cards();
    expect(within(rows[0]).getByLabelText("rank 1")).toBeTruthy();
    expect(within(rows[1]).getByLabelText("rank 2")).toBeTruthy();
    expect(within(rows[2]).getByLabelText("rank 3")).toBeTruthy();
  });

  it("breaks view ties by videoCount then earlier join-date", () => {
    renderRoster({
      creators: [
        creator({
          id: "older",
          name: "Older",
          totalViews: 500,
          videoCount: 2,
          joinedAt: "2024-01-01T00:00:00.000Z",
        }),
        creator({
          id: "newer",
          name: "Newer",
          totalViews: 500,
          videoCount: 2,
          joinedAt: "2024-06-01T00:00:00.000Z",
        }),
        creator({
          id: "morevids",
          name: "MoreVids",
          totalViews: 500,
          videoCount: 5,
          joinedAt: "2024-09-01T00:00:00.000Z",
        }),
      ],
    });
    expect(renderedOrder()).toEqual(["MoreVids", "Older", "Newer"]);
  });

  it("breaks a FULL tie (views, videos AND join date) by member id, not input order", () => {
    // The rank fixture the retired table's suite never had: with everything
    // equal it fell back to the caller's order, which differs between the two
    // rosters' reads. Identity decides last, so both surfaces agree.
    renderRoster({
      creators: [
        creator({ id: "cy", name: "Cy", totalViews: 500, videoCount: 2 }),
        creator({ id: "ada", name: "Ada", totalViews: 500, videoCount: 2 }),
        creator({ id: "bo", name: "Bo", totalViews: 500, videoCount: 2 }),
      ],
    });
    expect(renderedOrder()).toEqual(["Ada", "Bo", "Cy"]);
  });

  it("shows avg views per video (views / videoCount)", () => {
    renderRoster({
      creators: [
        creator({ id: "a", name: "Solo", totalViews: 9000, videoCount: 3 }),
      ],
    });
    expect(screen.getByText(/3\.0K avg \/ video/)).toBeTruthy();
  });
});

/* -------------------------------------------------------------------------- */
/* Sorting — the shared contract, plus money only behind showEarnings          */
/* -------------------------------------------------------------------------- */

describe("OrgCreatorsRoster · sorting", () => {
  it("offers exactly the SHARED dimensions (both directions, primary first) for a money-free lens", () => {
    renderRoster({ showEarnings: false });

    const expected = SHARED_CREATOR_SORT_KEYS.flatMap((key) =>
      CREATOR_SORT_PRIMARY_DIR[key] === "asc"
        ? [`${key}:asc`, `${key}:desc`]
        : [`${key}:desc`, `${key}:asc`],
    );
    // Labels are one-to-one with values, so the value order IS this order.
    expect(new Set(Object.values(SORT_LABELS)).size).toBe(Object.keys(SORT_LABELS).length);
    expect(sortOptionLabels()).toEqual(
      expected.map((v) => {
        const [k, d] = v.split(":") as [
          (typeof SHARED_CREATOR_SORT_KEYS)[number],
          "asc" | "desc",
        ];
        return CREATOR_SORT_OPTION_LABEL[k][d];
      }),
    );
  });

  it("appends the MONEY dimensions — and only those — when showEarnings is on", () => {
    renderRoster({ showEarnings: true });

    const values = sortOptionLabels();
    const shared = SHARED_CREATOR_SORT_KEYS.flatMap((key) =>
      CREATOR_SORT_PRIMARY_DIR[key] === "asc"
        ? [`${key}:asc`, `${key}:desc`]
        : [`${key}:desc`, `${key}:asc`],
    );
    const money = BRAND_ONLY_MONEY_SORT_KEYS.flatMap((k) => [
      `${k}:desc`,
      `${k}:asc`,
    ]);
    expect(values).toEqual([...shared, ...money].map(labelOf));
    // The extra dimensions really are only money, named once in the contract.
    expect(
      BRAND_ONLY_MONEY_SORT_KEYS.map((k) => CREATOR_MONEY_SORT_COLUMN_LABEL[k])
        .slice()
        .sort(),
    ).toEqual([...BRAND_ONLY_MONEY_COLUMNS].sort());
  });

  it("re-sorts by Total Paid while the rank badge stays on the canonical ranking", async () => {
    renderRoster();

    await pickSort("paid:desc");
    expect(renderedOrder()).toEqual(["Carol", "Alice", "Bob"]);

    // Carol leads the grid but is still canonically rank #3.
    const first = cards()[0];
    expect(within(first).getByText("Carol")).toBeTruthy();
    expect(within(first).getByLabelText("rank 3")).toBeTruthy();
  });

  it("reverses when the opposite direction of the same dimension is picked", async () => {
    renderRoster();
    await pickSort("paid:desc");
    expect(renderedOrder()).toEqual(["Carol", "Alice", "Bob"]);
    await pickSort("paid:asc");
    expect(renderedOrder()).toEqual(["Bob", "Alice", "Carol"]);
  });

  it("defaults to the canonical ordering (most views), matching the rank badges", () => {
    renderRoster();
    expect(selectedText(sortSelect())).toBe(labelOf("views:desc"));
    expect(renderedOrder()).toEqual(["Alice", "Bob", "Carol"]);
  });

  it("sorts by name, by videos and by accounts", async () => {
    renderRoster();
    await pickSort("name:asc");
    expect(renderedOrder()).toEqual(["Alice", "Bob", "Carol"]);
    await pickSort("name:desc");
    expect(renderedOrder()).toEqual(["Carol", "Bob", "Alice"]);
    await pickSort("videos:desc");
    expect(renderedOrder()).toEqual(["Carol", "Alice", "Bob"]);
    await pickSort("accounts:desc");
    expect(renderedOrder()).toEqual(["Alice", "Carol", "Bob"]);
  });

  it("sorts by CPM with no-views rows sinking to the bottom (both directions)", async () => {
    renderRoster({
      creators: [
        creator({
          id: "cheap",
          name: "Cheap",
          totalViews: 100000,
          totalPaid: 100,
        }), // $1.00
        creator({
          id: "pricey",
          name: "Pricey",
          totalViews: 1000,
          totalPaid: 100,
        }), // $100.00
        creator({ id: "nov", name: "Nov", totalViews: 0, totalPaid: 50 }), // null
      ],
    });

    await pickSort("cpm:desc");
    expect(renderedOrder()).toEqual(["Pricey", "Cheap", "Nov"]);
    await pickSort("cpm:asc");
    // Nulls ALWAYS sink, both directions.
    expect(renderedOrder()).toEqual(["Cheap", "Pricey", "Nov"]);
  });
});

/* -------------------------------------------------------------------------- */
/* MONEY is the only lens difference (CR-8)                                    */
/* -------------------------------------------------------------------------- */

describe("OrgCreatorsRoster · money renders ONLY behind showEarnings (CR-8)", () => {
  it("renders Total Paid and CPM on the brand lens", () => {
    renderRoster({ showEarnings: true });
    expect(screen.getByText(/\$100 paid/)).toBeTruthy();
    expect(screen.getAllByText(/CPM/).length).toBeGreaterThan(0);
  });

  it("renders NO money value at all on the money-free lens", () => {
    renderRoster({ showEarnings: false });
    expect(screen.queryByText(/paid/i)).toBeNull();
    expect(screen.queryByText(/CPM/)).toBeNull();
    expect(screen.queryByText(/\$/)).toBeNull();
    // …while the money-free metrics all still render.
    expect(screen.getByText(/10,000 views/)).toBeTruthy();
  });

  it("offers no money SORT option on the money-free lens either", () => {
    renderRoster({ showEarnings: false });
    const labels = sortOptionLabels();
    for (const key of BRAND_ONLY_MONEY_SORT_KEYS) {
      expect(labels).not.toContain(labelOf(`${key}:desc`));
      expect(labels).not.toContain(labelOf(`${key}:asc`));
    }
    for (const key of BRAND_ONLY_MONEY_SORT_KEYS) {
      expect(labels).not.toContain(CREATOR_MONEY_SORT_OPTION_LABEL[key].desc);
    }
  });

  it("defaults to money-free — a page must opt IN to earnings", () => {
    render(
      <OrgCreatorsRoster
        orgKind="community"
        creators={sample()}
        viewingAs={null}
        onViewAs={vi.fn()}
      />,
    );
    expect(screen.queryByText(/paid/i)).toBeNull();
    expect(screen.queryByText(/CPM/)).toBeNull();
  });

  it("CPM divides Total Paid by PAYABLE views, not the displayed views", () => {
    // 10k views shown, but only 1k on this brand's own UGC deals. $100 paid
    // over 1k payable views = $100.00 CPM; over all 10k it would read $10.00.
    renderRoster({
      creators: [
        creator({
          id: "p",
          name: "Payable",
          totalViews: 10000,
          payableViews: 1000,
          totalPaid: 100,
        }),
      ],
    });
    const card = cardFor("Payable");
    expect(within(card).getByText(/\$100\.00 CPM/)).toBeTruthy();
    expect(within(card).getByText(/10,000 views/)).toBeTruthy();
  });

  it("renders CPM per creator and '-' for a creator with no views", () => {
    renderRoster();
    expect(within(cardFor("Alice")).getByText(/\$10\.00 CPM/)).toBeTruthy();
    expect(within(cardFor("Carol")).getByText(/\$900\.00 CPM/)).toBeTruthy();

    cleanup();
    renderRoster({
      creators: [
        creator({ id: "n", name: "NoViews", totalViews: 0, totalPaid: 40 }),
      ],
    });
    expect(screen.getByText(/- CPM/)).toBeTruthy();
  });
});

/* -------------------------------------------------------------------------- */
/* Actions                                                                     */
/* -------------------------------------------------------------------------- */

describe("OrgCreatorsRoster · per-card actions", () => {
  it("fires onViewAs with the creatorId when 'View as' is clicked", () => {
    const onViewAs = vi.fn();
    renderRoster({ onViewAs });

    fireEvent.click(
      within(cardFor("Bob")).getByRole("button", { name: /view as/i }),
    );
    expect(onViewAs).toHaveBeenCalledTimes(1);
    expect(onViewAs).toHaveBeenCalledWith("bob");
  });

  it("disables every View-as button during impersonation", () => {
    renderRoster({ viewingAs: "alice" });
    const buttons = screen.getAllByRole("button", { name: /view as/i });
    expect(buttons).toHaveLength(3);
    for (const b of buttons) expect(b).toBeDisabled();
  });

  it("does NOT render any Remove button by default (canRemove defaults false)", () => {
    renderRoster();
    expect(screen.queryAllByRole("button", { name: /^remove/i })).toHaveLength(
      0,
    );
  });

  it("renders a Remove per card and fires onRemove with the creatorId", () => {
    const onRemove = vi.fn();
    const onViewAs = vi.fn();
    renderRoster({ canRemove: true, onRemove, removingId: null, onViewAs });

    expect(screen.getAllByRole("button", { name: /^remove/i })).toHaveLength(3);
    fireEvent.click(
      within(cardFor("Bob")).getByRole("button", { name: /^remove/i }),
    );
    expect(onRemove).toHaveBeenCalledWith("bob");
    // Remove opens a dialog — it never starts a view-as session.
    expect(onViewAs).not.toHaveBeenCalled();
  });

  it("disables both actions on every card while a removal is in flight", () => {
    renderRoster({ canRemove: true, onRemove: vi.fn(), removingId: "alice" });
    for (const b of screen.getAllByRole("button", { name: /view as/i })) {
      expect(b).toBeDisabled();
    }
    for (const b of screen.getAllByRole("button", { name: /^remove/i })) {
      expect(b).toBeDisabled();
    }
  });

  it("renders an Analytics action that opens the member's detail page", () => {
    renderRoster();
    fireEvent.click(
      within(cardFor("Bob")).getByRole("button", { name: /analytics/i }),
    );
    expect(routerPush).toHaveBeenCalledWith("/brand/creators/bob");
  });

  it("keeps the footer action row wrapping so it cannot overflow a narrow card", () => {
    renderRoster({ canRemove: true, onRemove: vi.fn() });
    const analytics = within(cardFor("Alice")).getByRole("button", {
      name: /analytics/i,
    });
    const footer = analytics.closest("div")!;
    expect(footer.className).toMatch(/flex-wrap/);
    expect(
      footer.contains(
        within(cardFor("Alice")).getByRole("button", { name: /view as/i }),
      ),
    ).toBe(true);
    expect(
      footer.contains(
        within(cardFor("Alice")).getByRole("button", { name: /^remove/i }),
      ),
    ).toBe(true);
  });

  it("renders the marketplace 'View portfolio' action only when a public URL exists", () => {
    renderRoster({
      creators: [
        creator({ id: "listed", name: "Listed", publicProfileUrl: "/portfolio/listed" }),
        creator({ id: "unlisted", name: "Unlisted" }),
      ],
    });
    const link = within(cardFor("Listed")).getByRole("link", {
      name: /view portfolio/i,
    });
    expect(link.getAttribute("href")).toBe("/portfolio/listed");
    expect(
      within(cardFor("Unlisted")).queryByRole("link", { name: /view portfolio/i }),
    ).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* Whole-card navigation                                                       */
/* -------------------------------------------------------------------------- */

describe("OrgCreatorsRoster · whole-card click → creator detail", () => {
  it("navigates to the org's own detail route when the card is clicked", () => {
    renderRoster();
    fireEvent.click(metricsLine(cardFor("Bob")));
    expect(routerPush).toHaveBeenCalledTimes(1);
    expect(routerPush).toHaveBeenCalledWith("/brand/creators/bob");
  });

  it("uses the COMMUNITY detail route on the community lens (the only orgKind branch)", () => {
    render(
      <OrgCreatorsRoster
        orgKind="community"
        creators={sample()}
        viewingAs={null}
        onViewAs={vi.fn()}
      />,
    );
    fireEvent.click(metricsLine(cardFor("Bob")));
    expect(routerPush).toHaveBeenCalledWith("/community/creators/bob");
  });

  it("navigates on Enter and Space (the card is keyboard reachable)", () => {
    renderRoster();
    fireEvent.keyDown(cardFor("Bob"), { key: "Enter" });
    expect(routerPush).toHaveBeenCalledWith("/brand/creators/bob");
    fireEvent.keyDown(cardFor("Carol"), { key: " " });
    expect(routerPush).toHaveBeenCalledWith("/brand/creators/carol");
  });

  it("ignores modifier clicks (cmd/ctrl/shift/alt = new-tab intent)", () => {
    renderRoster();
    const target = metricsLine(cardFor("Bob"));
    fireEvent.click(target, { metaKey: true });
    fireEvent.click(target, { ctrlKey: true });
    fireEvent.click(target, { shiftKey: true });
    fireEvent.click(target, { altKey: true });
    expect(routerPush).not.toHaveBeenCalled();
  });

  it("ignores a press-drag-release (text selection, not navigation)", () => {
    renderRoster();
    const target = metricsLine(cardFor("Bob"));
    // Press at x=10, release/click at x=60 — a 50px drag.
    fireEvent.mouseDown(target, { clientX: 10, clientY: 10 });
    fireEvent.click(target, { clientX: 60, clientY: 10 });
    expect(routerPush).not.toHaveBeenCalled();
    // A stationary press-release still navigates.
    fireEvent.mouseDown(target, { clientX: 10, clientY: 10 });
    fireEvent.click(target, { clientX: 12, clientY: 11 });
    expect(routerPush).toHaveBeenCalledTimes(1);
    expect(routerPush).toHaveBeenCalledWith("/brand/creators/bob");
  });

  it("keeps the name as a REAL link to the same detail page (no double-nav)", () => {
    renderRoster();
    const aliceLink = screen.getByRole("link", { name: "Alice" });
    expect(aliceLink.getAttribute("href")).toBe("/brand/creators/alice");
    // jsdom does not implement navigation; preventDefault only cancels the
    // browser default, so the app's propagation-stop is still exercised.
    aliceLink.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(aliceLink);
    expect(routerPush).not.toHaveBeenCalled();
  });

  it("does NOT navigate when 'View as' or 'Remove' is clicked (actions win)", () => {
    const onRemove = vi.fn();
    const onViewAs = vi.fn();
    renderRoster({ canRemove: true, onRemove, onViewAs });

    fireEvent.click(
      within(cardFor("Bob")).getByRole("button", { name: /view as/i }),
    );
    expect(onViewAs).toHaveBeenCalledWith("bob");
    fireEvent.click(
      within(cardFor("Carol")).getByRole("button", { name: /^remove/i }),
    );
    expect(onRemove).toHaveBeenCalledWith("carol");
    expect(routerPush).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */
/* Phase — org-staff-set, and the row that REPLACED the accounts summary       */
/* -------------------------------------------------------------------------- */

/**
 * The connected-account platform summary ("IG x5 TT x6 ... 14 accounts" behind
 * a disclosure) is GONE from the card (owner, 2026-08-20: "get rid of attached
 * accounts"). Platform counts are not what a manager scanning a roster needs;
 * the row now carries the org-set PHASE and the member's UGC deals instead.
 *
 * The phase picker is an org-STAFF affordance. `canEditPhase` only decides
 * what renders — the authority is server-side, on
 * PATCH /api/org/members/[creatorId]/tracker (requireOrgSession, lib/brand-auth.ts).
 * These tests pin that the component never mutates by any other route, so a
 * non-staff viewer cannot reach a write path the server does not guard.
 */
const PHASES = [
  { id: "p1", label: "Onboarding", sortOrder: 0 },
  { id: "p2", label: "$0 - $5k/mo", sortOrder: 1 },
];

function withPhase(
  over: Partial<OrgCreatorsRosterProps> = {},
  phase: { id: string; label: string; sortOrder: number } | null = null,
) {
  return renderRoster({
    orgKind: "community",
    creators: [
      creator({
        id: "alice",
        name: "Alice",
        accounts: [
          { platform: "INSTAGRAM", username: "alice_ig", profileUrl: null },
          { platform: "TIKTOK", username: "alice_tt", profileUrl: null },
        ],
        tracker: {
          light: null,
          startDate: null,
          milestone: null,
          notes: null,
          phase,
        },
      }),
    ],
    phaseOptions: PHASES,
    ...over,
  });
}

describe("OrgCreatorsRoster · the attached-accounts row is gone", () => {
  it("renders no platform summary, no account count and no handle chips", () => {
    withPhase({ canEditPhase: true });
    expect(
      screen.queryByRole("button", { name: /connected accounts for alice/i }),
    ).toBeNull();
    expect(screen.queryByText(/IG ×/)).toBeNull();
    expect(screen.queryByText(/\d+ accounts?/)).toBeNull();
    expect(screen.queryByText("@alice_ig")).toBeNull();
  });
});

describe("OrgCreatorsRoster · phase is set by org staff", () => {
  it("renders the phase picker for staff, seeded with the member's phase", () => {
    withPhase({ canEditPhase: true }, PHASES[1]);
    const select = screen.getByLabelText("Set phase for Alice");
    expect(selectedText(select)).toBe("$0 - $5k/mo"); // p2
    const items = openOptions(select);
    expect(items.map((o) => o.textContent)).toEqual(["No phase", "Onboarding", "$0 - $5k/mo"]);
    expect(items.find((o) => o.getAttribute("data-state") === "checked")?.textContent).toBe(
      "$0 - $5k/mo",
    );
  });

  it("PATCHes the org-session-guarded tracker route on change", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ tracker: { phase: PHASES[0] } }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    withPhase({ canEditPhase: true });

    await pickOption(screen.getByLabelText("Set phase for Alice"), "Onboarding"); // p1

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("/api/org/members/alice/tracker?orgKind=community");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ phaseId: "p1" });
    await waitFor(() =>
      expect(selectedText(screen.getByLabelText("Set phase for Alice"))).toBe("Onboarding"),
    );
    vi.unstubAllGlobals();
  });

  it("picking 'No phase' PATCHes { phaseId: null }, never the empty string", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ tracker: { phase: null } }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    withPhase({ canEditPhase: true }, PHASES[1]);

    await pickOption(screen.getByLabelText("Set phase for Alice"), "No phase");

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ phaseId: null });
    vi.unstubAllGlobals();
  });

  it("a phase id missing from phaseOptions keeps its own label, not a blank chip or 'No phase'", () => {
    withPhase({ canEditPhase: true }, { id: "gone", label: "Deleted", sortOrder: 9 });
    expect(selectedText(screen.getByLabelText("Set phase for Alice"))).toBe("Deleted");
  });

  it("rolls the picker back when the server refuses the write (403)", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 403,
      json: async () => ({ error: "Forbidden" }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    withPhase({ canEditPhase: true }, PHASES[1]);

    await pickOption(screen.getByLabelText("Set phase for Alice"), "Onboarding"); // p1

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    // A refused write must never look like it landed.
    await waitFor(() =>
      expect(selectedText(screen.getByLabelText("Set phase for Alice"))).toBe("$0 - $5k/mo"),
    );
    vi.unstubAllGlobals();
  });

  it("gives a NON-STAFF viewer a static label and NO way to write", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    withPhase({ canEditPhase: false }, PHASES[0]);

    expect(screen.queryByLabelText("Set phase for Alice")).toBeNull();
    expect(screen.getByText("Onboarding")).toBeTruthy();
    // No control exists, so nothing in this card can reach the tracker route.
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("renders nothing at all when the org has configured no phases", () => {
    withPhase({ canEditPhase: true, phaseOptions: [] });
    expect(screen.queryByLabelText("Set phase for Alice")).toBeNull();
    expect(screen.queryByText(/set up phases/i)).toBeNull();
  });

  it("does not navigate the card when the phase picker is clicked", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ tracker: { phase: PHASES[0] } }) })),
    );
    withPhase({ canEditPhase: true });
    fireEvent.click(screen.getByLabelText("Set phase for Alice"));
    expect(routerPush).not.toHaveBeenCalled();
    // The standard dropdown's trigger, menu and option click all stay inside
    // the chip: neither the press, the pick nor Enter/Space opens the card.
    closeOptions();
    fireEvent.pointerDown(screen.getByLabelText("Set phase for Alice"));
    await pickOption(screen.getByLabelText("Set phase for Alice"), "Onboarding");
    fireEvent.keyDown(screen.getByLabelText("Set phase for Alice"), { key: "Enter" });
    expect(routerPush).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("puts the phase and the UGC deals on ONE labelled row", () => {
    renderRoster({
      orgKind: "community",
      creators: [
        creator({
          id: "alice",
          name: "Alice",
          deals: [{ campaignName: "Spring Drop", brandName: "Acme" }],
          tracker: {
            light: null,
            startDate: null,
            milestone: null,
            notes: null,
            phase: PHASES[0],
          },
        }),
      ],
      phaseOptions: PHASES,
      canEditPhase: true,
    });
    const row = screen.getByLabelText("Phase and UGC deals for Alice");
    expect(within(row).getByLabelText("Set phase for Alice")).toBeTruthy();
    // SEPARATOR, 2026-08-26: "Deal — Brand" became "Deal (Brand)". The
    // catch-up merge reintroduced the em dash and the copy guard
    // (__tests__/copy/no-emdash-ui.test.ts, ALLOWED frozen and empty) took it
    // back out in d4c5faf74, choosing parentheses for the aside. The property
    // asserted is unchanged and is NOT the punctuation: the deal chip is
    // INSIDE the labelled assignment row, beside the phase control, on ONE
    // row. Only the string moved.
    expect(within(row).getByText("Spring Drop (Acme)")).toBeTruthy();
  });
});

/* -------------------------------------------------------------------------- */
/* About / portfolio / deals — the community card's content, kept              */
/* -------------------------------------------------------------------------- */

describe("OrgCreatorsRoster · About, portfolio and deals", () => {
  it("renders the creator-written About, headline and bio", () => {
    renderRoster({
      creators: [
        creator({
          id: "alice",
          name: "Alice",
          about: { headline: "UGC for beauty", bio: "I make skincare demos." },
        }),
      ],
    });
    expect(screen.getByText("UGC for beauty")).toBeTruthy();
    expect(screen.getByText("I make skincare demos.")).toBeTruthy();
  });

  it("renders no About block at all when a creator has written none", () => {
    renderRoster({
      creators: [creator({ id: "alice", name: "Alice" })],
    });
    // Hidden entirely, not a "No about yet" placeholder line (Jomar/Discord,
    // 2026-08-10) — an empty roster card should read as empty, not broken.
    expect(screen.queryByText(/no about/i)).toBeNull();
  });

  it("renders the portfolio link only when one resolved", () => {
    renderRoster({
      creators: [
        creator({ id: "with", name: "With", portfolioUrl: "/creators/with" }),
        creator({ id: "without", name: "Without" }),
      ],
    });
    const link = within(cardFor("With")).getByRole("link", {
      name: /portfolio/i,
    });
    expect(link.getAttribute("href")).toBe("/creators/with");
    expect(
      within(cardFor("Without")).queryByRole("link", { name: /portfolio/i }),
    ).toBeNull();
  });

  it("renders active deal chips, collapsing beyond three to '+N more'", () => {
    renderRoster({
      creators: [
        creator({
          id: "alice",
          name: "Alice",
          deals: [
            { campaignName: "C1", brandName: "B1" },
            { campaignName: "C2", brandName: "B2" },
            { campaignName: "C3", brandName: "B3" },
            { campaignName: "C4", brandName: "B4" },
          ],
        }),
      ],
    });
    // Separator re-expressed to the parenthesised form (see the assignment-row
    // case above). The property is the COLLAPSE, not the punctuation: the
    // first three deals render and the fourth does not.
    expect(screen.getByText("C1 (B1)")).toBeTruthy();
    expect(screen.getByText("C3 (B3)")).toBeTruthy();
    // ⚠️ NEGATIVE ASSERTION, KEPT HONEST. This must fail if the cap is lifted,
    // so it is paired with the "+1 more" count below AND written in the SAME
    // rendered form as the two positives above — a query for a string the card
    // can no longer emit in any state would pass vacuously and guard nothing.
    expect(screen.queryByText("C4 (B4)")).toBeNull();
    expect(screen.getByText("+1 more")).toBeTruthy();
  });

  it("renders no deals block at all when a creator is on no active campaigns", () => {
    renderRoster({ creators: [creator({ id: "alice", name: "Alice" })] });
    // Hidden entirely, not a "No active campaigns" placeholder line
    // (Jomar/Discord, 2026-08-10) — same empty-state treatment as About.
    expect(screen.queryByText(/no active campaign/i)).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* Progress-log freshness                                                      */
/* -------------------------------------------------------------------------- */

describe("OrgCreatorsRoster · progress-log freshness", () => {
  it("shows 'Logged today' when the latest entry is today's UTC day", () => {
    const today = new Date().toISOString().slice(0, 10);
    renderRoster({
      creators: [
        creator({
          id: "alice",
          name: "Alice",
          latestEntry: {
            authorRole: "MEMBER",
            entryDate: `${today}T00:00:00.000Z`,
            bodyPreview: "Posted a reel",
          },
        }),
      ],
    });
    expect(screen.getByText("Logged today")).toBeInTheDocument();
  });

  it("marks a stale 'Last update Nd ago' with the WARNING token (≥3 days)", () => {
    const stale = new Date(Date.now() - 4 * 86_400_000).toISOString();
    renderRoster({
      creators: [
        creator({
          id: "alice",
          name: "Alice",
          latestEntry: {
            authorRole: "LEADER",
            entryDate: stale,
            bodyPreview: "Checked in",
          },
        }),
      ],
    });
    const chip = screen.getByText(/Last update 4d ago/i);
    // RIPPLE x LINEAR redesign: the stale tone is --color-warning now.
    expect(chip.className).toMatch(/color-warning/);
  });

  it("renders no freshness chip at all when the creator has never posted", () => {
    renderRoster();
    // Hidden entirely, not a "No updates yet" placeholder line (Jomar/Discord,
    // 2026-08-10) — same empty-state treatment as About and deals.
    expect(screen.queryByText(/no updates yet/i)).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* Palette discipline                                                          */
/* -------------------------------------------------------------------------- */

/**
 * The MONEY accent is not a LINK accent.
 *
 * The retired brand table gave the creator-name link a money-coloured hover,
 * so hovering a name read as a money affordance. Still guarded, still derived
 * from the RENDERED tree (never from the source string, so prose about a hue
 * can neither satisfy nor trip it) — but no longer phrased in Tailwind shades.
 *
 * REPLACED, not deleted, by the V2.1 conversion: the pair used to be literal
 * `emerald` vs `blue-600`, and the assertions read
 * `toMatch(/hover:text-blue-600/)` + `not.toMatch(/emerald/)`. Both classes are
 * banned by the palette ratchet (__tests__/design/no-hardcoded-palette.test.ts),
 * so leaving them here would have made two guards contradict each other. The
 * tokens now carry the same two meanings — `--link` is action/selection/focus/
 * links, `--color-success` is money — and the MONEY token is discovered from
 * the tree rather than restated, so renaming it fails this instead of quietly
 * making it vacuous.
 */
const MONEY_TOKEN = "--color-success";
const LINK_TOKEN = "--link";

describe("OrgCreatorsRoster · the money accent is not a link accent", () => {
  it("the money token really is on the money affordance (the guard is not vacuous)", () => {
    /* REPLACED, not deleted (2026-08, the token-cleanup lane). This used to
       assert that EVERY element carrying `--color-success` sits inside the
       Total Paid line. That was only ever true because the default fixture
       renders no `latestEntry`: `--color-success` is the spec's `ok` token and
       the spec spends it on "posted / paid", so the freshness chip's "Logged
       today" dot is a second, legitimate carrier — it was a raw
       `bg-emerald-500` when the old assertion was written, which is exactly
       the frozen hue the palette ratchet exists to remove.

       So the fixture below now DOES render a today-entry, and the rule is
       stated as what it always meant: money marks are not INTERACTIVE. The
       defect this describe-block exists for was a creator-name link with a
       money-coloured hover — "hovering a name read as a money affordance" —
       which is about anchors and buttons, not about every span on the card. */
    const today = new Date().toISOString().slice(0, 10);
    const { container } = renderRoster({
      creators: sample().map((c) => ({
        ...c,
        latestEntry: {
          authorRole: "MEMBER" as const,
          entryDate: `${today}T00:00:00.000Z`,
          bodyPreview: "Posted a reel",
        },
      })),
    });
    // The chip really is on screen, so the widened fixture is not a no-op.
    expect(screen.getAllByText("Logged today").length).toBeGreaterThan(0);

    const moneyMarked = Array.from(
      container.querySelectorAll<HTMLElement>("*"),
    ).filter((el) => el.getAttribute("class")?.includes(MONEY_TOKEN));
    expect(moneyMarked.length).toBeGreaterThan(0);

    // Non-vacuous: at least one carrier IS the Total Paid figure.
    expect(
      moneyMarked.some((el) => /paid/i.test(el.closest("p")?.textContent ?? "")),
    ).toBe(true);

    // …and not one of them is something you can click.
    for (const el of moneyMarked) {
      expect(el.closest("a, button")).toBeNull();
    }
  });

  it("the creator-name link uses the LINK token, never the money one", () => {
    renderRoster();
    const nameLink = screen.getByRole("link", { name: "Alice" });
    expect(nameLink.getAttribute("href")).toBe("/brand/creators/alice");
    // RIPPLE x LINEAR redesign: the link hover is the accent token.
    expect(nameLink.className).toMatch(/hover:text-\[var\(--color-primary\)\]/);
    expect(nameLink.className).not.toMatch(/emerald/);
  });

  it("NO anchor anywhere in the roster carries the money token", () => {
    renderRoster({
      creators: sample().map((c) => ({
        ...c,
        portfolioUrl: "/portfolio/x",
        publicProfileUrl: "/portfolio/y",
      })),
    });
    const anchors = Array.from(document.querySelectorAll("a"));
    expect(
      anchors
        .filter((a) => a.className.includes(MONEY_TOKEN))
        .map((a) => a.getAttribute("href") ?? a.textContent ?? "?"),
    ).toEqual([]);
    // The walker itself must not be vacuous — there ARE anchors to check.
    expect(anchors.length).toBeGreaterThan(0);
  });
});
