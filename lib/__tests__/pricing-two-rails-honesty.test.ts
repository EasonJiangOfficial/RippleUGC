/**
 * THE PRICING SURFACES MUST TELL THE TRUTH ABOUT POSTING AND CREDITS.
 *
 * ⬅️ 2026-10-21 — THERE IS ONE RAIL NOW. Boosted (phone) posting has ended
 * (owner: "boosted posting no longer exists"), and credits are for editing
 * only (owner: "Editing only, no refund"). This file used to pin the TWO-rail
 * story (a free API rail and a credit-spending phone rail, with the boosted
 * benefit headline imported into the summary). Those assertions encoded a
 * product the owner retired, so they were rewritten, not loosened:
 *
 *   POSTING   On EVERY plan, bounded by `PLAN_LIMITS[plan].postsPerDay`, and
 *             priced at ZERO credits — `POST` is not a current billable action
 *             (lib/credits/rates.ts), so no top-up can raise the cap.
 *   CREDITS   Pay for editing, and nothing else.
 *
 * The failure this still guards against is the same one: a buyer reading
 * "N credits / month" beside "N posts / day" as a posting budget.
 *
 * ═══ WHY IT SCANS FILES RATHER THAN RENDERING ══════════════════════════════
 * The three surfaces are heavy client pages. Their own suites render them;
 * this guard pins the audited source each surface uses so none can quietly
 * re-type a partial version of the promise.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  NON_PHONE_POSTING_FEATURE,
  PLAN_FEATURES,
  PLAN_RAILS_SUMMARY,
  PLAN_RAILS_TIP,
  PLAN_LIMITS,
  type PlanFeature,
} from "@/lib/plan-features";
import {
  PLAN_CARD_HIGHLIGHTS,
  PLAN_CARD_TAGLINES,
  PLAN_LANDING_INCLUDED,
  PLAN_RAILS_SUMMARY as REEXPORTED_SUMMARY,
  SOLD_TIERS,
  tierDeltaFeatures,
} from "@/lib/pricing-display";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { CURRENT_BILLABLE_ACTIONS, priceCredits } from "@/lib/credits/rates";

const REPO_ROOT = path.resolve(__dirname, "../..");

/** The three surfaces that quote a price to a customer. */
const PRICING_SURFACES = [
  "app/LandingClient.tsx",
  "app/pricing/page.tsx",
  "app/pricing/decide/page.tsx",
] as const;

/** STRIP COMMENTS — the rails are discussed at length in docblocks on all three. */
function codeOnly(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const SURFACE_CODE = new Map<string, string>(
  PRICING_SURFACES.map((f) => [
    f,
    codeOnly(readFileSync(path.join(REPO_ROOT, f), "utf8")),
  ]),
);

describe("the scan is not vacuous", () => {
  it("read three real surfaces and comment-stripping left the code", () => {
    expect(SURFACE_CODE.size).toBe(3);
    for (const [file, code] of SURFACE_CODE) {
      expect(code.length, file).toBeGreaterThan(2000);
      expect(code, file).toContain("PRICING");
    }
  });
});

describe("every pricing surface states the posting and credits rule", () => {
  // ⚠️ `app/page.tsx` NO LONGER RENDERS THE CONSTANT, and that is correct.
  // The landing page was translated into hi/tl/ur/id on 2026-08-31, so its
  // copy has to come from the catalogue - a hard-coded English constant in a
  // translated page is untranslatable by construction. /pricing uses the
  // comparison rows, while Decide uses its own ordered explanation.
  //
  // That split would ordinarily defeat this whole guard: one sentence, two
  // hand-maintained copies, free to drift into two different promises about
  // what customers are charged for. So the "ONE source" rule is enforced a
  // second way below - the catalogue string must equal the constant EXACTLY -
  // which is stricter than what this file asserted before, not looser.
  const I18N_SOURCED = new Set(["app/LandingClient.tsx"]);

  // ═══ 2026-08-31: THE ASSERTION IS "THE FACT SURVIVES", NOT "THIS SENTENCE
  // RENDERS" ════════════════════════════════════════════════════════════════
  // Owner, on the /pricing paragraph: "remove this subtext". It was redundant
  // there and only there — every plan card on that page already states BOTH
  // halves of it as its own feature row, on every sold tier:
  //
  //   "API auto-posting: no credits, ever: 40 / day"          (free API rail)
  //   "Credits for premium posting & editing (0.5 per ...)"   (what credits buy)
  //
  // …the second as a ✗ row on Lite, which still says what credits are for.
  //
  // So the guard is NOT weakened and NOT exempted: a surface must still state
  // the two-rail fact, it may now do so through the comparison rows instead of
  // the paragraph. What is forbidden — a surface that quotes a price and says
  // NEITHER — is still forbidden, and `PLAN_FEATURES_STATES_THE_FACT` below
  // pins the rows that are now carrying it.
  const ROWS_SOURCED = new Set(["app/pricing/page.tsx"]);
  const DECIDE_SOURCED = new Set(["app/pricing/decide/page.tsx"]);

  it.each(PRICING_SURFACES)("%s states the posting and credits fact", (file) => {
    const code = SURFACE_CODE.get(file)!;
    if (I18N_SOURCED.has(file)) {
      expect(code).toMatch(/\{t\("plan\.railsSummary"\)\}/);
      return;
    }
    if (ROWS_SOURCED.has(file)) {
      // It carries the fact by RENDERING the comparison rows, so it must
      // actually render them — mapping over PLAN_FEATURES (directly, or via a
      // local re-ordering of it) inside JSX.
      expect(code).toContain("PLAN_FEATURES");
      // ⬅️ 2026-09-03: each card now maps its own DELTA against the tier below
      // (`DELTA_FEATURES[c.key]`, derived from CARD_FEATURES) instead of the
      // whole table. The rows still come from PLAN_FEATURES and nowhere else,
      // which is what this pins; that the two-rail ROWS survive the delta on
      // every tier is asserted separately, below.
      // ⬅️ 2026-10-21: the cards read their delta through `deltaFor(c.index)`,
      // which wraps the same shared `tierDeltaFeatures(CARD_FEATURES, …)`.
      expect(code).toMatch(
        /(?:\{(?:CARD_FEATURES|PLAN_FEATURES)\.map\(|DELTA_FEATURES\[c\.key\]|deltaFor\(c\.index\))/,
      );
      expect(code).toContain("tierDeltaFeatures(CARD_FEATURES");
      return;
    }
    if (DECIDE_SOURCED.has(file)) {
      expect(code).toContain("DECIDE_POSTING_OPTIONS_SUMMARY");
      expect(code).toMatch(/\{DECIDE_POSTING_OPTIONS_SUMMARY\}/);
      return;
    }
    expect(code).toContain("PLAN_RAILS_SUMMARY");
    // Rendered, not merely imported.
    expect(code).toMatch(/\{PLAN_RAILS_SUMMARY\}/);
  });

  it("PLAN_FEATURES really does state both halves, on every sold tier", () => {
    // This is what a row-sourced surface is leaning on. If either row loses its
    // promise, or the posts row is ever switched off for a tier, that surface
    // silently stops telling the truth — so it fails here instead.
    const posts = PLAN_FEATURES.find((r) => r.name === NON_PHONE_POSTING_FEATURE)!;
    const credits = PLAN_FEATURES.find((r) => /^Credits for/i.test(r.name))!;
    expect(posts).toBeDefined();
    expect(credits.name.toLowerCase()).toMatch(/editing/);
    expect(credits.name.toLowerCase()).not.toMatch(/premium|boost|phone/);
    for (const tier of SOLD_TIERS) {
      // The posts row must be INCLUDED (a ✓ with its cap) on every tier.
      expect(posts[tier], tier).not.toBe(false);
    }
    // The credits row renders on every card whatever its cell says.
    expect(PLAN_FEATURES).toContain(credits);
  });

  /**
   * ⚠️ THE DELTA MAY NOT SWALLOW EITHER ROW (2026-09-03).
   *
   * `/pricing` cards print only the rows that DIFFER from the tier below, so a
   * row that stopped differing would silently leave a card — and the two rows
   * above are the ones a card is not allowed to lose. Pro lists in full and
   * Max differs from it on both (10 vs 40 a day; its own allotment), so the
   * delta keeps them; the day a limit is flattened between the two tiers this
   * fails rather than quietly dropping the fact from a card.
   */
  it("every /pricing card still carries BOTH rows after the delta", () => {
    const includedTierCount = (f: PlanFeature) =>
      SOLD_TIERS.filter((t) => f[t] !== false).length;
    const ordered = [...PLAN_FEATURES].sort(
      (a, b) => includedTierCount(b) - includedTierCount(a),
    );
    for (const tier of SOLD_TIERS) {
      const shown = tierDeltaFeatures(ordered, tier).map((f) => f.name);
      expect(shown.includes(NON_PHONE_POSTING_FEATURE), tier).toBe(true);
      expect(shown.some((n) => /^Credits for/i.test(n)), tier).toBe(true);
    }
  });

  // ⬅️ "the catalogue mirror is byte-identical to the constant" stood here.
  // It duplicated lib/i18n/__tests__/landing-pricing-copy-matches-source.test.ts
  // ("the two-rails sentence matches PLAN_RAILS_SUMMARY"), which still owns that
  // guard next to the catalogue it reads.

  it("no surface re-types the sentence as a literal", () => {
    // A hand-copied twin is how one surface ends up saying something softer
    // after a later edit. The phrase below is distinctive enough that an
    // inlined copy is unmistakable.
    // ⚠️ KEEP THIS FRAGMENT IN STEP WITH `PLAN_RAILS_SUMMARY`.
    // ⬅️ 2026-10-21: the sentence became "Posting is free on every plan.
    // Credits are only for editing." (owner: boosted posting ended).
    expect(PLAN_RAILS_SUMMARY).toContain("Posting is free on every plan");
    for (const [file, code] of SURFACE_CODE) {
      expect(code, file).not.toContain("Posting is free on every plan");
    }
  });

  it("the sentence itself says the load-bearing things", () => {
    const s = PLAN_RAILS_SUMMARY.toLowerCase();
    expect(s).toContain("every plan");
    expect(s).toContain("posting is free");
    expect(s).toContain("credits are only for editing");
    expect(s).not.toMatch(/\bapi\b/);
    // Same object, not a copy — pricing-display re-exports it.
    expect(REEXPORTED_SUMMARY).toBe(PLAN_RAILS_SUMMARY);
  });

  it("no boosted, phone or premium copy survives in the sentence or its tip", () => {
    // Owner, 2026-10-21: boosted posting no longer exists, and "premium" is
    // never the owner's vocabulary.
    for (const text of [PLAN_RAILS_SUMMARY, PLAN_RAILS_TIP]) {
      expect(text.toLowerCase()).not.toMatch(/boost|phone|premium|warm(s|ed)? (it )?up for you/);
    }
    expect(PLAN_RAILS_TIP.toLowerCase()).toContain("never costs credits");
  });

  it("the plan CARDS carry no supplier vocabulary either", () => {
    // Found in the same sweep and one line further down the same page: PRO's
    // tagline read "the credits to run the phone-farm rail". A single fixed
    // sentence is worth little while the card above it still says the quiet
    // part — so both are pinned, by the SAME rule the boosted-campaign benefit
    // copy states outright (lib/plan/boosted-campaigns.ts).
    for (const [tier, tagline] of Object.entries(PLAN_CARD_TAGLINES)) {
      expect(tagline.toLowerCase(), tier).not.toMatch(
        /phone[\s-]?farm|partner rail|fulfilment|boost|premium/,
      );
    }
    for (const tier of SOLD_TIERS) {
      const bullets = [
        ...PLAN_CARD_HIGHLIGHTS[tier],
        ...PLAN_LANDING_INCLUDED[tier],
      ]
        .join(" | ")
        .toLowerCase();
      expect(bullets, tier).not.toMatch(
        /phone[\s-]?farm|partner rail|fulfilment|boost|premium/,
      );
    }
  });
});

describe("the comparison table names what each row governs", () => {
  it("the posts row quotes the enforced caps", () => {
    const row = PLAN_FEATURES.find((r) => r.name === NON_PHONE_POSTING_FEATURE);
    expect(row, "no posts-per-day row in PLAN_FEATURES").toBeDefined();
    for (const tier of SOLD_TIERS) {
      expect(row![tier]).toBe(`${PLAN_LIMITS[tier].postsPerDay} / day`);
    }
  });

  it("there IS a credits row, and it says credits buy editing — at the rate table's price", () => {
    const row = PLAN_FEATURES.find((r) => /^Credits for/i.test(r.name));
    expect(row, "no credits row in PLAN_FEATURES").toBeDefined();
    expect(row!.name).toBe(`Credits for editing (${priceCredits("EDIT")} per video)`);
    expect(row!.pro).toBe(`${MONTHLY_CREDIT_ALLOTMENT.PRO} credits / month`);
    expect(row!.max).toBe(`${MONTHLY_CREDIT_ALLOTMENT.MAX} credits / month`);
  });

  it("LITE's credits cell is FALSE, never the number 0", () => {
    // Spec Q8's cardinal rule: LITE is OUTSIDE the credit system, not on an
    // empty balance. A "0 credits" cell is the marketing-side expression of the
    // exact model that would block every LITE user with INSUFFICIENT_CREDITS.
    const row = PLAN_FEATURES.find((r) => /^Credits for/i.test(r.name))!;
    expect(row.lite).toBe(false);
    expect(String(row.lite)).not.toContain("0");
    expect(MONTHLY_CREDIT_ALLOTMENT).not.toHaveProperty("LITE");
  });

  it("the API rail really is unpriced — the table is not just claiming it", () => {
    expect(
      (CURRENT_BILLABLE_ACTIONS as readonly string[]).includes("POST"),
      "an API post now costs credits; every 'no credits' claim above is false",
    ).toBe(false);
  });
});

describe("the cards quote the credit allotments they are selling", () => {
  it("PRO and MAX highlight bullets both name their allotment", () => {
    for (const tier of ["pro", "max"] as const) {
      const bullets = PLAN_CARD_HIGHLIGHTS[tier].join(" | ");
      const allotment = MONTHLY_CREDIT_ALLOTMENT[
        tier.toUpperCase() as "PRO" | "MAX"
      ];
      expect(bullets, tier).toContain(`${allotment} editing credits`);
    }
  });

  it("LITE's card still names no credits at all", () => {
    const lite = [
      ...PLAN_CARD_HIGHLIGHTS.lite,
      ...PLAN_LANDING_INCLUDED.lite,
    ]
      .join(" | ")
      .toLowerCase();
    expect(lite).not.toContain("credit");
  });

  it("the MAX card no longer differs from PRO by a single number", () => {
    // The defect this whole lane exists to fix, pinned. Before 2026-08-08 both
    // cards read [Unlimited campaigns · N posts/day · AI research agent] and the
    // ONLY visible difference was 60 vs 100.
    const pro = new Set(PLAN_CARD_HIGHLIGHTS.pro);
    const differing = PLAN_CARD_HIGHLIGHTS.max.filter((b) => !pro.has(b));
    expect(differing.length).toBeGreaterThan(1);
  });
});
