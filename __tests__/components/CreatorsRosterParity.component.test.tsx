// @vitest-environment jsdom
/**
 * CROSS-SURFACE CREATOR-ROSTER PARITY (owner: "there should be the same
 * options on all the components… whenever I mention changing the brand or the
 * community side, I often want it applied to BOTH sides").
 *
 * The brand roster (/brand/creators) and the community roster
 * (/community/creators) are the same feature with two different CONTROLS: a
 * sortable table on one side, a card grid with a <select> on the other. That
 * is sanctioned. What is NOT sanctioned is a different option SET, a
 * re-forked invite card, or a re-forked Roster|Tracker toggle — every one of
 * which this pair of pages actually had:
 *   - the brand table offered no name sort; the community select offered no
 *     accounts / avg-views sort;
 *   - each page carried its own byte-identical copy of the view toggle;
 *   - each page rendered its own invite card (components/brand/InviteCreatorsCard
 *     vs components/community/CommunityInviteCard), and only one of them
 *     listed pending invites.
 *
 * Both facts are derived here — the option sets from the SHARED contract
 * (lib/org/creator-sort.ts) and the shared-component wiring from the page
 * SOURCE (comments stripped, so prose about a fork is never mistaken for one).
 * Money columns (Total Paid / CPM) are brand-only BY DESIGN: the community
 * roster is money-free (CR-8), so they are deliberately outside the shared set.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import { readFileSync } from "fs";
import path from "path";
import {
  CREATOR_SORT_COLUMN_LABEL,
  CREATOR_SORT_OPTION_LABEL,
  CREATOR_SORT_PRIMARY_DIR,
  SHARED_CREATOR_SORT_KEYS,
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

function brandCreator(id: string): BrandLeaderboardCreator {
  return {
    id,
    name: id,
    email: `${id}@ex.com`,
    image: null,
    username: null,
    totalViews: 10,
    videoCount: 2,
    connectedAccountCount: 1,
    platforms: [],
    totalPaid: 5,
    joinedAt: "2024-01-01T00:00:00.000Z",
  };
}

function communityRow(id: string) {
  return {
    creatorId: id,
    name: id,
    image: null,
    totalViews: 10,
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
  it("the brand table has a sortable column for every shared dimension (plus rank + the money columns, brand-only by design)", () => {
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
    // Nothing else is sortable except rank and the two money columns — a NEW
    // brand-only sort dimension has to be added to the shared contract (and so
    // to the community grid) or explicitly listed here.
    const extras = headerLabels.filter(
      (label) =>
        !Object.values(CREATOR_SORT_COLUMN_LABEL).includes(
          label as (typeof CREATOR_SORT_COLUMN_LABEL)[keyof typeof CREATOR_SORT_COLUMN_LABEL],
        ),
    );
    expect(extras.sort()).toEqual(["CPM", "Rank", "Total Paid"]);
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
