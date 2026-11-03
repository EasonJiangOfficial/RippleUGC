// @vitest-environment jsdom
/**
 * CROSS-SURFACE CREATOR-ROSTER PARITY (owner: "there should be the same
 * options on all the components… whenever I mention changing the brand or the
 * community side, I often want it applied to BOTH sides").
 *
 * /brand/creators and /community/creators are the SAME FEATURE, so under the
 * owner's rule they must look and behave the same.
 *
 * ┌── THE GAP THIS FILE USED TO CARRY, NOW CLOSED ────────────────────────────┐
 * │ The two rosters used to render different CONTAINERS: brand a sortable     │
 * │ <table> (components/brand/BrandCreatorsLeaderboard), community a card     │
 * │ grid inlined in its page. This file tracked that as an `it.todo` — a      │
 * │ guard that CANNOT FAIL, which this repo rightly treats as worse than no   │
 * │ guard. It was blocked on the two roster APIs returning different          │
 * │ payloads. Those were converged first (lib/org/roster-row.ts), the         │
 * │ container followed (components/org/OrgCreatorsRoster), and the `it.todo`  │
 * │ is REPLACED by the behavioural guard at the bottom of this file: both     │
 * │ PAGES are rendered over the SAME roster rows and their rendered           │
 * │ affordances are compared set-for-set.                                     │
 * └──────────────────────────────────────────────────────────────────────────┘
 *
 * Everything pinned here is DERIVED — from the shared contracts
 * (lib/org/creator-sort.ts, lib/org/roster-row.ts), from the page SOURCE
 * (comments stripped, so prose about a fork is never mistaken for one), or from
 * the RENDERED trees of the two real pages. Nothing is a restated list.
 *
 * The ONLY sanctioned divergence is MONEY (Total Paid / CPM), because the
 * community roster is money-free by design (CR-8). That exception is named once
 * — `BRAND_ONLY_MONEY_COLUMNS` / `BRAND_ONLY_MONEY_SORT_KEYS` in
 * lib/org/creator-sort.ts and `BRAND_ONLY_MONEY_FIELDS` in lib/org/roster-row.ts
 * — and read from there, so extending it is a deliberate edit to a shared
 * contract.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  cleanup,
  waitFor,
  fireEvent,
  within,
} from "@testing-library/react";
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";
import {
  BRAND_ONLY_MONEY_COLUMNS,
  BRAND_ONLY_MONEY_SORT_KEYS,
  CREATOR_MONEY_SORT_COLUMN_LABEL,
  CREATOR_MONEY_SORT_OPTION_LABEL,
  CREATOR_SORT_OPTION_LABEL,
  CREATOR_SORT_PRIMARY_DIR,
  SHARED_CREATOR_SORT_KEYS,
  rankByCanonicalOrder,
} from "@/lib/org/creator-sort";
import {
  BRAND_ONLY_MONEY_FIELDS,
  type OrgRosterCreator,
} from "@/lib/org/roster-row";
import { closeOptions, openOptions, pickOption } from "@/__tests__/helpers/select-field";

/**
 * The sort control is the app's standard dropdown (owner 2026-10-29), whose
 * options carry no `value` attribute in the DOM. The contract's label tables
 * are one-to-one with the composite "key:dir" values, so the value list is
 * read back through them: open, read labels, close, map each to its value.
 */
const SORT_VALUE_BY_LABEL = new Map<string, string>(
  [
    ...Object.entries(CREATOR_SORT_OPTION_LABEL),
    ...Object.entries(CREATOR_MONEY_SORT_OPTION_LABEL),
  ].flatMap(([k, d]) => [
    [d.desc, `${k}:desc`],
    [d.asc, `${k}:asc`],
  ]),
);
function sortOptions(trigger: HTMLElement): { values: string[]; labels: string[] } {
  const labels = openOptions(trigger).map((o) => o.textContent ?? "");
  closeOptions();
  const values = labels.map((l) => {
    const v = SORT_VALUE_BY_LABEL.get(l);
    if (!v) throw new Error(`sort option "${l}" is not in the contract`);
    return v;
  });
  return { values, labels };
}
function sortLabelOf(value: string): string {
  const hit = [...SORT_VALUE_BY_LABEL].find(([, v]) => v === value);
  if (!hit) throw new Error(`no sort label for ${value}`);
  return hit[0];
}

const REPO_ROOT = path.join(__dirname, "..", "..");

/** Strip `//`-to-EOL and block comments so prose never counts as code. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function pageSource(rel: string): string {
  return stripComments(readFileSync(path.join(REPO_ROOT, rel), "utf8"));
}

vi.mock("framer-motion", () => {
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            whileHover,
            ...rest
          } = props;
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

const { routerPush } = vi.hoisted(() => ({ routerPush: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: routerPush, prefetch: vi.fn(), replace: vi.fn() }),
}));

const { stableToast } = vi.hoisted(() => ({
  stableToast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => stableToast }));

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

// The shared invite card is mounted for real on both pages; it is irrelevant
// to the roster, so it renders as a marker here.
vi.mock("@/components/org/OrgInviteCreatorsCard", () => ({
  OrgInviteCreatorsCard: ({ orgKind }: { orgKind: string }) => (
    <div data-testid="invite-card">{orgKind}</div>
  ),
}));
vi.mock("@/components/brand/RemoveCreatorDialog", () => ({
  RemoveCreatorDialog: () => null,
}));
// chart-kit pulls recharts in; the brand page only needs its formatters here.
vi.mock("@/app/community/dashboard/charts/chart-kit", () => ({
  ACCENT: { members: "#111", videos: "#222", views: "#333", earnings: "#444" },
  fmtCompact: (n: number) => String(n),
  fmtCurrency: (n: number) => `$${n}`,
}));

import BrandCreatorsPage from "@/app/brand/creators/page";
import CommunityCreatorsPage from "@/app/community/creators/page";

/* -------------------------------------------------------------------------- */
/* Fixtures: ONE roster row, served to BOTH pages                              */
/* -------------------------------------------------------------------------- */

/**
 * A row in the SHARED roster contract. `money: false` produces exactly what the
 * community lens emits (no `totalPaid` KEY at all — CR-8).
 */
function row(
  over: Partial<OrgRosterCreator> & { id: string },
  money = true,
): OrgRosterCreator {
  const base: OrgRosterCreator = {
    creatorId: over.id,
    name: over.id,
    email: money ? `${over.id}@ex.com` : null,
    image: null,
    username: "handle",
    totalViews: 10,
    videoCount: 2,
    connectedAccountCount: 1,
    platforms: ["INSTAGRAM"],
    accounts: [
      { platform: "INSTAGRAM", username: "handle", profileUrl: null },
    ],
    about: { headline: "Headline", bio: "Bio" },
    portfolioUrl: "/portfolio/portfolio",
    publicProfileUrl: "/portfolio/public",
    deals: [{ campaignName: "Campaign", brandName: "Brand" }],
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
    ...over,
  };
  if (money) base.totalPaid = over.totalPaid ?? 5;
  else delete base.totalPaid;
  return base;
}

/** Stub every GET both pages make on mount, serving `rows` as the roster. */
function stubFetch(rows: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("/creators")) {
        return { ok: true, json: async () => ({ creators: rows }) };
      }
      if (u.includes("member-statuses")) {
        return { ok: true, json: async () => ({ statuses: [] }) };
      }
      if (u.includes("tracker-phases")) {
        return { ok: true, json: async () => ({ phases: [] }) };
      }
      return { ok: true, json: async () => ({}) };
    }),
  );
}

const LENSES = [
  { kind: "brand" as const, Page: BrandCreatorsPage, money: true },
  { kind: "community" as const, Page: CommunityCreatorsPage, money: false },
];

/** The roster's creator CARDS in the currently-rendered page. */
function cards(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      "[role='link'][aria-label$='analytics']",
    ),
  );
}

/**
 * Three creators whose canonical ranking (views desc) is deliberately the
 * REVERSE of their alphabetical order, so a rank that silently tracked the
 * current sort position would be caught.
 */
const RANK_FIXTURE = [
  { id: "ada", views: 10 },
  { id: "bo", views: 20 },
  { id: "cy", views: 30 },
] as const;

/** The rank each of them must hold, computed from the SHARED contract. */
const EXPECTED_RANK = new Map(
  rankByCanonicalOrder(
    RANK_FIXTURE.map((c) => ({
      id: c.id,
      totalViews: c.views,
      videoCount: 2,
      joinedAt: "2024-01-01T00:00:00.000Z",
    })),
  ).map((r) => [r.id, r.rank]),
);

beforeEach(() => {
  vi.unstubAllGlobals();
  routerPush.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/* -------------------------------------------------------------------------- */
/* THE CONTAINER — one component, both pages                                   */
/* -------------------------------------------------------------------------- */

describe("Creator-roster parity · ONE roster component, rendered by both pages", () => {
  const ROSTER_PAGES = [
    "app/brand/creators/page.tsx",
    "app/community/creators/page.tsx",
  ] as const;

  it.each(ROSTER_PAGES)("%s mounts the SHARED roster component", (rel) => {
    const src = pageSource(rel);
    expect(src).toContain("@/components/org/OrgCreatorsRoster");
    expect(src).toContain("<OrgCreatorsRoster");
    // …and carries no private roster of its own any more.
    expect(src).not.toContain("components/brand/BrandCreatorsLeaderboard");
    expect(src).not.toMatch(/function\s+CreatorCard\s*\(/);
    expect(src).not.toContain("<table");
  });

  /**
   * DERIVED FROM THE TREE, not from a list: there must be exactly ONE roster
   * component in components/**. A second file whose name says "roster" or
   * "creators leaderboard" is a re-fork by definition, whichever page imports
   * it.
   */
  it("the tree contains exactly one creator-roster component, and it is the shared one", () => {
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(path.join(REPO_ROOT, dir))) {
        const rel = path.posix.join(dir, entry);
        if (statSync(path.join(REPO_ROOT, rel)).isDirectory()) {
          if (entry === "__tests__" || entry === "node_modules") continue;
          walk(rel);
          continue;
        }
        if (!/\.tsx$/.test(entry)) continue;
        if (/CreatorsRoster|CreatorsLeaderboard/.test(entry)) found.push(rel);
      }
    };
    walk("components");
    expect(found).toEqual(["components/org/OrgCreatorsRoster.tsx"]);
  });

  it("the retired forks are really gone from the tree", () => {
    for (const rel of [
      "components/brand/BrandCreatorsLeaderboard.tsx",
      "components/brand/InviteCreatorsCard.tsx",
      "components/community/CommunityInviteCard.tsx",
      "components/community/CommunityLeadersCard.tsx",
    ]) {
      expect(() => readFileSync(path.join(REPO_ROOT, rel), "utf8")).toThrow();
    }
  });

  /**
   * REPLACES an older assertion that each page mounted `<CreatorsViewToggle`
   * DIRECTLY. That was true and is now false, because the toggle moved into
   * the shared band header (components/org/CreatorsSectionHeader) along with
   * the eyebrow and the section title the community page never had. Inverting
   * it is the stronger claim: a page that reaches past the shared header for
   * the bare toggle is exactly how the community side lost its heading in the
   * first place, so mounting the toggle directly is now a FAILURE, and the ONE
   * site that may mount it is re-derived from the shared header's own source.
   *
   * Same story for the KPI band: both pages hand-rolled a `<StatCard>` grid
   * (four tiles on brand, three differently-labelled ones on community, in a
   * different position), so mounting StatCard directly is a failure too.
   */
  it.each(ROSTER_PAGES)("%s mounts the SHARED page bands, not forks", (rel) => {
    const src = pageSource(rel);
    expect(src).toContain("@/components/org/OrgInviteCreatorsCard");
    expect(src).toContain("<OrgInviteCreatorsCard");
    expect(src).toContain("@/components/org/OrgCreatorsKpiRow");
    expect(src).toContain("<OrgCreatorsKpiRow");
    expect(src).toContain("@/components/org/CreatorsSectionHeader");
    expect(src).toContain("<CreatorsSectionHeader");
    // The retired per-side forks must not come back.
    expect(src).not.toContain("components/brand/InviteCreatorsCard");
    expect(src).not.toContain("components/community/CommunityInviteCard");
    // …nor a hand-rolled copy of the toggle, the header or the tile grid.
    expect(src).not.toContain('aria-label="Creators view"');
    expect(src).not.toContain("<CreatorsViewToggle");
    expect(src).not.toContain("<StatCard");
  });

  it("the shared band header is the ONE site that mounts the view toggle", () => {
    const header = pageSource("components/org/CreatorsSectionHeader.tsx");
    expect(header).toContain("@/components/org/CreatorsViewToggle");
    expect(header).toContain("<CreatorsViewToggle");

    // Derived from the tree: nothing else in components/** or app/** may
    // mount it, so the two lenses cannot acquire different band headers.
    const mounts: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(path.join(REPO_ROOT, dir))) {
        const rel = path.posix.join(dir, entry);
        if (statSync(path.join(REPO_ROOT, rel)).isDirectory()) {
          if (entry === "__tests__" || entry === "node_modules") continue;
          walk(rel);
          continue;
        }
        if (!/\.tsx$/.test(entry)) continue;
        if (stripComments(readFileSync(path.join(REPO_ROOT, rel), "utf8"))
          .includes("<CreatorsViewToggle")) {
          mounts.push(rel);
        }
      }
    };
    walk("components");
    walk("app");
    expect(mounts).toEqual(["components/org/CreatorsSectionHeader.tsx"]);
  });

  /**
   * The rank badge is ONE component over ONE ordering. The brand table used to
   * own a private `RankBadge`; a second copy would let the medals drift apart,
   * and a second ranking rule would let the two rosters disagree about who is
   * first. Both now live in the shared roster, so there is exactly one site.
   */
  it("the shared roster takes its rank badge and its ranking from the shared modules", () => {
    const src = pageSource("components/org/OrgCreatorsRoster.tsx");
    expect(src).toContain("@/components/org/CreatorRankBadge");
    expect(src).toContain("<CreatorRankBadge");
    expect(src).toContain("rankByCanonicalOrder");
    expect(src).not.toMatch(/function\s+RankBadge\s*\(/);
  });

  // The two team pages no longer import OrgTeamCard themselves: the Editors and
  // VAs pages merged into tabs on /{org}/team, so both pages now delegate their
  // WHOLE body to the one shared components/team/OrgTeamPageView, which renders
  // OrgTeamCard on its Roster tab. The property this guard exists for is
  // unchanged and still fully pinned — ONE roster component reached by both org
  // sides, and never the retired CommunityLeadersCard fork. It is now asserted
  // one file deeper, through the delegate, rather than being dropped: a check
  // that only read the page source would pass vacuously now that the page is
  // four lines long.
  it.each(["app/brand/team/page.tsx", "app/community/team/page.tsx"])(
    "%s delegates to the shared team view, and never to a per-side fork",
    (rel) => {
      const src = pageSource(rel);
      expect(src).toContain("@/components/team/OrgTeamPageView");
      expect(src).toContain("<OrgTeamPageView");
      expect(src).not.toContain("components/community/CommunityLeadersCard");
    },
  );

  it("that shared team view is what renders the ONE org team card", () => {
    const src = pageSource("components/team/OrgTeamPageView.tsx");
    expect(src).toContain("@/components/org/OrgTeamCard");
    expect(src).toContain("<OrgTeamCard");
    expect(src).not.toContain("components/community/CommunityLeadersCard");
  });
});

/* -------------------------------------------------------------------------- */
/* THE BEHAVIOURAL GUARD that replaced the it.todo                             */
/* -------------------------------------------------------------------------- */

/**
 * Render BOTH REAL PAGES over the SAME roster row and compare what they put on
 * screen. This is the assertion the retired `it.todo` stood in for: it fails if
 * either page stops rendering the shared roster, if either side loses an
 * affordance the other keeps, or if money reaches the community lens.
 */
describe("Creator-roster parity · both PAGES render the same roster, money aside", () => {
  /** Mount one lens over `rows` and hand the collected DOM facts back. */
  async function mountRoster(lens: (typeof LENSES)[number]) {
    stubFetch([row({ id: "ada" }, lens.money)]);
    render(<lens.Page />);
    await screen.findByText("ada");

    const card = cards()[0];
    const buttons = within(card)
      .getAllByRole("button")
      .map((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim())
      // Normalise the creator name out of the aria-labels so the two sides'
      // sets are comparable by AFFORDANCE, not by copy.
      .map((n) => n.replace(/\bada\b/g, "«member»"))
      .sort();
    const links = within(card)
      .getAllByRole("link")
      .map((a) => a.getAttribute("href") ?? "")
      // …and the org's own detail route out of the hrefs, likewise.
      .map((h) => h.replace(/^\/(brand|community)\//, "/«org»/"))
      .sort();
    const sortValues = sortOptions(screen.getByLabelText("Sort by")).values;
    const text = card.textContent ?? "";

    return { card, buttons, links, sortValues, text };
  }

  it("offers the SAME buttons and the SAME links on both sides", async () => {
    const brand = await mountRoster(LENSES[0]);
    cleanup();
    const community = await mountRoster(LENSES[1]);

    expect(brand.buttons).toEqual(community.buttons);
    expect(brand.links).toEqual(community.links);
    // The walkers must not be vacuous.
    expect(brand.buttons.length).toBeGreaterThan(0);
    expect(brand.links.length).toBeGreaterThan(0);
  });

  it("keeps EVERY affordance both sides shipped before the merge, on both sides", async () => {
    for (const lens of LENSES) {
      cleanup();
      const { card } = await mountRoster(lens);
      const w = within(card);

      // Community-card affordances.
      expect(w.getByText("Headline")).toBeTruthy();
      expect(w.getByText("Bio")).toBeTruthy();
      // The connected-account platform summary is deliberately NOT here: it
      // was removed from BOTH lenses (owner, 2026-08-20 — "get rid of attached
      // accounts"), so its absence is parity, not a gap.
      expect(
        w.queryByRole("button", { name: /show connected accounts/i }),
      ).toBeNull();
      expect(w.getByRole("link", { name: /^Portfolio/ })).toBeTruthy();
      // "Campaign (Brand)", not "Campaign — Brand": the copy guard
      // (__tests__/copy/no-emdash-ui.test.ts) took the em dash the catch-up
      // merge reintroduced back out in d4c5faf74. The parity property is
      // untouched — BOTH lenses render the deal chip.
      expect(w.getByText("Campaign (Brand)")).toBeTruthy();
      expect(w.getByRole("button", { name: /analytics/i })).toBeTruthy();

      // Brand-table affordances.
      // One row → rank 1; the multi-row ranking is pinned further down.
      expect(w.getByLabelText("rank 1")).toBeTruthy();
      expect(w.getByRole("link", { name: "ada" })).toBeTruthy();
      expect(w.getByText("@handle")).toBeTruthy();
      expect(w.getByText(/avg \/ video/)).toBeTruthy();
      expect(w.getByRole("link", { name: /view portfolio/i })).toBeTruthy();

      // Shared on both from the start.
      expect(w.getByRole("button", { name: /view as/i })).toBeTruthy();
      expect(w.getByRole("button", { name: /^remove/i })).toBeTruthy();
    }
  });

  it("the ONLY difference is MONEY — brand shows it, community shows none of it", async () => {
    const brand = await mountRoster(LENSES[0]);
    expect(brand.text).toMatch(/paid/i);
    expect(brand.text).toMatch(/CPM/);

    cleanup();
    const community = await mountRoster(LENSES[1]);
    expect(community.text).not.toMatch(/paid/i);
    expect(community.text).not.toMatch(/CPM/);
    expect(community.text).not.toContain("$");
    // …and the money-free lens never even received a money FIELD.
    for (const field of BRAND_ONLY_MONEY_FIELDS) {
      expect(row({ id: "ada" }, false)).not.toHaveProperty(field);
    }
  });

  it("the sort dimensions differ by exactly the money ones", async () => {
    const brand = await mountRoster(LENSES[0]);
    cleanup();
    const community = await mountRoster(LENSES[1]);

    const brandOnly = brand.sortValues.filter(
      (v) => !community.sortValues.includes(v),
    );
    const communityOnly = community.sortValues.filter(
      (v) => !brand.sortValues.includes(v),
    );
    const expectedMoney = BRAND_ONLY_MONEY_SORT_KEYS.flatMap((k) => [
      `${k}:desc`,
      `${k}:asc`,
    ]);
    expect(brandOnly.sort()).toEqual(expectedMoney.sort());
    expect(communityOnly).toEqual([]);
    // The money exception really is only money, named once in the contract.
    expect(
      BRAND_ONLY_MONEY_SORT_KEYS.map((k) => CREATOR_MONEY_SORT_COLUMN_LABEL[k])
        .slice()
        .sort(),
    ).toEqual([...BRAND_ONLY_MONEY_COLUMNS].sort());
    expect([...BRAND_ONLY_MONEY_COLUMNS].sort()).toEqual(["CPM", "Total Paid"]);
  });
});

/* -------------------------------------------------------------------------- */
/* Sort options + the canonical ranking, on BOTH pages                         */
/* -------------------------------------------------------------------------- */

describe("Creator-roster parity · the two sides offer the SAME sort dimensions", () => {
  it.each(LENSES)(
    "$kind offers every SHARED dimension, both directions, primary direction first",
    async (lens) => {
      stubFetch([row({ id: "alice" }, lens.money), row({ id: "bob" }, lens.money)]);
      render(<lens.Page />);

      const { values, labels } = sortOptions(await screen.findByLabelText("Sort by"));

      const sharedValues = SHARED_CREATOR_SORT_KEYS.flatMap((key) =>
        CREATOR_SORT_PRIMARY_DIR[key] === "asc"
          ? [`${key}:asc`, `${key}:desc`]
          : [`${key}:desc`, `${key}:asc`],
      );
      // Every shared dimension is present, in the shared order, first.
      expect(values.slice(0, sharedValues.length)).toEqual(sharedValues);
      expect(labels.slice(0, sharedValues.length)).toEqual(
        sharedValues.map((v) => {
          const [key, dir] = v.split(":") as [
            (typeof SHARED_CREATOR_SORT_KEYS)[number],
            "asc" | "desc",
          ];
          return CREATOR_SORT_OPTION_LABEL[key][dir];
        }),
      );
      // Anything AFTER them can only be money, and only on the money lens.
      const extras = values.slice(sharedValues.length);
      expect(extras).toEqual(
        lens.money
          ? BRAND_ONLY_MONEY_SORT_KEYS.flatMap((k) => [`${k}:desc`, `${k}:asc`])
          : [],
      );
    },
  );

  it.each(LENSES)(
    "$kind renders the SHARED Roster|Tracker toggle with the same tabs",
    async (lens) => {
      stubFetch([row({ id: "alice" }, lens.money)]);
      render(<lens.Page />);

      await waitFor(() => {
        expect(
          screen.getByRole("tablist", { name: "Creators view" }),
        ).toBeInTheDocument();
      });
      expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
        "roster",
        "tracker",
      ]);
    },
  );
});

describe("Creator-roster parity · both rosters show the SAME canonical ranking", () => {
  /**
   * Rank was once a brand-only affordance, allowlisted as if it were one of the
   * money exceptions. It is not money, so under the owner's rule it belongs on
   * BOTH sides. Both pages now render the ONE badge component over the ONE
   * ordering, and the expectations are computed from that shared helper rather
   * than hard-coded.
   */
  it.each(LENSES)(
    "$kind badges every card with its canonical rank",
    async (lens) => {
      stubFetch(
        RANK_FIXTURE.map((c) => row({ id: c.id, totalViews: c.views }, lens.money)),
      );
      render(<lens.Page />);

      await screen.findByText("ada");
      for (const { id } of RANK_FIXTURE) {
        const card = cards().find((c) => within(c).queryByText(id))!;
        expect(
          within(card).getByLabelText(`rank ${EXPECTED_RANK.get(id)}`),
        ).toBeInTheDocument();
      }
    },
  );

  it.each(LENSES)(
    "$kind keeps a creator's rank still when the roster is re-sorted",
    async (lens) => {
      stubFetch(
        RANK_FIXTURE.map((c) => row({ id: c.id, totalViews: c.views }, lens.money)),
      );
      render(<lens.Page />);

      const select = await screen.findByLabelText("Sort by");
      // Alphabetical — the exact REVERSE of the canonical ranking.
      await pickOption(select, sortLabelOf("name:asc"));

      await waitFor(() => {
        expect(cards()[0].textContent).toContain("ada");
      });
      for (const { id } of RANK_FIXTURE) {
        const card = cards().find((c) => within(c).queryByText(id))!;
        expect(
          within(card).getByLabelText(`rank ${EXPECTED_RANK.get(id)}`),
        ).toBeInTheDocument();
      }
    },
  );

  it("ranks DELIBERATELY TIED creators identically on both sides", async () => {
    // Equal views AND equal videos AND the same join date: the case the
    // unique-view fixtures above can never reach, and the one where the two
    // rosters used to disagree because each fed the ranker a different input
    // order (brand: memberships joinedAt desc; community: creatorId asc).
    const tied = ["cy", "ada", "bo"].map((id) =>
      row({ id, totalViews: 500, videoCount: 2 }),
    );

    const rankByLens: Record<string, string[]> = {};
    for (const lens of LENSES) {
      cleanup();
      // Each lens receives the rows in the OPPOSITE order, mimicking the two
      // real reads. A ranking that leaned on input order would diverge here.
      const rows = lens.money ? tied : [...tied].reverse();
      stubFetch(
        rows.map((r) => (lens.money ? r : row({ ...r, id: r.id }, false))),
      );
      render(<lens.Page />);
      await screen.findByText("ada");
      rankByLens[lens.kind] = cards().map(
        (c) => within(c).getAllByRole("link")[0].textContent ?? "",
      );
    }

    expect(rankByLens.brand).toEqual(rankByLens.community);
    // …and concretely, identity decides: ada, bo, cy.
    expect(rankByLens.brand).toEqual(["ada", "bo", "cy"]);
  });
});
