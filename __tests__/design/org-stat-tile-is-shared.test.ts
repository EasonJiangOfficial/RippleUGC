/**
 * ONE stat tile for every org surface — the guard that stops a seventh
 * hand-rolled variant.
 *
 * Owner, 2026-08-24, with two screenshots of "MEMBERS / 14" rendering as two
 * visibly different cards: *"is it me or are there design inconsistnacies with
 * the dashboard the person in the org sees vs what the team in the org sees...
 * can you scour all org surfaces and make sure theres no design
 * inconsistnacies?"*
 *
 * The cause was an unfinished migration, not a taste disagreement. The
 * RIPPLE x LINEAR redesign stripped three decorative devices off this card — a
 * 3px coloured bar across the top, a blurred corner glow, and a tinted icon
 * plate — and moved glyph colour to the shared meaning map. Three surfaces took
 * that change. Two were missed, and one of the two was then CLONED by
 * `CampaignAnalyticsSection`, whose card was documented as "the member-view
 * hero card design, campaign-flavored".
 *
 * That is the failure mode this file exists to make impossible: not "someone
 * wrote an ugly card", but "a redesign landed on four of six call sites and
 * nothing noticed for months". A reviewer cannot see the other five files.
 *
 * ── THE INVENTORY, WITH A VERDICT PER VARIANT ───────────────────────────────
 * CONVERGED onto `components/org/StatTile.tsx`:
 *   • MemberHeroKpiRow                (creator-facing member view)
 *   • OverviewTile / BrandOverviewSection (brand owner + community leader)
 *   • HeroCard / CampaignAnalyticsSection (creator, per-campaign analytics)
 *   • the empty-community fallback row in MemberLeaderboardClient
 *
 * DELIBERATELY DIFFERENT, and allowed to stay that way — see
 * `TILE_SHAPED_BUT_NOT_A_TILE` below for the per-file reason.
 *
 * ── WHAT THIS GUARD DOES *NOT* SAY ──────────────────────────────────────────
 * It does NOT say every org surface shows the same cards. The member view
 * omits the leader's Earnings/Payouts tile on purpose, and the leader shows the
 * roster with no delta while the member view shows a new-joins delta, because
 * those are different metrics. The rule is "same component, different data",
 * never "every surface identical". Data lives in the call sites; only the
 * markup is centralised.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { stripComments } from "./strip-comments";

const ROOT = process.cwd();
const SHARED = "components/org/StatTile.tsx";

/** Every .tsx under app/ and components/, tests excluded. */
function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    for (const entry of readdirSync(path.join(ROOT, rel))) {
      if (entry === "node_modules" || entry === "__tests__") continue;
      const child = path.join(rel, entry);
      const abs = path.join(ROOT, child);
      if (statSync(abs).isDirectory()) walk(child);
      else if (entry.endsWith(".tsx") && !entry.includes(".test.")) out.push(child);
    }
  };
  walk("app");
  walk("components");
  return out;
}

/**
 * Comment-stripped, because prose must never trip OR satisfy a source guard —
 * this file's own docstring names every banned class it forbids, and the
 * converged call sites describe the decorations they removed.
 */
const FILES = sourceFiles().map((rel) => ({
  rel,
  src: stripComments(readFileSync(path.join(ROOT, rel), "utf8")),
}));

/**
 * Tile-SHAPED files that are legitimately not `StatTile`, each with the reason
 * it is allowed to stay that way. Adding a line here is a design decision and
 * should read like one — "it was easier" is not a reason.
 */
const TILE_SHAPED_BUT_NOT_A_TILE: Record<string, string> = {
  "app/brand/dashboard/CostPerDownloadTile.tsx":
    "One metric, but it owns an inline month-by-month EDITOR (a button, a " +
    "number field, a save path) in the card header. StatTile has no room for " +
    "an editing affordance and should not grow one for a single caller. It " +
    "already uses the same type tokens, which is what actually has to match.",
  "components/brand/BrandSection.tsx":
    "BrandKpiRow is a caption-only KPI row on the brand roster page that took " +
    "the RIPPLE x LINEAR redesign correctly and renders no delta by design. " +
    "Folding it into StatTile is a real dedup and is tracked as follow-up " +
    "work; it is listed here because it is already visually conformant, not " +
    "because it is exempt.",
};

describe("org stat tiles — one component, guarded", () => {
  /**
   * The canonical tile is identified by its LABEL + VALUE token pair. Any file
   * carrying both is drawing a stat tile inline instead of rendering the
   * shared one.
   */
  it("only StatTile (and the declared exceptions) writes the tile markup inline", () => {
    const offenders = FILES.filter(
      (f) =>
        f.rel !== SHARED &&
        !(f.rel in TILE_SHAPED_BUT_NOT_A_TILE) &&
        f.src.includes("text-micro uppercase text-themed-muted") &&
        f.src.includes("nums text-heading-2"),
    ).map((f) => f.rel);

    expect(
      offenders,
      `these files hand-roll the org stat tile instead of rendering ${SHARED}. ` +
        "Render <StatTile> — or, if the card genuinely cannot be one, add it to " +
        "TILE_SHAPED_BUT_NOT_A_TILE with the reason.",
    ).toEqual([]);
  });

  /**
   * The three devices the redesign deleted. They are at ZERO occurrences right
   * now, so this is a clean tripwire: it fires the moment one is reintroduced,
   * which is exactly how the drift returned last time (copied out of a file
   * that had never been migrated).
   */
  it("the deleted decorations stay deleted", () => {
    const BANNED: ReadonlyArray<[string, string]> = [
      ["absolute inset-x-0 top-0 h-[3px]", "3px accent bar across the card top"],
      ["-right-10 -top-10", "blurred corner glow blob"],
      ["blur-2xl", "blurred corner glow blob"],
    ];
    for (const [needle, what] of BANNED) {
      const hits = FILES.filter((f) => f.src.includes(needle)).map((f) => f.rel);
      expect(
        hits,
        `${what} was removed by the RIPPLE x LINEAR redesign (spec §8: ornament ` +
          "that carries no information). It is back in these files.",
      ).toEqual([]);
    }
  });

  /** Nobody fakes the marker to slip past the assertion above. */
  it("the stat-tile test marker is emitted by exactly one file", () => {
    const emitters = FILES.filter((f) =>
      f.src.includes('data-testid="stat-tile"'),
    ).map((f) => f.rel);
    expect(emitters).toEqual([SHARED]);
  });

  /**
   * The substantive half: the four converged surfaces must still route through
   * the shared component. Ripping StatTile back out of any of them is how the
   * drift returns, and it would pass every assertion above.
   */
  it("every converged org surface renders the shared tile", () => {
    const CONVERGED = [
      "app/community-view/[communityId]/charts/MemberHeroKpiRow.tsx",
      "app/community-view/[communityId]/MemberLeaderboardClient.tsx",
      "app/brand/dashboard/BrandOverviewSection.tsx",
      "components/campaigns/analytics/CampaignAnalyticsSection.tsx",
    ];
    for (const rel of CONVERGED) {
      const src = stripComments(readFileSync(path.join(ROOT, rel), "utf8"));
      expect(
        src.includes('from "@/components/org/StatTile"'),
        `${rel} no longer imports the shared StatTile — it has drifted back to a ` +
          "hand-rolled card.",
      ).toBe(true);
    }
  });

  /**
   * The MONEY-FREE member lens. The guarantee is STRUCTURAL and lives in the
   * type, not in this component: if StatTile ever grows a money-aware prop, the
   * member path still cannot pass one, but the claim in its docstring would
   * stop being the reason why. Assert the shared component stays money-blind so
   * the two statements cannot drift apart.
   */
  it("StatTile knows nothing about money", () => {
    const code = stripComments(readFileSync(path.join(ROOT, SHARED), "utf8"));
    for (const needle of ["currency", "fmtCurrency", "earnings", "payout"]) {
      expect(
        code.toLowerCase().includes(needle),
        `${SHARED} must stay money-blind — it takes a pre-formatted string. ` +
          `Found "${needle}" in its implementation.`,
      ).toBe(false);
    }
  });
});
