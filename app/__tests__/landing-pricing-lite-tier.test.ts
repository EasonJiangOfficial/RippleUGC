/**
 * Landing pricing section — THREE cards plus a trial card, in that order,
 * after the flow.
 *
 * ⚠️ THIS FILE INVERTED AGAIN (2026-08-10). It has now asserted, in turn, that
 * the entry tier's card was present (2026-07-31), absent (2026-08-04 — owner:
 * *"don't even mention [it]. It's legacy for legacy people."*) and present
 * (2026-08-10 — owner: *"where is the light plan? Light plan should be a card
 * as well. I already told you all this before."*). The tier itself was never
 * touched through any of it: it stayed priced in lib/pricing-display.ts, sold
 * on /pricing and /pricing/decide, and settable from the admin switcher. Only
 * ACQUISITION flipped, which is why the PRICING assertions at the bottom have
 * outlived all three revisions.
 *
 * WHY LITE WAS MISSING, for the record: nothing filtered it and no flag hid
 * it. app/page.tsx simply hand-wrote two cards and never had a third; the grid
 * was pinned to `md:grid-cols-2` to match. It renders from a mapped list now,
 * so a tier cannot be silently dropped from one surface again.
 *
 * `app/page.tsx` is a heavy "use client" component (three.js Brain3D,
 * framer-motion, several `ssr:false` dynamic imports), so a full jsdom render
 * is slow and fragile. This follows the repo's static-source guard convention
 * for that file and pairs it with assertions on the DATA the cards render.
 *
 * Paths resolve from `process.cwd()`, never `import.meta.url`: this repo's
 * checkout path contains spaces and a file:// URL mangles them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

import {
  PLAN_LANDING_INCLUDED,
  PLAN_LANDING_NOT_INCLUDED_LITE,
  PRICING,
  SOLD_TIERS,
  YEARLY_MONTHLY_PRICE,
  computePlanEarnings,
  vidsForPrice,
} from "@/lib/pricing-display";
/**
 * ⬅️ 2026-08-31, THE LANDING PAGE WAS TRANSLATED. Every user-visible sentence
 * on app/page.tsx moved into the `landing` catalogue namespace, so a guard that
 * greps the PAGE for an English phrase would now pass vacuously against a
 * `t("…")` call it cannot read. The fix is the repo's own source-guard idiom
 * used one level deeper: assert the CALL SITE in the page source AND the
 * ENGLISH VALUE in the catalogue. Both halves are required — the call proves
 * the card still renders the line, the value proves the line still says what
 * the owner asked for. Nothing here was weakened; each assertion gained a leg.
 */
import { landing } from "@/lib/i18n/en/landing";

const source = readFileSync(join(process.cwd(), "app/page.tsx"), "utf8");

const pricingSection = source.slice(
  source.indexOf("{/* ── Pricing ─"),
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
    expect(pricingSection).toContain('ariaLabel={t("pricing.toggleAria")}');
    expect(landing["pricing.toggleAria"]).toBe("Toggle yearly billing");
  });

  it("sells Lite, Pro and Max — the entry tier is a card again", () => {
    expect(pricingSection).toMatch(/name: "Lite"/);
    expect(pricingSection).toMatch(/name: "Pro"/);
    expect(pricingSection).toMatch(/name: "Max"/);
    expect(SOLD_TIERS).toHaveLength(3);
  });

  it("Choose Lite / Pro / Max carries the tier — a bare /register used to drop it", () => {
    // The defect: all three cards linked to `/register`, so "Choose Lite"
    // created a MAX trial with no memory of the click. The href is built from
    // the mapped card key so a fourth tier cannot silently go bare.
    // The trial card ("Claim your 5 free videos") stays a bare /register —
    // that click is not a tier choice.
    expect(pricingCode).toContain("href={`/register?plan=${card.key}`}");
    // The label is keyed now, and the tier arrives as the `{plan}` token — so
    // the CTA still names the card it belongs to, in every language.
    expect(pricingCode).toContain('t("pricing.choose", { plan: card.name })');
    expect(landing["pricing.choose"]).toBe("Choose {plan}");
  });

  it("renders THREE cards from one mapped list, and the grid says so", () => {
    // A two-column grid holding three cards is the likely half-done edit, and
    // it is what shipped for six days.
    expect(pricingSection).toContain("md:grid-cols-3");
    expect(pricingSection).not.toContain("md:grid-cols-2 gap-6");
    // One card body, mapped — not three hand-written ones that can drift.
    // ⬅️ The shared record is now read through `planIncluded(t, tier)`, which
    // still resolves ONE list per tier from ONE place. The property this pins
    // is unchanged: a single indexed read, never a per-tier literal.
    expect(pricingCode.match(/planIncluded\(t, card\.key\)/g)).toHaveLength(1);
    expect(pricingCode).not.toContain('planIncluded(t, "pro")');
    expect(pricingCode).not.toContain('planIncluded(t, "max")');
    expect(pricingCode).not.toContain("PLAN_LANDING_INCLUDED.pro");
    expect(pricingCode).not.toContain("PLAN_LANDING_INCLUDED.max");
  });

  it("gives every card an earnings figure from the module, not a literal", () => {
    // `plan={card.key}` over the mapped list = all three, no exceptions.
    // ⬅️ The element gained a `projection` prop and wrapped onto several
    // lines, so this matches the two attributes rather than one source line.
    expect(pricingCode).toContain("<PlanEarningsBadge");
    expect(pricingCode).toContain("plan={card.key}");
    // THE PERSONALISED FIGURE IS OPTIONAL AND THE GENERIC ONE IS NOT BEHIND
    // IT. `projection` is `undefined` until the visitor completes the
    // typeform, so every card still shows an earnings figure to somebody who
    // never answers a question.
    expect(pricingCode).toContain(
      "computePersonalizedPlanProjection(flowAnswers, card.key)",
    );
    expect(pricingCode).toContain(": undefined");
    // The stale headlines must not be anywhere on the page as literals.
    expect(source).not.toContain("$1,500");
    expect(source).not.toContain("$5,000+");
    for (const tier of SOLD_TIERS) {
      const figure = computePlanEarnings(tier).monthlyEarnings.toLocaleString(
        "en-US",
      );
      expect(pricingSection).not.toContain(`$${figure}`);
    }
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
    expect(pricingSection).not.toMatch(
      /\$\{yearly \? PRICING\[card\.key\]\.yearlyMonthly \}/,
    );
  });

  it("⬅️ INVERTED 2026-08-14 — states the per-tier discount, not a single shared-rule claim", () => {
    // The old version asserted ANNUAL_MONTHS_FREE / "months free" text: that
    // was honest when one rule set every tier's discount identically. It no
    // longer does (discounts are per-tier and ascending), so a single "N
    // months free" badge above three differently-discounted cards would be a
    // false claim to whichever tier saves less than N/12 implies. The shared
    // toggle badge now claims only an "up to" ceiling (true by construction —
    // it's the max of the three), and each card states its OWN discount next
    // to its own total.
    expect(pricingSection).not.toContain("Save up to 29%");
    expect(pricingSection).not.toContain("ANNUAL_MONTHS_FREE");
    expect(pricingSection).not.toContain("months free");
    expect(pricingSection).toContain("ANNUAL_DISCOUNT_PERCENT_MAX");
    expect(pricingSection).toContain("annualDiscountPercent");
  });

  it("does not render the removed brand/enterprise custom-pricing band", () => {
    expect(pricingSection).not.toContain("FOR BRANDS");
    expect(pricingSection).not.toContain("Brand: Custom Pricing");
    expect(pricingSection).not.toContain("Per-seat pricing for your team");
  });

  it("shows Lite's absences, because Lite genuinely has some", () => {
    // ⬅️ 2026-08-15: the ABSENCES CHANGED, the guard did not. LITE's refresh
    // cap is no longer 0 and the software features are no longer Pro-gated, so
    // `PLAN_LANDING_NOT_INCLUDED_LITE` now lists the two real exclusions —
    // boosted campaigns and credits. What this test pins is that the card keeps
    // RENDERING the list at all: listing the tier without listing what it lacks
    // is the dishonest option, whatever the list currently holds.
    // Asserted on comment-STRIPPED code: the JSX note beside this list names
    // the old constant, so matching the raw section would pass on prose.
    expect(pricingCode).toContain("planNotIncludedLite(t).map");
  });
});

describe("THE FREE TRIAL IS ITS OWN CARD, AND IT IS NOT SEVEN DAYS", () => {
  it("renders a distinct trial card, not a line of copy above the grid", () => {
    // 2026-08-15: the "5" is no longer hand-typed here — it's interpolated
    // from TRIAL_FREE_POSTS (app/trial-copy.ts, itself read from
    // lib/trial-gate.ts) so this page can't drift from the real enforced
    // limit again. See app/__tests__/trial-copy.test.ts for the drift guard.
    // The count is STILL interpolated from TRIAL_FREE_POSTS; it is now handed
    // to the translator as a `{count}` token instead of being spliced into
    // JSX, so the drift guard it protects is intact.
    expect(pricingSection).toContain(
      't("pricing.trialHeading", { count: TRIAL_FREE_POSTS })',
    );
    expect(pricingSection).toContain(
      't("pricing.trialCta", { count: TRIAL_FREE_POSTS })',
    );
    expect(landing["pricing.trialHeading"]).toBe("Your first {count} videos, free");
    expect(landing["pricing.trialCta"]).toBe("Claim your {count} free videos");
    // It sits BEFORE the plan grid — the end of the flow, ahead of the price.
    expect(pricingSection.indexOf('t("pricing.trialHeading"')).toBeLessThan(
      pricingSection.indexOf("md:grid-cols-3"),
    );
  });

  it("describes the concierge onboarding that actually exists", () => {
    expect(pricingSection).toContain('t("pricing.trialStep2")');
    expect(pricingSection).toContain('t("pricing.trialStep3")');
    expect(landing["pricing.trialStep2"]).toBe(
      "Book a call with Benson, our partner.",
    );
    expect(landing["pricing.trialStep3"]).toBe(
      "He connects all your accounts on the call.",
    );
    // Interpolated, not hand-typed — see the note above.
    expect(pricingSection).toContain(
      't("pricing.trialStep4", { count: TRIAL_FREE_POSTS })',
    );
    expect(landing["pricing.trialStep4"]).toBe(
      "He posts {count} videos and auto-warms them up.",
    );
  });

  it("makes NO seven-day claim anywhere in the rendered landing copy", () => {
    // ⚠️ THE ASSERTION THIS BLOCK EXISTS FOR. Owner, verbatim: *"it's not a
    // seven-day free trial."* Applied to the whole file with comments
    // stripped, because a comment may (and does) explain the correction.
    const code = source
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^[ \t]*\/\/.*$/gm, "");
    expect(code).not.toMatch(/7[-\s]day/i);
    expect(code).not.toMatch(/seven[-\s]day/i);
    // ...and the trial is not scrubbed either — it is still offered.
    expect(code).toMatch(/free/i);
  });

  it("keeps the per-card '7-day trial starts on Max' footnote deleted", () => {
    expect(source).not.toContain("trial starts on Max");
    expect(source).not.toContain("Start with a 7-day free trial");
  });
});

describe("the flow comes first and the price comes after it", () => {
  it("orders the section: flow, then cost, then trial card, then plans", () => {
    // ⬅️ `<EarningsFlow />` gained the `onComplete` / `onReset` state contract
    // with this page, so the anchor is the opening tag. The ORDER it pins is
    // unchanged, and that order is the owner's instruction.
    const flow = pricingSection.indexOf("<EarningsFlow");
    const cost = pricingSection.indexOf('t("pricing.costEyebrow")');
    const trial = pricingSection.indexOf('t("pricing.trialHeading"');
    const cards = pricingSection.indexOf("md:grid-cols-3");
    expect(flow).toBeGreaterThan(-1);
    expect(flow).toBeLessThan(cost);
    expect(cost).toBeLessThan(trial);
    expect(trial).toBeLessThan(cards);
  });

  it("puts no price, plan name or plan cost between the heading and the flow", () => {
    const heading = pricingSection.indexOf('<section id="pricing"');
    const preFlow = stripComments(
      pricingSection.slice(heading, pricingSection.indexOf("<EarningsFlow")),
    );
    expect(preFlow).not.toContain("PRICING");
    expect(preFlow).not.toContain("PlanEarningsBadge");
    expect(preFlow).not.toContain("vidsForPrice");
    expect(preFlow).not.toContain("formatPrice");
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
  it("Lite's monthly is $49; yearly figures match the declared per-tier input", () => {
    // ⚠️ 2026-08-14: yearly prices are now PER TIER, hand-entered in
    // YEARLY_MONTHLY_PRICE (see lib/pricing-display.ts) rather than derived
    // from one shared discount. This asserts self-consistency, not a literal
    // dollar figure, so it doesn't need editing every time the owner tunes a
    // yearly price — the module's own drift guard (`annualise()`) is what
    // pins the discount math.
    expect(PRICING.lite.monthly).toBe(49);
    expect(PRICING.lite.yearlyMonthly).toBe(YEARLY_MONTHLY_PRICE.lite);
    expect(PRICING.lite.yearlyTotal).toBe(YEARLY_MONTHLY_PRICE.lite * 12);
  });

  it("the UGC-video headline is a PRICE in video units, not a capacity", () => {
    // `vidsForPrice` divides the monthly PRICE by $25 — "Pro costs about what
    // 6 videos pay you". It is not a cap on output, which is why "6 UGC videos
    // /mo" and "5 videos a day" are not in conflict: they are different
    // quantities. The real output ceiling is PLAN_LIMITS[tier].postsPerDay.
    expect(vidsForPrice(PRICING.lite.monthly)).toBe(2);
    expect(vidsForPrice(PRICING.pro.monthly)).toBe(6);
    expect(vidsForPrice(PRICING.max.monthly)).toBe(14);
    // The disambiguating line the card now prints beside it.
    expect(pricingSection).toContain('t("pricing.priceExplainer"');
    expect(landing["pricing.priceExplainer"]).toContain("not a video limit");
  });

  it("the Lite bullet list is non-empty, and its absences are the two real ones", () => {
    expect(PLAN_LANDING_INCLUDED.lite.length).toBeGreaterThan(2);
    // ⬅️ INVERTED 2026-08-15. The "not included" list used to hold Drive batch
    // import, the inspiration scraper and the research agent. LITE HAS all
    // three now (owner: "give LITE everything except boosted"), so listing them
    // as absences would argue a paying customer out of features they own —
    // the worst lie a pricing page can tell.
    //
    // What replaced them is the honest reason to upgrade, and it is exactly
    // two things. Pinned by CONTENT, not by length, so a future addition to the
    // list does not silently smuggle a software feature back into "absent".
    const absences = [...PLAN_LANDING_NOT_INCLUDED_LITE].join(" | ").toLowerCase();
    expect(absences).toContain("boosted");
    expect(absences).toContain("credit");
    for (const nowIncluded of ["drive", "inspiration", "research agent"]) {
      expect(absences, `LITE has ${nowIncluded} — it must not be listed as absent`)
        .not.toContain(nowIncluded);
    }
  });
});

describe("the in-app pricing surfaces match", () => {
  const decide = readFileSync(
    join(process.cwd(), "app/pricing/decide/page.tsx"),
    "utf8",
  );
  const pricing = readFileSync(
    join(process.cwd(), "app/pricing/page.tsx"),
    "utf8",
  );

  it("/pricing/decide sells Lite and keeps a decline path", () => {
    expect(decide).toContain("Continue with Lite");
    expect(decide).toContain("/api/pricing/decision/free");
    expect(decide).not.toContain("$0");
    expect(decide).not.toContain("Downgrade to Free");
  });

  it("/pricing offers the Lite tier to logged-in users", () => {
    expect(pricing).toContain('tier: "LITE"');
    expect(pricing).toContain("Ripple Lite");
    expect(pricing).not.toContain("You drop to the Free plan");
  });
});
