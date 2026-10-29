/**
 * Landing pricing section — THREE cards, Lite, Pro and Max, and nothing in
 * front of them.
 *
 * ⛔ INVERTED AGAIN 2026-10-23. Owner: *"make sure lite plan is still a thing
 * and shows up on landing page, also get rid of the typeform thing and just
 * show the pricing cards"*. So the cases that required two columns, no Lite
 * card, a credits row with an `i`, and cards that stayed unrendered until a
 * typeform was finished now require the opposite. The file keeps its name so
 * the history below stays readable as a diff.
 *
 * It has asserted, in turn, that the entry tier's card was present
 * (2026-07-31), absent (2026-08-04 — owner: *"don't even mention [it]. It's
 * legacy for legacy people."*), present (2026-08-10 — owner: *"where is the
 * light plan? Light plan should be a card as well. I already told you all
 * this before."*), absent again (2026-10-21, "Old plans exactly"), and now
 * present. The tier itself was never touched through any of it: it stayed
 * priced in lib/pricing-display.ts. Only ACQUISITION flipped, which is why the
 * PRICING assertions at the bottom have outlived every revision.
 *
 * `app/LandingClient.tsx` is a heavy "use client" component (framer-motion,
 * several `ssr:false` dynamic imports), so a full jsdom render is slow and
 * fragile. This follows the repo's static-source guard convention for that
 * file and pairs it with assertions on the DATA the cards render. The rendered
 * DOM is covered by components/pricing/__tests__/landing-plan-cards.test.tsx.
 *
 * Paths resolve from `process.cwd()`, never `import.meta.url`: this repo's
 * checkout path contains spaces and a file:// URL mangles them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

import {
  PLAN_CARD_LINES,
  PLAN_LANDING_NOT_INCLUDED_LITE,
  PRICING,
  SOLD_TIERS,
  YEARLY_MONTHLY_PRICE,
} from "@/lib/pricing-display";
import { CARD_TIERS } from "@/lib/i18n/en/landing/pricing";
/**
 * ⬅️ 2026-08-31, THE LANDING PAGE WAS TRANSLATED. Every user-visible sentence
 * on the landing page moved into the `landing` catalogue namespace, so a guard
 * that greps the PAGE for an English phrase would pass vacuously against a
 * `t("…")` call it cannot read. The repo's own source-guard idiom applies one
 * level deeper: assert the CALL SITE in the page source AND the ENGLISH VALUE
 * in the catalogue. Both halves are required.
 */
import { landing } from "@/lib/i18n/en/landing";

const source = readFileSync(join(process.cwd(), "app/LandingClient.tsx"), "utf8");

const pricingSection = source.slice(
  source.indexOf('<section id="pricing" data-landing-anchor>'),
  source.indexOf('{/* (removed: "How we stack up"'),
);

/** Comments stripped — the JSX comments here deliberately QUOTE the shapes
 *  some of these assertions forbid (the preserved disabled-feature rows, the
 *  owner quotes). Assert against what renders, not against the notes. */
const stripComments = (s: string) =>
  s
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");
const pricingCode = stripComments(pricingSection);

describe("landing pricing section renders all three SOLD tiers", () => {
  it("extracted a non-trivial pricing section (guards the slice itself)", () => {
    // If the section markers are ever renamed, every other test here would
    // vacuously pass against an empty string. Fail loudly instead.
    expect(pricingSection.length).toBeGreaterThan(1000);
    expect(pricingSection).toContain('t("flow.cards.monthly")');
    expect(pricingSection).toContain('t("flow.cards.yearly")');
    // The eyebrow is the section's heading again, now that no flow carries it.
    expect(pricingSection).toContain('t("pricing.costEyebrow")');
    expect(landing["pricing.costEyebrow"]).toBe("And what it costs");
  });

  it("sells Lite, Pro and Max, in ascending order", () => {
    expect(pricingSection).toMatch(/name: "Lite"/);
    expect(pricingSection).toMatch(/name: "Pro"/);
    expect(pricingSection).toMatch(/name: "Max"/);
    expect([...SOLD_TIERS]).toEqual(["lite", "pro", "max"]);
    expect([...CARD_TIERS]).toEqual(["lite", "pro", "max"]);
    // The cards map the catalogue's own tier list, so a fourth tier cannot be
    // added to one and forgotten in the other.
    expect(pricingCode).toContain("CARD_TIERS.map(");
  });

  it("the Lite card has no badge and is not the featured one", () => {
    // The pre-#1834 shape: Zap icon, no badge key, not featured.
    expect(pricingCode).toMatch(
      /key === "lite"\s*\?\s*\{ key, name: "Lite", Icon: Zap, badgeKey: null, featured: false \}/,
    );
    expect(pricingCode).toMatch(/name: "Pro",[^}]*featured: true/);
    expect(pricingCode).toMatch(/name: "Max",[^}]*featured: false/);
  });

  it("Choose Lite / Pro / Max carries the tier — a bare /register used to drop it", () => {
    // The defect: all three cards linked to `/register`, so "Choose Lite"
    // created a MAX trial with no memory of the click. The href is built from
    // the mapped card key so a fourth tier cannot silently go bare.
    expect(pricingCode).toContain(
      "href={`/register?plan=${card.key}&interval=${yearly ? \"yearly\" : \"monthly\"}`}",
    );
    // The label is keyed, and the tier arrives as the `{plan}` token — so the
    // CTA still names the card it belongs to, in every language.
    expect(pricingCode).toContain('t("pricing.choose", { plan: card.name })');
    expect(landing["pricing.choose"]).toBe("Choose {plan}");
  });

  it("renders THREE cards from one mapped list, and the grid says so", () => {
    // A grid whose column count disagrees with the card count is the likely
    // half-done edit (a two-column grid held three cards for six days once).
    expect(pricingSection).toContain("md:grid-cols-3");
    expect(pricingSection).not.toContain("md:grid-cols-2");
    // One card body, mapped — not three hand-written ones that can drift. The
    // shared record is read through `planLines(t, tier)`: ONE list per tier
    // from ONE place, never a per-tier literal.
    expect(pricingCode.match(/planLines\(t, card\.key\)/g)).toHaveLength(1);
    for (const tier of ["lite", "pro", "max"]) {
      expect(pricingCode).not.toContain(`planLines(t, "${tier}")`);
      expect(pricingCode).not.toContain(`PLAN_CARD_LINES.${tier}`);
    }
    expect(pricingCode).not.toContain("PLAN_LANDING_INCLUDED");
    // THE GRID IS AS WIDE AS THE SECTION. Equal columns, 24px gap, and no
    // max-w on the grid — the width is .landing-container's.
    const grid = pricingCode.match(/className="[^"]*md:grid-cols-3[^"]*"/)![0];
    expect(grid).toContain("gap-6");
    expect(grid).not.toMatch(/max-w-|mx-auto/);
  });

  it("keeps the section on the Klein-blue ground the --loud labels are legible on", () => {
    // `.landing-quiz` re-grounds `--loud-*`; `.surface-display` paints the
    // plate from `--loud`. Without both, the Monthly / Yearly labels vanish.
    expect(pricingCode).toContain('className="landing-quiz surface-display"');
  });

  it("has no per-card earnings badge: the card carries the price", () => {
    expect(pricingCode).not.toContain("<PlanEarningsBadge");
    expect(pricingCode).not.toContain("computePersonalizedPlanProjection");
    // The stale headlines must not be anywhere on the page as literals.
    expect(source).not.toContain("$1,500");
    expect(source).not.toContain("$5,000+");
  });

  it("has no orphaned Free / $0 / forever copy left from the old card", () => {
    expect(pricingSection).not.toContain("$0");
    expect(pricingSection).not.toContain("/forever");
    expect(pricingSection).not.toContain(">Free<");
    expect(pricingSection).not.toContain("After your 7-day trial ends");
    expect(pricingSection).not.toContain("Your plan when the trial ends");
  });

  it("drives every card from PRICING rather than hard-coded dollars", () => {
    for (const field of ["monthly", "yearlyMonthly", "yearlyTotal"] as const) {
      expect(pricingSection).toContain(`PRICING[card.key].${field}`);
    }
    for (const tier of SOLD_TIERS) {
      expect(pricingSection).not.toContain(`$${PRICING[tier].monthly}/mo`);
    }
  });

  it("formats prices through formatPrice so cents never render as '107.5'", () => {
    expect(pricingSection).toContain("formatPrice(");
  });

  it("states each card's OWN discount next to its own total, and claims no shared ceiling", () => {
    expect(pricingSection).not.toContain("Save up to 29%");
    expect(pricingSection).not.toContain("ANNUAL_MONTHS_FREE");
    expect(pricingSection).not.toContain("months free");
    expect(pricingSection).not.toContain("ANNUAL_DISCOUNT_PERCENT_MAX");
    expect(pricingSection).not.toContain("pricing.saveUpTo");
    expect(pricingSection).toContain("annualDiscountPercent");
  });

  it("does not render the removed brand/enterprise custom-pricing band", () => {
    expect(pricingSection).not.toContain("FOR BRANDS");
    expect(pricingSection).not.toContain("Brand: Custom Pricing");
    expect(pricingSection).not.toContain("Per-seat pricing for your team");
  });

  it("shows the absences Lite and Pro genuinely have", () => {
    // Listing a tier without listing what it lacks is the dishonest option.
    expect(pricingCode).toContain("planNotLines(t, card.key).map");
    expect(pricingCode).toContain('t("plan.notHeading")');
    expect(PLAN_CARD_LINES.lite.not.length).toBeGreaterThan(0);
    expect(PLAN_CARD_LINES.pro.not.length).toBeGreaterThan(0);
    expect(PLAN_CARD_LINES.max.not).toEqual([]);
  });

  it("⛔ prints NO credit count and carries no credits tip or footnote", () => {
    // Owner, 2026-10-23: "Just offer editing services for Pro and Max. Don't
    // offer any credits." The credits `i`, its index helper and the posting
    // rails footnote are gone with the credit lines they sat on.
    expect(pricingCode).not.toContain("CreditsTip");
    expect(pricingCode).not.toContain("planCreditsLineIndex");
    expect(pricingCode).not.toContain("creditsLineIndex");
    expect(pricingCode).not.toContain("PostingRailsNote");
    expect(pricingCode).not.toContain("plan.railsSummary");
    for (const tier of SOLD_TIERS) {
      expect(PLAN_CARD_LINES[tier].get.join(" | "), tier).not.toMatch(/credit/i);
    }
  });
});

describe("THE TRIAL IS THE MAX BUTTON", () => {
  /*
   * Owner: *"get rid of this card and change button on max to 7 day free trial
   * of max"* (2026-09-01). The trial has exactly one entry point, and these
   * assertions pin that. The button promises DAYS (lib/trial-gate.ts: the
   * clock is the ONLY thing that ends a trial), and the caption beneath it is
   * the one place the duration and the trial's edited videos are stated, both
   * through tokens.
   */
  it("has deleted the START HERE trial card and every key it owned", () => {
    for (const key of [
      "pricing.startHere",
      "pricing.trialHeading",
      "pricing.trialBody",
      "pricing.trialStep1",
      "pricing.trialStep2",
      "pricing.trialStep3",
      "pricing.trialStep4",
      "pricing.trialCta",
    ]) {
      expect(source).not.toContain(`t("${key}"`);
      expect(landing).not.toHaveProperty(key);
    }
    expect(stripComments(source)).not.toContain("Claim your");
  });

  it("puts the trial on the MAX button, and only there", () => {
    expect(pricingSection).toContain('t("pricing.trialCtaMax", TRIAL_VARS)');
    expect(landing["pricing.trialCtaMax"]).toBe("Start your free trial");
    expect(landing["pricing.trialCtaMax"]).not.toMatch(/\d/);
    expect(landing["pricing.trialCtaMax"]).not.toMatch(/\bvideos?\b/i);
    // The caption is the one place the duration survives, and it is a token.
    expect(landing["pricing.trialFinePrint"]).toContain("{days}");
    // Three branches on the Max card, each a different consequence of the same
    // fact: the filled-button treatment, the label itself, and the "no card
    // required" fine print. A fourth means something new got attached to Max
    // and should be read before it ships.
    expect(pricingCode.match(/card\.key === "max"/g)).toHaveLength(3);
    // ⛔ And no OTHER tier may claim a trial.
    expect(pricingCode).not.toContain('card.key === "lite" ? t("pricing.trial');
    expect(pricingCode).not.toContain('card.key === "pro" ? t("pricing.trial');
  });

  it("keeps the trial button on registration, NOT on a checkout", () => {
    // A button reading "free trial" that opens a card form is the worst
    // outcome available on this page. Every card, Max included, uses the one
    // templated href.
    expect(pricingCode).toContain(
      "href={`/register?plan=${card.key}&interval=${yearly ? \"yearly\" : \"monthly\"}`}",
    );
    expect(pricingCode).not.toContain("checkout");
    expect(pricingCode.toLowerCase()).not.toContain("stripe");
  });

  it("says 'No card required. 7 days free, with 5 edited videos.' from tokens, never literals", () => {
    expect(pricingSection).toContain('t("pricing.trialNoCard")');
    expect(landing["pricing.trialNoCard"]).toBe("No card required.");
    expect(pricingSection).toContain('t("pricing.trialFinePrint", TRIAL_VARS)');
    // SPEC CHANGE 2026-10-23: it read "{days} days free, with credits for
    // {edits} edited videos." Plans offer editing, not credits.
    expect(landing["pricing.trialFinePrint"]).toBe(
      "{days} days free, with {edits} edited videos.",
    );
    expect(landing["pricing.trialFinePrint"]).not.toMatch(/credit|\d/i);
  });

  it("has deleted the TRY MAX FREE eyebrow pill, element and key", () => {
    expect(source).not.toContain('t("pricing.trialPill")');
    expect(landing).not.toHaveProperty("pricing.trialPill");
    for (const key of [
      "pricing.headingLead",
      "pricing.headingAccent",
      "pricing.flowSubhead",
    ]) {
      expect(source).not.toContain(`t("${key}")`);
      expect(landing).not.toHaveProperty(key);
    }
  });

  it("keeps the per-card '7-day trial starts on Max' footnote deleted", () => {
    expect(source).not.toContain("trial starts on Max");
    expect(source).not.toContain("Start with a 7-day free trial");
  });
});

describe("⛔ THERE IS NO TYPEFORM IN FRONT OF THE CARDS (owner, 2026-10-23)", () => {
  // 2026-10-23 ruling: the typeform's code is deleted, so its stylesheet goes
  // with it. No selector may style the deleted flow, and no comment may name
  // a deleted file as if it were live.
  it("app/globals.css carries no typeform styles", () => {
    const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
    expect(css).not.toMatch(/\[data-flow-/);
    expect(css).not.toMatch(/--flow-/);
    expect(css).not.toMatch(/@keyframes flow-/);
    expect(css).not.toContain("EarningsFlow");
    expect(css).not.toContain("components/pricing/flow/");
  });

  /*
   * The cards used to be a conditional render behind `flowAnswers`, which was
   * null until a four-question typeform finished (owner, three times: "I
   * shouldn't be able to see this unless I finish the typeform"). The owner
   * then reversed it: "get rid of the typeform thing and just show the pricing
   * cards". Every property below is the exact inverse of the gate it replaces,
   * and the typeform's files are asserted gone so it cannot creep back in.
   */
  it("the section mounts no flow, holds no answers state and gates nothing", () => {
    // The deleted component's name is assembled, not written, so a repo-wide
    // search for it finds only live references.
    const flow = ["Earnings", "Flow"].join("");
    for (const gone of [
      flow,
      "flowAnswers",
      "flowNeeds",
      "flowBoot",
      "recommendedTier",
      "recommendPlan",
      "readAnswers",
      "isStale",
      "plan.recommendedForYou",
      "plan-recommended",
    ]) {
      expect(source, gone).not.toContain(gone);
    }
  });

  it("the cards are rendered unconditionally: no `? (` gate wraps the grid", () => {
    // The grid, the toggle and the cards sit directly in the section's own
    // markup; nothing before them returns null.
    const toggle = pricingCode.indexOf("<Toggle");
    const grid = pricingCode.indexOf("md:grid-cols-3");
    expect(toggle).toBeGreaterThan(-1);
    expect(grid).toBeGreaterThan(toggle);
    const beforeGrid = pricingCode.slice(0, grid);
    expect(beforeGrid).not.toMatch(/\?\s*\(\s*<(div|motion)/);
    expect(beforeGrid).not.toMatch(/&&\s*\(/);
  });

  it("the typeform's components, recommender and graphics are deleted from the tree", () => {
    for (const file of [
      `components/pricing/${["Earnings", "Flow"].join("")}.tsx`,
      "components/pricing/CreditsTip.tsx",
      "components/pricing/PostingRailsNote.tsx",
      ["components/pricing/flow", "recommend.ts"].join("/"),
      ["components/pricing/flow", "graphics.tsx"].join("/"),
      ["components/pricing/flow", "screens.tsx"].join("/"),
      "components/pricing/flow/water.ts",
      "components/pricing/flow/WaterTransition.tsx",
    ]) {
      expect(() => readFileSync(join(process.cwd(), file), "utf8"), file).toThrow();
    }
  });

  it("is still ONE addressable section, and its anchor clears the nav", () => {
    expect(pricingCode).toContain('<section id="pricing" data-landing-anchor>');
    expect(pricingCode).not.toContain('id="plans"');
    expect(pricingCode).not.toContain('id="plan-questions"');
    expect(pricingCode).not.toContain('href="#plan-questions"');
    expect(pricingCode).not.toContain("scrollSnapAlign");
    expect(
      readFileSync(join(process.cwd(), "app/globals.css"), "utf8"),
    ).toMatch(
      /\[data-landing-anchor\]\s*\{[^}]*scroll-margin-top:\s*max\(var\(--nav-height\),\s*68px\)/,
    );
  });

  it("⛔ IS SCOPED TO THE LANDING TYPEFORM — /pricing is not gated", () => {
    /*
     * His instruction is about the form on `/`. The other two pricing
     * surfaces are separate routes that render their own cards, and gating
     * them would hide pricing product-wide and take it out of the crawlable
     * HTML everywhere at once.
     *
     * ⚠️ THE CRAWLER COST OF THE LANDING GATE IS REAL AND WAS FLAGGED, NOT
     * TRADED AWAY: `/` is client-rendered, so its HTML no longer contains a
     * price. These two routes are what keeps prices indexable.
     */
    for (const route of ["app/pricing/page.tsx", "app/pricing/decide/page.tsx"]) {
      const other = readFileSync(join(process.cwd(), route), "utf8");
      expect(other).not.toContain("{flowAnswers ? (");
      // The gate's own copy is deleted everywhere; these routes never had it.
      expect(other).not.toContain('t("pricing.lockedHeading")');
      expect(other).not.toContain('t("pricing.lockedHeadingLead")');
    }
  });
});

describe("the pricing section order", () => {
  // Ruling 2026-10-23: there is no flow before the price any more. What is left
  // of the order is the toggle, then the cards, then the trial CTA inside them.
  it("orders the section: toggle, then cards, then the trial CTA", () => {
    const toggle = pricingSection.indexOf('t("flow.cards.monthly")');
    const cards = pricingSection.indexOf("md:grid-cols-3");
    expect(toggle).toBeGreaterThan(-1);
    expect(toggle).toBeLessThan(cards);
    expect(pricingSection.indexOf('t("pricing.trialCtaMax"')).toBeGreaterThan(
      cards,
    );
  });

  it("has deleted the rejected views x CPM slider treatment entirely", () => {
    // Owner: *"This is just wrong. Creators get a base pay."* It must not
    // survive behind a flag or as a second section.
    expect(source).not.toContain("EarningsCalculator");
    expect(source).not.toContain("earnings-calculator");
    expect(source).not.toContain("per 1,000 views");
    expect(source).not.toContain("Move the sliders");
  });
});

describe("the numbers those cards will print", () => {
  // 2026-10-23 ruling: Lite is $29 a month, $24 a month billed yearly.
  it("monthly $29 / $69 / $99 and yearly $24 / $49 / $79", () => {
    expect(PRICING.lite.monthly).toBe(29);
    expect(PRICING.pro.monthly).toBe(69);
    expect(PRICING.max.monthly).toBe(99);
    expect(PRICING.lite.yearlyMonthly).toBe(24);
    expect(PRICING.pro.yearlyMonthly).toBe(49);
    expect(PRICING.max.yearlyMonthly).toBe(79);
    for (const tier of SOLD_TIERS) {
      expect(PRICING[tier].yearlyMonthly).toBe(YEARLY_MONTHLY_PRICE[tier]);
      expect(PRICING[tier].yearlyTotal).toBe(YEARLY_MONTHLY_PRICE[tier] * 12);
    }
  });

  it("the big number is the ACTUAL PRICE, not a count of UGC videos", () => {
    expect(pricingCode).not.toContain("vidsForPrice");
    expect(pricingCode).not.toContain("pricing.ugcVideos");
    expect(pricingCode).not.toContain("pricing.priceExplainer");
    for (const key of [
      "pricing.ugcVideos",
      "pricing.priceExplainer",
      "pricing.perMonth",
      "pricing.billedMonthly",
      "pricing.monthly",
      "pricing.yearly",
      "pricing.saveUpTo",
      "pricing.toggleAria",
    ]) {
      expect(landing, key).not.toHaveProperty(key);
    }
    // The big number follows the toggle: BOTH figures come out of `PRICING`
    // and through `formatPrice`, and neither is typed.
    expect(pricingCode).toContain("PRICING[card.key].monthly");
    expect(pricingCode).toContain("PRICING[card.key].yearlyMonthly");
    expect(pricingCode).toMatch(/formatPrice\(\s*\n?\s*yearly/);
    expect(landing["pricing.perMonthUnit"]).toBe("/mo");
    expect(landing["pricing.yearlyBilling"]).toContain("{monthly}");
    expect(landing["pricing.yearlyBilling"]).toContain("{total}");
    expect(landing["pricing.yearlyBilling"]).toContain("{percent}");
    // The yearly view's own sub-line: no "or $X/mo billed yearly" under a
    // number that already IS the yearly one.
    expect(landing["flow.cards.billedYearly"]).toContain("{total}");
    expect(landing["flow.cards.billedYearly"]).toContain("{percent}");
    // No sentence under the name, and no "Everything in Lite, plus:" preamble.
    expect(pricingCode).not.toContain("planTagline");
    expect(landing).not.toHaveProperty("plan.tagline.lite");
    expect(pricingCode).not.toContain("planInheritLine");
    expect(landing).not.toHaveProperty("plan.inherit");
  });

  it("each card's lists are SHORT: at most five noun lines, at most two absences, no sentences", () => {
    // Owner: *"There are so many fucking words. It's so wordy."*
    for (const tier of SOLD_TIERS) {
      const { get, not } = PLAN_CARD_LINES[tier];
      expect(get.length, tier).toBeGreaterThan(0);
      expect(get.length, tier).toBeLessThanOrEqual(5);
      expect(not.length, tier).toBeLessThanOrEqual(2);
      for (const line of [...get, ...not]) {
        expect(line, `${tier}: "${line}"`).not.toMatch(/[.!?]$/);
        expect(line.length, `${tier}: "${line}"`).toBeLessThanOrEqual(48);
        expect(line.toLowerCase(), `${tier}: "${line}"`).not.toMatch(/ugc video|per video|videos pay/);
      }
      // Boosted deals no longer exist (2026-10-21), so NO row may say it.
      expect(
        [...get, ...not].filter((l) => /boosted|premium/i.test(l)),
        `${tier}: no boosted row`,
      ).toHaveLength(0);
    }
    // The owner's exact card copy. 2026-10-23 ruling: Lite 1 deal / 5 a day, Pro 20 a day.
    expect(PLAN_CARD_LINES.lite.get).toEqual([
      // 2026-10-23 (review UI-2): Lite says "posts a day", the same unit as Pro and Max.
      "5 posts a day",
      "1 UGC deal",
      "Instagram, TikTok, YouTube, Facebook",
      "1 view refresh a day",
      "Google Drive batch import",
    ]);
    expect(PLAN_CARD_LINES.lite.not).toEqual(["Video editing"]);
    // 2026-10-23 (review UI-1): Pro and Max state their view refreshes, so the
    // three aligned cards each carry five lines and Pro no longer reads smaller than Lite.
    expect(PLAN_CARD_LINES.pro.get).toEqual([
      "20 posts a day",
      "3 UGC deals",
      "3 view refreshes a day",
      "Video editing done for you",
      "Inspiration library",
    ]);
    expect(PLAN_CARD_LINES.pro.not).toEqual(["AI research agent"]);
    expect(PLAN_CARD_LINES.max.get).toEqual([
      "40 posts a day",
      "10 UGC deals",
      "5 view refreshes a day",
      "Video editing done for you",
      "AI research agent",
    ]);
    expect(PLAN_CARD_LINES.max.not).toEqual([]);
  });

  it("the Lite bullet list is non-empty, and its absences are the two real ones", () => {
    expect(PLAN_CARD_LINES.lite.get.length).toBeGreaterThan(2);
    // LITE HAS Drive batch import and everything else except editing and the
    // inspiration library, so listing those as absences would argue a paying
    // customer out of features they own. Pinned by CONTENT, not by length.
    const absences = [...PLAN_LANDING_NOT_INCLUDED_LITE].join(" | ").toLowerCase();
    expect(absences).not.toContain("boosted");
    expect(absences).toContain("editing");
    expect(absences).not.toContain("credit");
    for (const nowIncluded of ["drive", "research agent"]) {
      expect(absences, `LITE has ${nowIncluded} — it must not be listed as absent`)
        .not.toContain(nowIncluded);
    }
    expect(absences).toContain("inspiration");
  });
});

describe("the in-app pricing surfaces match", () => {
  // Comments stripped: the page's docblock names what it no longer does.
  const decide = stripComments(
    readFileSync(join(process.cwd(), "app/pricing/decide/page.tsx"), "utf8"),
  );
  const pricing = readFileSync(
    join(process.cwd(), "app/pricing/page.tsx"),
    "utf8",
  );

  it("/pricing/decide sells Lite again, and has no typeform", () => {
    // 2026-10-23 ruling: a trial-ender was never on Lite, so the step down
    // reads "Downgrade to Lite", like "Downgrade to Pro".
    expect(decide).toContain('"Downgrade to Lite"');
    expect(decide).not.toContain('"Continue with Lite"');
    expect(decide).toContain('"Choose Lite"');
    expect(decide).toContain('choosePaid("lite")');
    expect(decide).toContain("md:grid-cols-3");
    expect(decide).not.toContain(["Earnings", "Flow"].join(""));
    expect(decide).not.toContain("earningsAnsweredAt");
    expect(decide).not.toContain("$0");
    expect(decide).not.toContain("Downgrade to Free");
  });

  // 2026-10-23 ruling (three cards side by side): Lite's one-line tagline must
  // not lift its price and list above Pro and Max, and the CTAs share a foot.
  it("/pricing/decide reserves two tagline lines and pins each CTA to the card foot", () => {
    expect(decide).toMatch(/md:min-h-\[2\.9em\]">\s*\{PLAN_CARD_TAGLINES\[c\.key\]\}/);
    expect(decide).toMatch(/<div aria-hidden className="grow" \/>\s*<button\s+onClick=\{c\.onClick\}/);
  });

  it("/pricing sells the Lite tier again, as Ripple Lite with a ghost button", () => {
    expect(pricing).toContain('tier: "LITE"');
    expect(pricing).toContain("Ripple Lite");
    expect(pricing).toContain("const CARD_TIERS: readonly SoldTier[] = SOLD_TIERS;");
    expect(pricing).toContain("sm:grid-cols-3");
    expect(pricing).not.toContain("You drop to the Free plan");
  });
});
