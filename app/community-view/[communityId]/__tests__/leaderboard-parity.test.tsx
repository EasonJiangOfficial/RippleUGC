// @vitest-environment jsdom
/**
 * GUARD — the student leaderboard and the team leaderboard are ONE design.
 *
 * Owner, 2026-08-08, looking at a screenshot: "why does the student view of the
 * community dashboard leaderboard thing look different than the team member
 * view". They looked different because they WERE different — two separate
 * implementations of the same idea:
 *
 *   TEAM/STAFF   components/leaderboard/{CreatorLeaderboard,RankedCreatorRows}
 *                a styled rank chip via `rankBadgeClass(rank)`
 *   STUDENT      app/community-view/[communityId]/MemberLeaderboardClient.tsx
 *                its OWN `RankBadge` painting EMOJI MEDALS on ranks 1-3, plus
 *                `row.platforms.join(" · ")` — which printed the RAW PRISMA
 *                ENUM, "INSTAGRAM · TIKTOK · YOUTUBE", on a customer's screen.
 *
 * This file pins the three things that closed that gap, and it is deliberately
 * BEHAVIOURAL first (render both views and compare the real DOM) so it cannot
 * be satisfied by source that merely looks right:
 *
 *   1. no raw platform enum reaches the student's DOM — labels come from the
 *      ONE community map (lib/community/platform-labels.ts, the map the
 *      community dashboard charts already used, moved out of the "use client"
 *      chart bundle so importing it is cheap);
 *   2. no emoji medal renders on either community leaderboard, and the rank
 *      chip both views produce is BYTE-IDENTICAL for the same rank;
 *   3. exactly ONE `RankBadge` implementation backs the community pair.
 *
 * …and, most importantly, that unifying the LOOK did not unify the DATA:
 *
 *   4. PRIVACY. The student view is peer-analytics-free by SERVER contract
 *      (`MemberRosterEntry` is identity-only; a prior change withheld peer
 *      metrics at the route, not with CSS). A shared component that rendered a
 *      rank or a metric on a ROSTER row would be a privacy regression dressed
 *      as a parity win, so the roster is asserted to carry neither.
 *
 * MUTATION-PROOF (verified when written): re-inlining the emoji `RankBadge` in
 * the member view turns 2 and 3 RED; reverting the platforms line to
 * `row.platforms.join(" · ")` turns 1 RED; putting a `<RankBadge>` on a roster
 * row turns 4 RED; changing either view's chip alone turns the byte-identity
 * assertion RED.
 */
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";
import { stripComments } from "@/__tests__/design/strip-comments";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import { MemberLeaderboardClient } from "@/app/community-view/[communityId]/MemberLeaderboardClient";
import { RankedCreatorRows } from "@/components/leaderboard/RankedCreatorRows";
import { PLATFORM_LABELS } from "@/lib/community/platform-labels";
import type { MemberViewResponse } from "@/lib/community/member-view/types";

vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, whileTap, ...rest } = props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

// The lazy recharts bundle is stubbed to a marker: this file is about the
// leaderboard chrome, and an unstubbed recharts is jsdom-hostile. Stubbing it
// also keeps the "no raw enum in the DOM" assertion honest — the only platform
// strings left in the tree are the ones THIS view renders.
vi.mock("next/dynamic", () => ({
  default: () => {
    const React = require("react");
    return () => React.createElement("div", { "data-testid": "charts-stub" });
  },
}));

/** Medal emoji in every form the repo writes them: literal, JS escape, and
 *  HTML entity (`components/campaigns/CampaignCreatorLeaderboard.tsx` uses
 *  entities, so a literal-only scan would miss it). */
const MEDAL_PATTERN =
  /\u{1F947}|\u{1F948}|\u{1F949}|1F947|1F948|1F949|x1F94[789]/iu;

const VIEWER = "viewer";

/** The viewer posts to THREE platforms — the exact "INSTAGRAM · TIKTOK ·
 *  YOUTUBE" string from the owner's screenshot is what this reproduces. */
function sampleResponse(): MemberViewResponse {
  return {
    communityName: "The Pod",
    communityLogo: null,
    theme: null,
    totalMembers: 3,
    totalVideos: 4,
    totalViews: 16000,
    viewerRank: 2,
    dashboard: null,
    roster: [
      { creatorId: "a", name: "Alice", image: null, isViewer: false },
      { creatorId: "b", name: "Bob", image: null, isViewer: false },
      { creatorId: VIEWER, name: "Me", image: null, isViewer: true },
    ],
    viewerStats: {
      rank: 2,
      creatorId: VIEWER,
      name: "Me",
      image: null,
      platforms: ["INSTAGRAM", "TIKTOK", "YOUTUBE"],
      totalViews: 5000,
      videoCount: 1,
      avgViews: 5000,
      postsPerWeek: 0,
      engagementRate: 0.03,
      followers: 12000,
      isViewer: true,
      videos: [
        {
          id: "v1",
          platform: "TIKTOK",
          thumbnailUrl: null,
          caption: "V1",
          views: 5000,
          likes: 100,
          comments: 50,
          engagementRate: 0.03,
          postedAt: "2026-01-05T00:00:00.000Z",
        },
      ],
    },
  };
}

function mockFetchOk(body: MemberViewResponse) {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as Response),
    ),
  );
}

async function renderStudentView() {
  mockFetchOk(sampleResponse());
  const utils = render(<MemberLeaderboardClient communityId="community-1" />);
  await waitFor(() => expect(screen.getByText("The Pod")).toBeTruthy());
  return utils;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

// ── 1. the raw enum is gone ────────────────────────────────────────────────

describe("student leaderboard · platform names are LABELS, not the Prisma enum", () => {
  it("renders 'Instagram · TikTok · YouTube', never the shouted enum", async () => {
    const { container } = await renderStudentView();

    // The label line the owner screenshotted, now in the product's voice.
    expect(screen.getByText("Instagram · TikTok · YouTube")).toBeTruthy();
    // …and NOT one raw enum value anywhere in the rendered DOM.
    for (const raw of ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"]) {
      expect(container.textContent).not.toContain(raw);
    }
  });

  it("labels the video chip too (the leader's identical chip already did)", async () => {
    await renderStudentView();
    // The viewer's own video is a TIKTOK post; the chip must carry the LABEL.
    // It is still micro-caps by CSS — that is presentation; the STRING is what
    // must not be the database value.
    expect(screen.getByText(PLATFORM_LABELS.TIKTOK)).toBeTruthy();
  });

  it("uses the SAME map the community dashboard charts use — not a fourth copy", async () => {
    // The hard constraint: the repo already carries several `*_PLATFORM_LABELS`
    // maps and must not gain another. chart-kit — which every community chart
    // imports PLATFORM_LABELS from — now RE-EXPORTS this exact object rather
    // than declaring its own, so a change to one is a change to both. IDENTITY
    // (`toBe`), not deep-equality: two separate literals with the same contents
    // would pass `toEqual` and would be precisely the duplication this asserts
    // against.
    const chartKit = await import(
      "@/app/community/dashboard/charts/chart-kit"
    );
    expect(chartKit.PLATFORM_LABELS).toBe(PLATFORM_LABELS);
  });
});

// ── 2. one chip, no emoji ──────────────────────────────────────────────────

describe("community leaderboards · one rank chip, no emoji medals", () => {
  it("renders NO medal emoji in the student view", async () => {
    const { container } = await renderStudentView();
    expect(container.textContent ?? "").not.toMatch(MEDAL_PATTERN);
  });

  it("renders the shared numbered chip for the viewer's rank", async () => {
    await renderStudentView();
    const chip = screen.getByTestId("lb-rank-badge");
    expect(chip.textContent).toBe("2");
    expect(chip.getAttribute("aria-label")).toBe("Rank 2, silver medal");
  });

  it("produces a BYTE-IDENTICAL chip in the student view and the team view", async () => {
    // The whole point: same rank ⇒ same markup, because it is the same
    // component. Compare the real rendered elements, not the source.
    const student = await renderStudentView();
    const studentChip = within(student.container).getByTestId("lb-rank-badge");
    const studentHtml = studentChip.outerHTML;
    student.unmount();

    const team = render(
      <RankedCreatorRows
        entries={[
          { creatorId: "x", name: "X", image: null, totalViews: 9, videoCount: 1 },
          { creatorId: "y", name: "Y", image: null, totalViews: 8, videoCount: 1 },
        ]}
      />,
    );
    // rank 2 in the team rows == the student's rank 2.
    const teamChip = within(team.container).getAllByTestId("lb-rank-badge")[1];
    expect(teamChip.outerHTML).toBe(studentHtml);
  });

  it("keeps the podium semantics and the hue rule the team view already had", () => {
    render(
      <RankedCreatorRows
        entries={[1, 2, 3, 4].map((i) => ({
          creatorId: `c${i}`,
          name: `C${i}`,
          image: null,
          totalViews: 10 - i,
          videoCount: 1,
        }))}
      />,
    );
    const chips = screen.getAllByTestId("lb-rank-badge");
    expect(chips[0].getAttribute("data-medal")).toBe("gold");
    expect(chips[1].getAttribute("data-medal")).toBe("silver");
    expect(chips[2].getAttribute("data-medal")).toBe("bronze");
    expect(chips[3].getAttribute("data-medal")).toBeNull();
    // The chip MOVED into the shared barrel; it was NOT restyled. Only #1
    // carries the gold "top" hue, exactly as
    // `components/leaderboard/__tests__/CreatorLeaderboard.test.tsx` already
    // pins — asserted again HERE because it is now the STUDENT view's chip too.
    expect(chips[0].className).toContain("amber");
    expect(chips[1].className).not.toContain("amber");
    expect(chips[2].className).not.toContain("amber");
    expect(chips[3].className).not.toContain("amber");
  });
});

// ── 3. PRIVACY — the look was unified, the DATA was not ────────────────────

describe("student leaderboard · unifying the look did NOT widen the payload", () => {
  it("puts a rank chip on the viewer's OWN card and NOWHERE else", async () => {
    await renderStudentView();
    // Exactly one chip on the whole page: the viewer's own. A shared component
    // that decorated peers with ranks would light this up immediately.
    expect(screen.getAllByTestId("lb-rank-badge")).toHaveLength(1);
  });

  it("leaves every ROSTER row identity-only — no rank, no metric, no platform", async () => {
    await renderStudentView();
    const rows = screen.getAllByTestId("roster-row");
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(within(row).queryByTestId("lb-rank-badge")).toBeNull();
      // No digits at all: a rank, a view count, a follower count and a
      // percentage are all digits, and a peer row may carry none of them.
      expect(row.textContent ?? "").not.toMatch(/\d/);
      for (const label of Object.values(PLATFORM_LABELS)) {
        expect(row.textContent ?? "").not.toContain(label);
      }
    }
    // The one thing a peer row DOES carry is identity.
    expect(screen.getByText("Alice")).toBeTruthy();
  });
});

// ── 4. source-derived (catches a NEW fork) ────────────────────────────────

const REPO_ROOT = path.resolve(process.cwd());

/**
 * PRODUCT source under app/ + components/ — tests excluded.
 *
 * Excluding tests is load-bearing, not tidiness: THIS file necessarily spells
 * the medal codepoints out (that is its whole job), so a scan that included
 * tests would report itself as an offender and the ratchet below could never
 * be satisfied honestly.
 */
function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    for (const name of readdirSync(path.join(REPO_ROOT, rel))) {
      if (name === "node_modules" || name === "__tests__" || name.startsWith("."))
        continue;
      const childRel = `${rel}/${name}`;
      if (statSync(path.join(REPO_ROOT, childRel)).isDirectory()) walk(childRel);
      else if (/\.tsx?$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name))
        out.push(childRel);
    }
  };
  walk("app");
  walk("components");
  return out.sort();
}

const SOURCES = sourceFiles();

/** Comment-stripped source for `rel`, via the SHARED quote-aware scanner
 *  (`__tests__/design/strip-comments.ts`).
 *
 *  Do not re-roll this as a regex pair. The obvious
 *  `replace(/\/\*[\s\S]*?\*\//g,"").replace(/\/\/.*$/gm,"")` is wrong in a way
 *  that fails SILENTLY AND OPEN: the block-comment pass runs first, so a `//`
 *  line comment whose prose happens to contain the characters of a block
 *  opener is read as one, and everything up to the next `*` + `/` — real code
 *  included — is eaten. A ratchet then comes back clean on a file that is a
 *  live offender. The shared scanner walks left-to-right and is quote-aware, so
 *  whichever opener comes FIRST wins; `__tests__/design/strip-comments.test.ts`
 *  pins that difference on a synthetic fixture so it cannot regress. */
function sourceOf(rel: string): string {
  return stripComments(readFileSync(path.join(REPO_ROOT, rel), "utf8"));
}

describe("leaderboard parity · source-derived (from the tree)", () => {
  it("scans a NON-EMPTY, plausible slice of the tree", () => {
    // A guard that cannot fail is worse than no guard.
    expect(SOURCES.length).toBeGreaterThan(500);
    expect(SOURCES).toContain("components/leaderboard/shared.tsx");
    expect(SOURCES).toContain(
      "app/community-view/[communityId]/MemberLeaderboardClient.tsx",
    );
    // …and the exclusion really excluded: no test file may be in the scan, or
    // this file's own medal codepoints would poison the ratchet.
    expect(SOURCES.filter((f) => /\.(test|spec)\.tsx?$/.test(f))).toEqual([]);
    expect(SOURCES.filter((f) => f.includes("__tests__"))).toEqual([]);
  });

  it("leaves the COMMUNITY pair with no RankBadge of its own — it imports the shared one", () => {
    // The actual contract. The member view used to DEFINE a RankBadge; now
    // neither community leaderboard does, and both reach for the same one.
    const MEMBER_VIEW =
      "app/community-view/[communityId]/MemberLeaderboardClient.tsx";
    for (const rel of [MEMBER_VIEW, "components/leaderboard/RankedCreatorRows.tsx"]) {
      const src = sourceOf(rel);
      expect(src).not.toMatch(/(?:function|const)\s+RankBadge\b/);
      expect(src).toMatch(/\bRankBadge\b/); // it still RENDERS one…
      expect(src).toMatch(
        /import\s*\{[^}]*\bRankBadge\b[^}]*\}\s*from\s*["'][^"']*\/shared["']/,
      ); // …imported from the shared barrel
    }
  });

  /**
   * RATCHET — the other RankBadge forks.
   *
   * Same reasoning as the emoji ratchet below: this change unified the
   * COMMUNITY pair and left the campaign / brand / public-community boards
   * alone on purpose (a different design context, different guards, and a
   * wider blast radius than one change should take). Recorded, not ignored,
   * and asserted by EQUALITY so a new fork is caught and a fixed one forces
   * its entry off. Entries come OFF, never ON.
   */
  it("confines the remaining RankBadge forks to the known boards", () => {
    const definers = SOURCES.filter((rel) =>
      /(?:function|const)\s+RankBadge\b/.test(sourceOf(rel)),
    );
    expect(definers).toEqual([
      "app/communities/[id]/page.tsx",
      "components/brand/Leaderboard.tsx",
      "components/campaigns/CampaignCreatorLeaderboard.tsx",
      "components/campaigns/CampaignLeaderboard.tsx",
      // THE canonical one.
      "components/leaderboard/shared.tsx",
    ]);
  });

  it("keeps the member view off raw-enum platform rendering", () => {
    const src = sourceOf(
      "app/community-view/[communityId]/MemberLeaderboardClient.tsx",
    );
    // The exact regression: joining the payload's raw platform values.
    expect(src).not.toMatch(/\bplatforms\s*\.\s*join\b/);
    // …and the video chip must not print the bare enum either.
    expect(src).not.toMatch(/\{\s*video\.platform\s*\}/);
    // It goes through the shared map instead.
    expect(src).toMatch(/\bplatformLabel\b/);
  });

  /**
   * RATCHET — emoji medals elsewhere in the product.
   *
   * This change fixed the COMMUNITY pair properly and deliberately did NOT
   * half-convert the campaign / onboarding / brand surfaces. They are recorded
   * here rather than ignored, and the assertion is EQUALITY, not a subset, so
   * it moves in both directions:
   *
   *   · a NEW surface growing emoji medals   → RED (regression caught)
   *   · one of these getting fixed           → RED until its entry is deleted
   *
   * Nothing on this list is blessed. Entries come OFF, never ON.
   */
  it("confines medal emoji to the known, deliberately-untouched surfaces", () => {
    const offenders = SOURCES.filter((rel) => MEDAL_PATTERN.test(sourceOf(rel)));
    expect(offenders).toEqual([
      "app/communities/[id]/page.tsx",
      "app/onboarding/brand/page.tsx",
      "components/brand/Leaderboard.tsx",
      "components/campaigns/CampaignCreatorLeaderboard.tsx",
      "components/campaigns/CampaignLeaderboard.tsx",
      "components/org/CreatorRankBadge.tsx",
    ]);
  });
});
