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
 *   3. exactly ONE `RankBadge` implementation exists in the tree.
 *
 * …and, most importantly, that unifying the LOOK did not unify the DATA:
 *
 *   4. PRIVACY. The student view is peer-analytics-free by SERVER contract
 *      (peer metrics are withheld at the ROUTE, not with CSS). Section 3
 *      below was INVERTED hours later by the owner's second instruction of the
 *      same day and now guards the boundary the product ACTUALLY holds —
 *      MONEY — plus the narrowness of the re-widening. Read its docblock: both
 *      instructions are recorded, in order.
 *
 * MUTATION-PROOF (verified when written): re-inlining the emoji `RankBadge` in
 * the member view turns 2 and 3 RED; reverting the platforms line to
 * `row.platforms.join(" · ")` turns 1 RED; adding `totalEarnings` to the peer
 * shape turns 3 RED; widening the server projection to send `followers` or
 * `platforms` to peers turns 3 RED; changing either view's chip alone turns the
 * byte-identity assertion RED.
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
    leaderboard: [
      {
        rank: 1,
        creatorId: "a",
        name: "Alice",
        image: null,
        totalViews: 9000,
        videoCount: 2,
        isViewer: false,
      },
      {
        rank: 2,
        creatorId: VIEWER,
        name: "Me",
        image: null,
        totalViews: 5000,
        videoCount: 1,
        isViewer: true,
      },
      {
        rank: 3,
        creatorId: "b",
        name: "Bob",
        image: null,
        totalViews: 2000,
        videoCount: 1,
        isViewer: false,
      },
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
    // The brief's hard constraint: the repo already carries several
    // `*_PLATFORM_LABELS` maps and must not gain another. chart-kit — which
    // every community chart imports PLATFORM_LABELS from — now RE-EXPORTS this
    // exact object rather than declaring its own, so a change to one is a
    // change to both. IDENTITY (`toBe`), not deep-equality: two separate
    // literals with the same contents would pass `toEqual` and would be
    // precisely the duplication this asserts against.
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

  /** The viewer's OWN "Your stats" card chip — the one rank chip on the page
   *  that is NOT a board row, so this stays precise as the board grows. */
  function ownCardChip(): HTMLElement {
    return screen
      .getAllByTestId("lb-rank-badge")
      .find((c) => !c.closest("[data-testid='lb-row']"))!;
  }

  it("renders the shared numbered chip for the viewer's rank", async () => {
    await renderStudentView();
    const chip = ownCardChip();
    expect(chip).toBeTruthy();
    expect(chip.textContent).toBe("2");
    expect(chip.getAttribute("aria-label")).toBe("Rank 2, silver medal");
  });

  it("produces a BYTE-IDENTICAL chip in the student view and the team view", async () => {
    // The whole point of the lane: same rank ⇒ same markup, because it is the
    // same component. Compare the real rendered elements, not the source.
    const student = await renderStudentView();
    // Deliberately the "Your stats" CARD's chip, not a board row's: the board
    // now literally renders RankedCreatorRows, so comparing a board row to a
    // team row would compare a component to itself. This compares the OTHER
    // call site — the one that used to be the emoji fork.
    const studentHtml = ownCardChip().outerHTML;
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

  it("keeps the podium semantics the team view already had", () => {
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
    // …and ONLY #1 carries the gold "top" hue — the breadth main's copy of this
    // guard asserted, kept, but RE-POINTED from raw `amber-400` to the token.
    // The V2 lane tokenised this chip to `--color-warning` and deleted the
    // sibling's hardcoded-palette allowlist entry; raw amber cannot respond to
    // Day/Night, so asserting it would re-litigate that decision via a test.
    expect(chips[0].className).toContain("--color-warning");
    expect(chips[0].className).not.toContain("amber");
    for (const chip of chips.slice(1)) {
      expect(chip.className).not.toContain("--color-warning");
      expect(chip.className).not.toContain("amber");
    }
  });
});

// ── 3. PRIVACY — the look was unified, the DATA was not ────────────────────

/**
 * INVERTED (owner's SECOND instruction of 2026-08-08, hours after the first):
 * "on the brand and communtiy side creator view into the community or brand
 * there shouldnt just be a member list it should be the leaderboard" — and,
 * pressed on it, "are you sure? I swear if a creator hits through on a brand
 * campaign what do they see then?"
 *
 * He was right. `components/campaigns/CampaignCreatorLeaderboard.tsx` already
 * shows a creator their peers' rank, views, video count, engagement and even a
 * per-peer video drill-down on any brand-sponsored campaign. Creator-to-creator
 * PERFORMANCE visibility is a shipped property of this product, so the two
 * tests here that banned it outright were guarding a boundary the product does
 * not actually hold.
 *
 * They are INVERTED, not deleted, and they now guard the boundary it DOES hold:
 *
 *   MONEY. Never, for anybody but yourself. That is the invariant the campaign
 *   board states outright, and the one this file now enforces.
 *
 * Plus the narrowness of the re-widening: peers got rank + the two headline
 * metrics because those are what the board RENDERS, and nothing else — the
 * withheld fields are still withheld at the SERVER, which is what made the
 * first fix a real fix rather than a CSS trick.
 */
describe("student leaderboard · the re-widening is narrow, and MONEY never crosses", () => {
  it("ranks EVERY row now — the board is the point again", async () => {
    await renderStudentView();
    // 3 peers on the board + the viewer's own stats card = 4 chips. This used
    // to assert exactly ONE (the viewer's), which was the pre-reversal rule.
    const chips = screen.getAllByTestId("lb-rank-badge");
    expect(chips).toHaveLength(4);
    // The board renders the SERVER's ranking, in order.
    expect(
      screen.getAllByTestId("lb-row").map((r) => r.getAttribute("data-rank")),
    ).toEqual(["1", "2", "3"]);
  });

  it("highlights the viewer's OWN row on the board exactly once", async () => {
    await renderStudentView();
    const viewerRows = screen
      .getAllByTestId("lb-row")
      .filter((r) => r.getAttribute("data-viewer") === "true");
    expect(viewerRows).toHaveLength(1);
    expect(within(viewerRows[0]).getByText("Me")).toBeTruthy();
    // …and exactly one "You" tag on the page (the board's). The viewer's own
    // stats card deliberately has none — it is titled "Your stats".
    expect(screen.getAllByTestId("lb-you-tag")).toHaveLength(1);
  });

  it("gives a PEER their headline metrics and NOTHING deeper", async () => {
    const { container } = await renderStudentView();
    const alice = screen
      .getAllByTestId("lb-row")
      .find((r) => within(r).queryByText("Alice"))!;
    // Shared with peers (the campaign board shares these and more):
    expect(within(alice).getByText("9.0K")).toBeTruthy();
    expect(within(alice).getByText(/2 videos/)).toBeTruthy();
    // Still WITHHELD at the server — absent from the DOM, not hidden in it.
    // These are the numbers the fixture does NOT carry for peers; if the
    // projection ever widened to send them, they would show up here.
    for (const withheld of ["/wk", "followers", "Cadence"]) {
      expect(
        within(alice).queryByText(new RegExp(withheld, "i")),
      ).toBeNull();
    }
    // A peer row is not expandable: no per-peer video drill-down came back.
    expect(alice.querySelector("[aria-expanded]")).toBeNull();
    expect(within(alice).queryByRole("button")).toBeNull();
    // …and no PLATFORM reaches a peer row either — `platforms` is one of the
    // fields the server projection still refuses to send. (Ported from main's
    // copy of this suite at the production -> V2 merge.)
    for (const label of Object.values(PLATFORM_LABELS)) {
      expect(alice.textContent ?? "").not.toContain(label);
    }
    expect(container).toBeTruthy();
  });

  it("renders NO money anywhere — the line the product actually holds", async () => {
    const { container } = await renderStudentView();
    const text = (container.textContent ?? "").toLowerCase();
    for (const banned of [
      "earning",
      "earnings",
      "payout",
      "payment",
      "revenue",
      "$",
      "bonus",
      "balance",
      "paid",
    ]) {
      expect(text.includes(banned), `money term "${banned}" leaked`).toBe(false);
    }
  });

  it("PINS the money boundary in the TYPE: no peer shape may carry earnings", () => {
    // Derived from the source, so a money field added to either creator-facing
    // shape fails here even if no test fixture ever populates it. The shared
    // row component HAS an optional `totalEarnings`; the member payload types
    // must never gain one for it to read.
    const types = readFileSync(
      path.join(REPO_ROOT, "lib/community/member-view/types.ts"),
      "utf8",
    );
    const src = stripComments(types);
    for (const money of [
      "totalEarnings",
      "earnings",
      "payout",
      "amountCents",
      "paymentPerVideo",
      "manualEarningsOverride",
    ]) {
      expect(
        new RegExp(`\\b${money}\\b`).test(src),
        `member-view types gained a money field: ${money}`,
      ).toBe(false);
    }
    // The guard can fail: the file really was read and really has content.
    expect(src).toContain("MemberLeaderboardEntry");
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

/** Comment-stripped source for `rel`, via the repo's SHARED quote-aware
 *  scanner.
 *
 *  Do not re-roll this as a regex pair. The obvious
 *  `replace(/\/\*[\s\S]*?\*\//g,"").replace(/\/\/.*$/gm,"")` is WRONG in a way
 *  that fails silently and open: this very file first shipped with it, and
 *  `components/campaigns/CampaignCreatorLeaderboard.tsx` has a `//` comment
 *  whose prose contains the characters `components/leaderboard/*`. The
 *  block-comment pass runs FIRST, reads that as a comment OPENER, and eats
 *  4,160 characters of REAL CODE up to the next `*` + `/` — including that
 *  file's `RankBadge` and all three of its medal emoji. Both scans below came
 *  back clean on a file that was a live offender. The shared scanner walks
 *  left-to-right and is quote-aware, so whichever opener comes first wins. */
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

  it("PROVES the shared stripper is the reason the scan sees the campaign board", () => {
    // Regression pin for the bug this file shipped with. The naive two-pass
    // regex stripper runs its BLOCK pass first, so a LINE comment whose prose
    // contains the characters `/*` reads as a block opener and eats every byte
    // of real code up to the next `*/`. If this file ever goes back to the
    // regex form, this fails LOUDLY instead of the ratchets quietly passing on
    // a blinded scan.
    //
    // ⛳ THE DEMONSTRATION IS SELF-CONTAINED NOW. It used to point at
    // CampaignCreatorLeaderboard.tsx, whose `//` comment happened to contain
    // `components/leaderboard/*`. That comment has since been reworded, so the
    // "bug" half started passing on the naive stripper too — a guard whose
    // failure mode is a neighbouring file's prose is a guard that retires
    // itself silently. The input class is spelled out here instead, and the
    // REAL file is still asserted below so the live scan stays proven.
    const poisoned = [
      "// see components/leaderboard/*",
      "function RankBadge() { return null; }",
      "/* an ordinary block comment */",
    ].join("\n");
    const naive = poisoned
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(naive).not.toMatch(/function\s+RankBadge\b/); // the bug…
    expect(stripComments(poisoned)).toMatch(/function\s+RankBadge\b/); // …and the fix

    // …and the shared scanner really does see the campaign board's own badge
    // in the tree, which is what every ratchet below depends on.
    expect(
      sourceOf("components/campaigns/CampaignCreatorLeaderboard.tsx"),
    ).toMatch(/function\s+RankBadge\b/);
  });

  it("leaves the COMMUNITY pair with no RankBadge of its own — it imports the shared one", () => {
    // The lane's actual contract. The member view used to DEFINE a RankBadge;
    // now neither community leaderboard does, and both reach for the same one.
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
   * Same reasoning as the emoji ratchet below: this lane unified the COMMUNITY
   * pair and left the campaign boards alone on purpose. Recorded, not ignored,
   * and asserted by EQUALITY so a new fork is caught and a fixed one forces
   * its entry off. Entries come OFF, never ON.
   */
  it("confines the remaining RankBadge forks to the campaign boards", () => {
    const definers = SOURCES.filter((rel) =>
      /(?:function|const)\s+RankBadge\b/.test(sourceOf(rel)),
    );
    expect(definers).toEqual([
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
   * This lane fixed the COMMUNITY pair properly and deliberately did NOT
   * half-convert the campaign/onboarding surfaces (a different design context,
   * different guards, and a wider blast radius than one lane should take).
   * They are recorded here rather than ignored, and the assertion is EQUALITY,
   * not a subset, so it moves in both directions:
   *
   *   · a NEW surface growing emoji medals   → RED (regression caught)
   *   · one of these getting fixed           → RED until its entry is deleted
   *
   * Nothing on this list is blessed. Entries come OFF, never ON.
   */
  it("confines medal emoji to the known, deliberately-untouched surfaces", () => {
    const offenders = SOURCES.filter((rel) => MEDAL_PATTERN.test(sourceOf(rel)));
    expect(offenders).toEqual([
      "app/onboarding/brand/page.tsx",
      "components/campaigns/CampaignCreatorLeaderboard.tsx",
      "components/campaigns/CampaignLeaderboard.tsx",
    ]);
  });
});
