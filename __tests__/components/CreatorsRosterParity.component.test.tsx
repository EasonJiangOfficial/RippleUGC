// @vitest-environment jsdom
/**
 * CROSS-SURFACE CREATOR-ROSTER PARITY (owner: "there should be the same
 * options on all the components… whenever I mention changing the brand or the
 * community side, I often want it applied to BOTH sides").
 *
 * /brand/creators and /community/creators are the SAME FEATURE, so under the
 * owner's rule they must look and behave the same. This file pins what is
 * genuinely shared today. It does NOT bless what is not.
 *
 * ┌── KNOWN PARITY GAP (open, tracked by the `it.todo` at the bottom) ────────┐
 * │ The two rosters still render different CONTAINERS: brand is a sortable    │
 * │ <table> (components/brand/BrandCreatorsLeaderboard), community is a card  │
 * │ grid with a <select> (inline in app/community/creators/page.tsx). This    │
 * │ file used to declare that split "sanctioned". It is not sanctioned; it is │
 * │ unfinished. It is not closed in this pass because the two ROSTER PAYLOADS │
 * │ differ, so neither container can render the other's data:                 │
 * │   - GET /api/brand/creators has email / username / joinedAt / totalPaid / │
 * │     publicProfileUrl, and NO about / per-account handles / portfolioUrl / │
 * │     deals;                                                                │
 * │   - GET /api/community/creators is the mirror image.                      │
 * │ Converging the container therefore means converging the two APIs first,   │
 * │ or silently dropping content one side ships today. That is a separate     │
 * │ piece of work, and it must be a DECISION, not a default.                  │
 * └──────────────────────────────────────────────────────────────────────────┘
 *
 * What IS pinned below, all derived (never restated):
 *   - the sort option SET, from the shared contract lib/org/creator-sort.ts —
 *     the brand table once offered no name sort and the community select no
 *     accounts / avg-views sort;
 *   - the canonical RANKING and the rank badge rendered from it — the same
 *     shared component on both sides. Rank is not money, so it was never a
 *     legitimate brand-only exception, and the roster that lacked it (the
 *     community grid) now has it;
 *   - the shared invite card and the shared Roster|Tracker toggle, from the
 *     page SOURCE (comments stripped, so prose about a fork is never mistaken
 *     for one) — each page used to carry its own copy of both;
 *   - that the retired forks stay deleted.
 *
 * The ONLY sanctioned divergence is MONEY (Total Paid / CPM), because the
 * community roster is money-free BY DESIGN (CR-8). That exception is named
 * once, in lib/org/creator-sort.ts `BRAND_ONLY_MONEY_COLUMNS`, and read from
 * there — so extending it is a deliberate edit to the shared contract.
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
import { readFileSync } from "fs";
import path from "path";
import {
  BRAND_ONLY_MONEY_COLUMNS,
  CREATOR_RANK_LABEL,
  CREATOR_SORT_COLUMN_LABEL,
  CREATOR_SORT_OPTION_LABEL,
  CREATOR_SORT_PRIMARY_DIR,
  SHARED_CREATOR_SORT_KEYS,
  rankByCanonicalOrder,
} from "@/lib/org/creator-sort";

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

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn(), replace: vi.fn() }),
}));

const { stableToast } = vi.hoisted(() => ({
  stableToast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => stableToast }));

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

// The shared invite card is mounted for real on both pages; it is irrelevant
// to the SORT options, so it renders as a marker here.
vi.mock("@/components/org/OrgInviteCreatorsCard", () => ({
  OrgInviteCreatorsCard: ({ orgKind }: { orgKind: string }) => (
    <div data-testid="invite-card">{orgKind}</div>
  ),
}));
vi.mock("@/components/brand/RemoveCreatorDialog", () => ({
  RemoveCreatorDialog: () => null,
}));

import CommunityCreatorsPage from "@/app/community/creators/page";
import {
  BrandCreatorsLeaderboard,
  type BrandLeaderboardCreator,
} from "@/components/brand/BrandCreatorsLeaderboard";

function brandCreator(id: string, totalViews = 10): BrandLeaderboardCreator {
  return {
    id,
    name: id,
    email: `${id}@ex.com`,
    image: null,
    username: null,
    totalViews,
    videoCount: 2,
    connectedAccountCount: 1,
    platforms: [],
    totalPaid: 5,
    joinedAt: "2024-01-01T00:00:00.000Z",
  };
}

function communityRow(id: string, totalViews = 10) {
  return {
    creatorId: id,
    name: id,
    image: null,
    totalViews,
    videoCount: 2,
    brandCount: 1,
    brands: [],
    campaigns: [],
    campaignCount: 0,
    platforms: [],
    connectedAccountCount: 1,
    about: { headline: null, bio: null },
    accounts: [],
    portfolioUrl: null,
    deals: [],
  };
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
    })),
  ).map((r) => [r.id, r.rank]),
);

/** The community roster page fetches its roster on mount. */
function stubCommunityFetch(rows: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => ({ creators: rows }) })),
  );
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Creator-roster parity · the two sides offer the SAME sort dimensions", () => {
  it("the brand table has a sortable column for every shared dimension, and nothing extra but Rank + the money columns", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={[brandCreator("alice"), brandCreator("bob")]}
        viewingAs={null}
        onViewAs={vi.fn()}
      />,
    );

    const headerLabels = screen
      .getAllByRole("columnheader")
      .map((th) => th.querySelector("button")?.textContent?.trim())
      .filter((label): label is string => Boolean(label));

    for (const key of SHARED_CREATOR_SORT_KEYS) {
      expect(headerLabels).toContain(CREATOR_SORT_COLUMN_LABEL[key]);
    }
    // Everything outside the shared set must be justified from the shared
    // contract itself: MONEY (BRAND_ONLY_MONEY_COLUMNS — brand-only by CR-8)
    // and RANK, which is NOT brand-only at all: it is the canonical ordering
    // both rosters now render a badge for (pinned two tests down). A NEW
    // brand-only dimension therefore cannot be waved through here — it has to
    // be added to the shared contract, and so to the community grid.
    const extras = headerLabels.filter(
      (label) =>
        !Object.values(CREATOR_SORT_COLUMN_LABEL).includes(
          label as (typeof CREATOR_SORT_COLUMN_LABEL)[keyof typeof CREATOR_SORT_COLUMN_LABEL],
        ),
    );
    expect(extras.sort()).toEqual(
      [...BRAND_ONLY_MONEY_COLUMNS, CREATOR_RANK_LABEL].sort(),
    );
    // …and the money exception really is only money (guards the line above
    // from being widened by editing the shared constant).
    expect([...BRAND_ONLY_MONEY_COLUMNS].sort()).toEqual(["CPM", "Total Paid"]);
  });

  it("the community grid's select offers exactly the shared dimensions, both directions, primary direction first", async () => {
    stubCommunityFetch([communityRow("alice"), communityRow("bob")]);
    render(<CommunityCreatorsPage />);

    const select = (await screen.findByLabelText(
      "Sort by",
    )) as HTMLSelectElement;
    const values = Array.from(select.options).map((o) => o.value);
    const labels = Array.from(select.options).map((o) => o.textContent);

    const expectedValues = SHARED_CREATOR_SORT_KEYS.flatMap((key) =>
      CREATOR_SORT_PRIMARY_DIR[key] === "asc"
        ? [`${key}:asc`, `${key}:desc`]
        : [`${key}:desc`, `${key}:asc`],
    );
    expect(values).toEqual(expectedValues);
    expect(labels).toEqual(
      expectedValues.map((v) => {
        const [key, dir] = v.split(":") as [
          (typeof SHARED_CREATOR_SORT_KEYS)[number],
          "asc" | "desc",
        ];
        return CREATOR_SORT_OPTION_LABEL[key][dir];
      }),
    );
  });

  it("both rosters render the SHARED Roster|Tracker toggle with the same tabs", async () => {
    stubCommunityFetch([communityRow("alice")]);
    render(<CommunityCreatorsPage />);

    await waitFor(() => {
      expect(
        screen.getByRole("tablist", { name: "Creators view" }),
      ).toBeInTheDocument();
    });
    expect(
      screen.getAllByRole("tab").map((t) => t.textContent),
    ).toEqual(["roster", "tracker"]);
  });
});

describe("Creator-roster parity · both rosters show the SAME canonical ranking", () => {
  /**
   * Rank was previously a brand-only affordance, allowlisted in this very file
   * as if it were one of the money exceptions. It is not money, so under the
   * owner's rule it belongs on BOTH sides. Both surfaces now render the ONE
   * badge component (components/org/CreatorRankBadge) over the ONE ordering
   * (lib/org/creator-sort `rankByCanonicalOrder`), and the expectations below
   * are computed from that shared helper rather than hard-coded.
   */
  it("the brand table badges every row with its canonical rank", () => {
    render(
      <BrandCreatorsLeaderboard
        creators={RANK_FIXTURE.map((c) => brandCreator(c.id, c.views))}
        viewingAs={null}
        onViewAs={vi.fn()}
      />,
    );

    for (const { id } of RANK_FIXTURE) {
      const row = screen.getByText(id).closest("tr")!;
      expect(
        within(row).getByLabelText(`rank ${EXPECTED_RANK.get(id)}`),
      ).toBeInTheDocument();
    }
  });

  it("the community grid badges every card with the SAME canonical rank", async () => {
    stubCommunityFetch(RANK_FIXTURE.map((c) => communityRow(c.id, c.views)));
    render(<CommunityCreatorsPage />);

    await screen.findByText("ada");
    for (const { id } of RANK_FIXTURE) {
      const card = screen.getByText(id).closest("[role='link']")!;
      expect(
        within(card as HTMLElement).getByLabelText(
          `rank ${EXPECTED_RANK.get(id)}`,
        ),
      ).toBeInTheDocument();
    }
  });

  it("a creator's rank does not move when the community grid is re-sorted (as on the brand table)", async () => {
    stubCommunityFetch(RANK_FIXTURE.map((c) => communityRow(c.id, c.views)));
    render(<CommunityCreatorsPage />);

    const select = (await screen.findByLabelText(
      "Sort by",
    )) as HTMLSelectElement;
    // Alphabetical — the exact REVERSE of the canonical ranking.
    fireEvent.change(select, { target: { value: "name:asc" } });

    await waitFor(() => {
      const cards = screen.getAllByRole("link");
      expect(cards[0].textContent).toContain("ada");
    });
    for (const { id } of RANK_FIXTURE) {
      const card = screen.getByText(id).closest("[role='link']")!;
      expect(
        within(card as HTMLElement).getByLabelText(
          `rank ${EXPECTED_RANK.get(id)}`,
        ),
      ).toBeInTheDocument();
    }
  });
});

describe("Creator-roster parity · neither side may re-fork a shared surface", () => {
  const ROSTER_PAGES = [
    "app/brand/creators/page.tsx",
    "app/community/creators/page.tsx",
  ] as const;
  const TEAM_PAGES = [
    "app/brand/team/page.tsx",
    "app/community/team/page.tsx",
  ] as const;

  it.each(ROSTER_PAGES)(
    "%s renders the shared invite card and the shared view toggle",
    (rel) => {
      const src = pageSource(rel);
      expect(src).toContain("@/components/org/OrgInviteCreatorsCard");
      expect(src).toContain("<OrgInviteCreatorsCard");
      expect(src).toContain("@/components/org/CreatorsViewToggle");
      expect(src).toContain("<CreatorsViewToggle");
      // The retired per-side forks must not come back.
      expect(src).not.toContain("components/brand/InviteCreatorsCard");
      expect(src).not.toContain("components/community/CommunityInviteCard");
      // …nor a hand-rolled copy of the toggle.
      expect(src).not.toContain('aria-label="Creators view"');
    },
  );

  /**
   * The rank badge is ONE component over ONE ordering. The brand table used to
   * own a private `RankBadge`; a second copy on the community side would let
   * the medals drift apart again, and a second ranking rule would let the two
   * rosters disagree about who is first.
   */
  const RANK_SURFACES = [
    "components/brand/BrandCreatorsLeaderboard.tsx",
    "app/community/creators/page.tsx",
  ] as const;

  it.each(RANK_SURFACES)(
    "%s takes its rank badge and its ranking from the shared modules",
    (rel) => {
      const src = pageSource(rel);
      expect(src).toContain("@/components/org/CreatorRankBadge");
      expect(src).toContain("<CreatorRankBadge");
      expect(src).toContain("rankByCanonicalOrder");
      // No re-forked local badge.
      expect(src).not.toMatch(/function\s+RankBadge\s*\(/);
    },
  );

  it.each(TEAM_PAGES)("%s renders the shared org team card", (rel) => {
    const src = pageSource(rel);
    expect(src).toContain("@/components/org/OrgTeamCard");
    expect(src).toContain("<OrgTeamCard");
    expect(src).not.toContain("components/community/CommunityLeadersCard");
  });

  it("the deleted forks are really gone from the tree", () => {
    for (const rel of [
      "components/brand/InviteCreatorsCard.tsx",
      "components/community/CommunityInviteCard.tsx",
      "components/community/CommunityLeadersCard.tsx",
    ]) {
      expect(() => readFileSync(path.join(REPO_ROOT, rel), "utf8")).toThrow();
    }
  });
});

/* -------------------------------------------------------------------------- */
/* THE OPEN GAP — deliberately visible, deliberately NOT asserted as fine      */
/* -------------------------------------------------------------------------- */

describe("Creator-roster parity · OPEN GAP (not blessed, not closed)", () => {
  /**
   * The single remaining divergence between the two rosters, kept in the test
   * report as a standing TODO instead of a green assertion that the fork is
   * acceptable. An earlier version of this file declared the split
   * "sanctioned"; that made the guard certify the very thing it exists to
   * prevent, which is worse than having no guard.
   *
   * WHAT: /brand/creators renders a sortable <table>
   * (components/brand/BrandCreatorsLeaderboard) while /community/creators
   * renders a card grid with a <select> (inline in app/community/creators/page.tsx).
   * Under the owner's rule ("the same feature must look and behave the same on
   * both sides") they should render ONE component, with the money columns
   * behind the existing `showEarnings` flag that the community lens simply does
   * not pass.
   *
   * WHY IT IS STILL OPEN: the two roster APIs return different creator
   * payloads, so neither container can render the other's data today —
   *   GET /api/brand/creators     → email, username, joinedAt, totalPaid,
   *                                 publicProfileUrl; NO about / per-account
   *                                 handles / portfolioUrl / deals
   *   GET /api/community/creators → about, per-account handles, portfolioUrl,
   *                                 deals, brandCount; NO email / username /
   *                                 joinedAt / money
   * Converging the container without first converging the payloads would
   * silently delete content one side ships today (the community card's About,
   * handle chips, portfolio link and active-deal chips, or the brand table's
   * money columns and identity/e-mail column). Everything that could be shared
   * WITHOUT that loss already is: the sort contract, the canonical ranking and
   * its badge, the invite card, the view toggle, the status picker, the
   * progress-log freshness chip, the tracker, the remove dialog, the empty and
   * retry states.
   *
   * NEXT STEP when this is picked up: converge the two roster payloads, then
   * replace this `it.todo` with a real assertion that both pages mount the same
   * roster component.
   */
  it.todo(
    "PARITY GAP: /brand/creators (<table>) and /community/creators (card grid) should render ONE shared roster component — blocked on converging the two roster API payloads first",
  );
});
