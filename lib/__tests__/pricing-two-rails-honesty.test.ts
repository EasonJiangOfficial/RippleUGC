/**
 * THE PRICING SURFACES MUST TELL THE TRUTH ABOUT THE TWO RAILS.
 *
 * ═══ THE LIE THIS GUARD EXISTS TO PREVENT ══════════════════════════════════
 * V2 sells two fulfilment rails and only one of them costs credits:
 *
 *   API RAIL      Post-for-Me. On EVERY plan including LITE. Bounded by
 *                 `PLAN_LIMITS[plan].postsPerDay` and priced at ZERO credits —
 *                 the `POST` action was REMOVED from rate-table v2, not zeroed
 *                 (lib/credits/rates.ts), so there is literally no price to
 *                 charge and no top-up that can raise the cap.
 *   PREMIUM RAIL  The partner's phone farm — warm the account up, then post by
 *                 hand. Opt-in per post, PRO/MAX only, and the only posting
 *                 that spends credits.
 *
 * Until 2026-08-08 no pricing surface said any of that, and two of them did not
 * mention credits AT ALL. The default reading of "90 credits / month" beside
 * "60 posts / day" is that credits fund posting — on which reading MAX's 190
 * credits look like the entire difference between the tiers, and the tier looks
 * like a bad deal. That is exactly the conclusion the owner reached
 * independently ("MAX is dominated by Pro plus top-ups at every level of
 * usage"), and half of it was the pricing page's fault.
 *
 * ═══ WHY IT SCANS FILES RATHER THAN RENDERING ══════════════════════════════
 * The three surfaces are heavy client pages (framer-motion, next/navigation,
 * Stripe checkout). Their own suites already render them; this guard pins the
 * audited source each surface uses so none can quietly re-type a partial version
 * of the two-rail promise.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  PLAN_FEATURES,
  PLAN_RAILS_SUMMARY,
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
import { BOOSTED_BENEFIT_HEADLINE } from "@/lib/plan/boosted-campaigns";
import { landingPricing } from "@/lib/i18n/en/landing/pricing";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { CURRENT_BILLABLE_ACTIONS } from "@/lib/credits/rates";
import { DECIDE_POSTING_OPTIONS_SUMMARY } from "@/components/pricing/PostingRailsNote";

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

describe("every pricing surface states the two-rail rule", () => {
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

  it.each(PRICING_SURFACES)("%s states the two-rail fact", (file) => {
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
      expect(code).toMatch(
        /(?:\{(?:CARD_FEATURES|PLAN_FEATURES)\.map\(|DELTA_FEATURES\[c\.key\])/,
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
    // promise, or the API row is ever switched off for a tier, that surface
    // silently stops telling the truth — so it fails here instead.
    const api = PLAN_FEATURES.find((r) => /non-phone posting/i.test(r.name))!;
    const credits = PLAN_FEATURES.find((r) => /^Credits for/i.test(r.name))!;
    expect(api.name.toLowerCase()).toContain("no credits");
    expect(credits.name.toLowerCase()).toMatch(/premium posting/);
    expect(credits.name.toLowerCase()).toMatch(/editing/);
    for (const tier of SOLD_TIERS) {
      // The API row must be INCLUDED (a ✓ with its cap) on every tier — a
      // `false` here would render "no credits, ever" as an excluded feature.
      expect(api[tier], tier).not.toBe(false);
    }
    // The credits row renders on every card whatever its cell says: Lite shows
    // it as a ✗ and still reads "Credits for premium posting & editing".
    expect(PLAN_FEATURES).toContain(credits);
  });

  /**
   * ⚠️ THE DELTA MAY NOT SWALLOW EITHER RAIL (2026-09-03).
   *
   * `/pricing` cards now print only the rows that DIFFER from the tier below,
   * so a row that stopped differing would silently leave a card — and the two
   * rows above are the ones a card is not allowed to lose. They differ today
   * on every tier (40/60/100 a day; none/90/190 credits), so the delta keeps
   * them; the day a limit is flattened between two tiers this fails rather
   * than quietly dropping the fact from a card.
   */
  it("every /pricing card still carries BOTH rails after the delta", () => {
    const includedTierCount = (f: PlanFeature) =>
      SOLD_TIERS.filter((t) => f[t] !== false).length;
    const ordered = [...PLAN_FEATURES].sort(
      (a, b) => includedTierCount(b) - includedTierCount(a),
    );
    for (const tier of SOLD_TIERS) {
      const shown = tierDeltaFeatures(ordered, tier).map((f) => f.name);
      expect(shown.some((n) => /non-phone posting/i.test(n)), tier).toBe(true);
      expect(shown.some((n) => /^Credits for/i.test(n)), tier).toBe(true);
    }
  });

  it("the catalogue mirror is byte-identical to the constant", () => {
    // The whole point. If someone softens one and not the other, the landing
    // page and /pricing start telling customers different things about what
    // credits buy - which is the exact lie this file was written to stop.
    expect(landingPricing["plan.railsSummary"]).toBe(PLAN_RAILS_SUMMARY);
  });

  it("no surface re-types the sentence as a literal", () => {
    // A hand-copied twin is how one surface ends up saying something softer
    // after a later edit. The phrase below is distinctive enough that an
    // inlined copy is unmistakable.
    // ⚠️ KEEP THIS FRAGMENT IN STEP WITH `PLAN_RAILS_SUMMARY`. It was pinned to
    // the pre-2026-08-15 "credits are only for the phone-farm" wording, which
    // the customer-language rewrite deleted — leaving this assertion true of
    // every file in the repo and therefore proving nothing.
    for (const [file, code] of SURFACE_CODE) {
      expect(code, file).not.toContain("credits are only for hands-on posting");
    }
  });

  it("the sentence itself says the load-bearing things", () => {
    const s = PLAN_RAILS_SUMMARY.toLowerCase();
    expect(s).toContain("free on every plan");
    expect(s).toContain("non-phone posting");
    expect(s).not.toMatch(/\bapi\b/);
    expect(s).toContain("credits");
    expect(s).toMatch(/edit/);
    // Same object, not a copy — pricing-display re-exports it.
    expect(REEXPORTED_SUMMARY).toBe(PLAN_RAILS_SUMMARY);
  });

  it("the Decide explanation introduces the two posting options in order", () => {
    expect(DECIDE_POSTING_OPTIONS_SUMMARY).toBe(
      "You have two posting options. Normal posting does not use phones and is free on every plan, but it requires accounts that are already warmed up. Ripple phone posting is the hands-on option: our team warms up your accounts and posts for you on real phones. Credits apply only to phone posting and editing.",
    );
  });

  it("it speaks CUSTOMER language, not SUPPLIER vocabulary", () => {
    // ⛳ 2026-08-15. This sentence used to tell a paying customer their credits
    // were "only for the phone-farm rail (warm up + post by hand)". "Phone farm"
    // is how we describe our own SUPPLY internally — it is not a thing a
    // customer should read about their own account, and it renders on
    // app/page.tsx and every pricing surface.
    const s = PLAN_RAILS_SUMMARY.toLowerCase();
    expect(s).not.toMatch(/phone[\s-]?farm/);

    // And it must not merely DELETE the words — the benefit still has to be
    // stated, and stated by IMPORTING the one canonical customer phrasing
    // rather than re-typing it, so this surface and the campaign wizard can
    // never drift into two wordings of the same promise.
    expect(PLAN_RAILS_SUMMARY).toContain(BOOSTED_BENEFIT_HEADLINE);
  });

  it("the plan CARDS carry no supplier vocabulary either", () => {
    // Found in the same sweep and one line further down the same page: PRO's
    // tagline read "the credits to run the phone-farm rail". A single fixed
    // sentence is worth little while the card above it still says the quiet
    // part — so both are pinned, by the SAME rule the boosted-campaign benefit
    // copy states outright (lib/plan/boosted-campaigns.ts).
    for (const [tier, tagline] of Object.entries(PLAN_CARD_TAGLINES)) {
      expect(tagline.toLowerCase(), tier).not.toMatch(
        /phone[\s-]?farm|partner rail|fulfilment/,
      );
    }
    for (const tier of SOLD_TIERS) {
      const bullets = PLAN_CARD_HIGHLIGHTS[tier].join(" | ").toLowerCase();
      expect(bullets, tier).not.toMatch(
        /phone[\s-]?farm|partner rail|fulfilment/,
      );
    }
  });
});

describe("the comparison table names the rail each row governs", () => {
  it("the posts row is explicitly the API rail and explicitly credit-free", () => {
    const row = PLAN_FEATURES.find((r) => /non-phone posting/i.test(r.name));
    expect(row, "no non-phone posting row in PLAN_FEATURES").toBeDefined();
    expect(row!.name.toLowerCase()).toContain("no credits");
    // And it still quotes the enforced caps rather than prose.
    for (const tier of SOLD_TIERS) {
      expect(row![tier]).toBe(`${PLAN_LIMITS[tier].postsPerDay} / day`);
    }
  });

  it("there IS a credits row, and it says what credits buy", () => {
    // It did not exist at all before 2026-08-08 — the single biggest per-month
    // difference between PRO and MAX was absent from the comparison table.
    const row = PLAN_FEATURES.find((r) => /^Credits for/i.test(r.name));
    expect(row, "no credits row in PLAN_FEATURES").toBeDefined();
    expect(row!.name.toLowerCase()).toMatch(/premium posting/);
    expect(row!.name.toLowerCase()).toMatch(/editing/);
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
      expect(bullets, tier).toContain(`${allotment} credits`);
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
