/**
 * Landing pricing section — the SOLD cards, after the flow.
 *
 * ⛔ INVERTED AGAIN 2026-10-21, AND THIS TIME THE TIER LEFT SALE. Owner:
 * *"revert the prices to the previous versions"*, answered "Old plans
 * exactly": Pro $69 and Max $99 are sold, LITE is off sale (existing LITE
 * subscribers keep it), and boosted deals no longer exist. So the cases that
 * required a Lite card, a three-column grid, a boosted row on every card and
 * "Continue with Lite" on /pricing/decide now require the opposite. The file
 * keeps its name so the history above stays readable as a diff.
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
  PLAN_CARD_LINES,
  PLAN_LANDING_NOT_INCLUDED_LITE,
  PRICING,
  SOLD_TIERS,
  YEARLY_MONTHLY_PRICE,
  computePlanEarnings,
  creditsLineIndex,
} from "@/lib/pricing-display";
import { planCreditsLineIndex } from "@/lib/i18n/en/landing/pricing";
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

const source = readFileSync(join(process.cwd(), "app/LandingClient.tsx"), "utf8");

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
    /*
     * ⬅️ THE MARKER MOVED TWICE, AND BOTH MOVES WERE THE OWNER'S.
     * It was the billing toggle's aria label; the toggle was deleted on
     * 2026-09-04 when both prices printed on every card. Then it was
     * `pricing.costEyebrow` — which has now moved INTO the flow, because the
     * cards became a step of the result chapter and that step carries the
     * eyebrow (*"a separate step after the conclusion where the pricing cards
     * reveal themselves"*). Printing it here as well would be two copies of
     * "And what it costs" a few pixels apart.
     *
     * The fixed marker is the toggle again, because it is back: *"Also I don't
     * see the yearly toggle to get to the yearly prices."*
     */
    expect(pricingSection).toContain('t("flow.cards.monthly")');
    expect(pricingSection).toContain('t("flow.cards.yearly")');
    expect(pricingSection).not.toContain('t("pricing.costEyebrow")');
    expect(landing["pricing.costEyebrow"]).toBe("And what it costs");
  });

  it("sells Pro and Max — Lite is off sale (2026-10-21)", () => {
    expect(pricingSection).not.toMatch(/name: "Lite"/);
    expect(pricingSection).toMatch(/name: "Pro"/);
    expect(pricingSection).toMatch(/name: "Max"/);
    expect([...SOLD_TIERS]).toEqual(["pro", "max"]);
  });

  it("Choose Lite / Pro / Max carries the tier — a bare /register used to drop it", () => {
    // The defect: all three cards linked to `/register`, so "Choose Lite"
    // created a MAX trial with no memory of the click. The href is built from
    // the mapped card key so a fourth tier cannot silently go bare.
    // The trial card ("Claim your 5 free videos") stays a bare /register —
    // that click is not a tier choice.
    expect(pricingCode).toContain(
      "href={`/register?plan=${card.key}&interval=${yearly ? \"yearly\" : \"monthly\"}`}",
    );
    // The label is keyed now, and the tier arrives as the `{plan}` token — so
    // the CTA still names the card it belongs to, in every language.
    expect(pricingCode).toContain('t("pricing.choose", { plan: card.name })');
    expect(landing["pricing.choose"]).toBe("Choose {plan}");
  });

  it("renders TWO cards from one mapped list, and the grid says so", () => {
    // A grid whose column count disagrees with the card count is the likely
    // half-done edit (a two-column grid held three cards for six days once).
    // Two sold tiers since 2026-10-21, so two columns.
    expect(pricingSection).toContain("md:grid-cols-2");
    expect(pricingSection).not.toContain("md:grid-cols-3 gap-6");
    // One card body, mapped — not three hand-written ones that can drift.
    // ⬅️ The shared record is read through `planLines(t, tier)` now
    // (2026-09-04 — the short PLAN_CARD_LINES; see the "actual price" test
    // below for the ruling), which still resolves ONE list per tier from ONE
    // place. The property this pins is unchanged: a single indexed read,
    // never a per-tier literal.
    expect(pricingCode.match(/planLines\(t, card\.key\)/g)).toHaveLength(1);
    expect(pricingCode).not.toContain('planLines(t, "pro")');
    expect(pricingCode).not.toContain('planLines(t, "max")');
    expect(pricingCode).not.toContain("PLAN_CARD_LINES.pro");
    expect(pricingCode).not.toContain("PLAN_CARD_LINES.max");
    expect(pricingCode).not.toContain("PLAN_LANDING_INCLUDED");
    // THE GRID IS AS WIDE AS THE SECTION. Owner: *"make them simpler and
    // wider"*. Equal columns, 24px gap, and no max-w on the grid — the
    // width is .landing-container's.
    const grid = pricingCode.match(/className="[^"]*md:grid-cols-2[^"]*"/)![0];
    expect(grid).toContain("gap-6");
    expect(grid).not.toMatch(/max-w-|mx-auto/);
  });

  it("⬅️ INVERTED 2026-09-04 — no per-card earnings badge; the reveal above says what each plan saves", () => {
    // ⛳ 2026-09-04, owner: *"For these pricing cards make them simpler and wider
    // as well. Bro, there's just so much reiteration of everything. There are so
    // many fucking words. It's so wordy. No one wants to read all this. Honestly
    // instead of framing it as charging per UGC video, just use the actual price
    // because if they filled out the form they can see the potential earnings
    // they have. They can easily just compare the potential earnings to the cost
    // of the subscription. Get rid of the subtext under the subscription name."*
    // The reveal's breakdown ("What each plan saves you") carries the
    // earnings claim now, ABOVE the cards. The card carries the price.
    expect(pricingCode).not.toContain("<PlanEarningsBadge");
    expect(pricingCode).not.toContain("computePersonalizedPlanProjection");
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
    // ⬅️ 2026-09-04: the "save up to N%" toggle badge went with the toggle
    // (owner: *"just use the actual price"*). Every card now states its OWN
    // discount on its own yearly line, and nothing claims a shared ceiling.
    expect(pricingSection).not.toContain("ANNUAL_DISCOUNT_PERCENT_MAX");
    expect(pricingSection).not.toContain("pricing.saveUpTo");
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
    // 2026-09-03: every tier prints its own "Not on {plan}" list now (owner:
    // *"on the screen should be where all the benefits and stuff are on each
    // plan and then what each plan does not include"*), so the card reads the
    // per-tier helper; Lite's list is still the non-empty one.
    // 2026-09-04: two short lines under "Not included" (owner: *"It's so
    // wordy"*), read through the per-tier helper; Lite's is still non-empty.
    expect(pricingCode).toContain("planNotLines(t, card.key).map");
    expect(pricingCode).toContain('t("plan.notHeading")');
    expect(PLAN_CARD_LINES.lite.not.length).toBeGreaterThan(0);
  });

  it("⛳ THE CREDITS ROW ON A CARD CARRIES THE `i`, AND IT FINDS THAT ROW BY INDEX", () => {
    /*
     * Owner, 2026-09-04: *"next to the credits have an i that breaks down how
     * many videos those credits will get you in terms of videos fully edited
     * and posted to 3 platforms and warmed up and only warmup and posting to 3
     * platforms"*.
     *
     * ⬅️ ADDED 2026-09-04 AFTER A VERIFIER FOUND THE REQUIREMENT HALF-BUILT.
     * The first build put `CreditsTip` on the reveal's comparison table only,
     * so the PLAN CARDS — the surface a visitor buys from — still showed a
     * bare "90 credits a month" with no icon beside it. Nothing was red,
     * because no test named the card.
     *
     * ⛔ IT MUST NOT BE MATCHED ON THE RENDERED STRING. The boosted `i` next to
     * it tests `/boosted/i` against TRANSLATED text, which finds nothing in
     * hi / id / tl / ur — a defect this row is not allowed to repeat. The
     * index comes from `PLAN_CARD_LINES`, the English source list, in the same
     * order the card renders.
     */
    // ⬅️ 2026-10-21: the card reads the index off the ENGLISH CATALOGUE KEY
    // that carries `{credits}` (planCreditsLineIndex) — still an index, never
    // a match on rendered text — and it must agree with PLAN_CARD_LINES.
    expect(pricingCode).toContain("i === planCreditsLineIndex(card.key)");
    for (const tier of ["pro", "max"] as const) {
      expect(planCreditsLineIndex(tier), tier).toBe(creditsLineIndex(tier));
    }
    expect(pricingCode).toContain("<CreditsTip");
    // ⛔ NOT the fragile `/credits/i.test(item)` shape.
    expect(pricingCode).not.toContain("/credits/i.test(item)");

    // The index is real on both metered tiers and absent on Lite, which is
    // outside the credit system entirely (lib/credits/plans.ts).
    expect(creditsLineIndex("pro")).toBeGreaterThanOrEqual(0);
    expect(creditsLineIndex("max")).toBeGreaterThanOrEqual(0);
    expect(creditsLineIndex("lite")).toBe(-1);
    expect(PLAN_CARD_LINES.pro.get[creditsLineIndex("pro")]).toMatch(/credits/i);
    expect(PLAN_CARD_LINES.max.get[creditsLineIndex("max")]).toMatch(/credits/i);
  });
});

describe("THE TRIAL IS THE MAX BUTTON — the card above the grid is gone", () => {
  /*
   * ⬅️ REWRITTEN 2026-09-01, and rewritten rather than deleted because the
   * PROPERTIES are the same ones; only the surface that carries them moved.
   *
   * Owner: *"get rid of this card and change button on max to 7 day free trial
   * of max"*. What this block used to pin was a bordered START HERE card above
   * the plan grid ("Your first 5 videos, free", four concierge steps, "Claim
   * your 5 free videos"). It also carried an assertion that the landing copy
   * makes NO seven-day claim, sourced from the owner's 2026-08-15 ruling
   * (*"it's not a seven-day free trial"*).
   *
   * ⚠️ THAT RULING IS SUPERSEDED AND THE INVERTED ASSERTION WOULD NOW BE A
   * BUG. Owner, 2026-08-31: *"it should be 7 days, theres no 5 posts and the
   * trial is over"*, and lib/trial-gate.ts enforces exactly that — the clock is
   * the ONLY thing that ends a trial. `TRIAL_FREE_POSTS` is documented there as
   * a description of the credit grant, explicitly NOT a bound. So the button
   * must promise DAYS, and a test forbidding the word "7-day" would have
   * pinned the page to a rule the code stopped following.
   *
   * ⛔ Nothing here was weakened to go green: every assertion below is
   * STRICTER than what it replaced, because the trial now has exactly one
   * entry point instead of two and that is a property worth pinning.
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
    // ⚠️ COMMENTS STRIPPED. The tombstone left in app/page.tsx QUOTES the
    // deleted card's button so a reader knows what went; asserting on the raw
    // source would forbid the explanation as well as the code.
    expect(stripComments(source)).not.toContain("Claim your");
  });

  it("puts the trial on the MAX button, and only there", () => {
    expect(pricingSection).toContain('t("pricing.trialCtaMax", TRIAL_VARS)');
    /*
     * ⬅️ TRIMMED TWICE ON 2026-09-02, and the SECOND cut is why this assertion
     * changed shape. It read "Start your {days} day free trial of Max"; owner
     * *"cut it at trial its too wordy"* took off "of Max", and then, seeing
     * that rendered, *"maybe just do start your free trial"* took off the
     * duration too.
     *
     * ⚠️ THE DURATION IS NOT LOST AND THIS PAIR OF ASSERTIONS IS WHAT PROVES
     * IT. The caption directly beneath the button still interpolates `{days}`,
     * so the 7 is stated once, beside "No card required" — the button was
     * printing it immediately above a line that printed it.
     *
     * ⛔ SO A HAND-TYPED DIGIT IS STILL BANNED. The button may name no number
     * at all; the caption may name it only through the token.
     */
    expect(landing["pricing.trialCtaMax"]).toBe("Start your free trial");
    expect(landing["pricing.trialCtaMax"]).not.toMatch(/\d/);
    expect(landing["pricing.trialCtaMax"]).not.toMatch(/\bvideos?\b/i);
    // The caption is the one place the duration survives, and it is a token.
    expect(landing["pricing.trialFinePrint"]).toContain("{days}");
    // ONE card branches into it, and it is Max. THREE branches, and each is a
    // different consequence of the same fact, which is why the count is
    // pinned: the filled-button treatment, the label itself, and the "no card
    // required" fine print. A fourth means something new got attached to Max
    // and should be read before it ships.
    expect(pricingCode.match(/card\.key === "max"/g)).toHaveLength(3);
    // ⛔ And no OTHER tier may claim a trial.
    expect(pricingCode).not.toContain('card.key === "lite" ? t("pricing.trial');
    expect(pricingCode).not.toContain('card.key === "pro" ? t("pricing.trial');
  });

  it("keeps the trial button on registration, NOT on a checkout", () => {
    /*
     * ⚠️ THE ASSERTION THIS BLOCK EXISTS FOR. A button reading "free trial"
     * that opens a card form is the worst outcome available on this page.
     * Every card, Max included, uses the one templated href, and
     * app/api/auth/register/route.ts stamps `plan: "MAX"` + `trialEndsAt` on
     * every registration — so the label is the literal truth about where the
     * click goes.
     */
    expect(pricingCode).toContain(
      "href={`/register?plan=${card.key}&interval=${yearly ? \"yearly\" : \"monthly\"}`}",
    );
    // Stripped: the comment beside the button explains that this is NOT a
    // checkout, and must stay free to say the word.
    expect(pricingCode).not.toContain("checkout");
    expect(pricingCode.toLowerCase()).not.toContain("stripe");
  });

  it("keeps 'no card required' — the card's most load-bearing fact", () => {
    // It was step 1 of the deleted card ("Sign up, no card.") and it is a
    // PROMISE the register route keeps, not a flourish. Losing it in the
    // deletion would have been a silent conversion regression.
    expect(pricingSection).toContain('t("pricing.trialNoCard")');
    expect(landing["pricing.trialNoCard"]).toBe("No card required.");
    expect(pricingSection).toContain('t("pricing.trialFinePrint", TRIAL_VARS)');
    // ⬅️ 2026-10-21: warm-up ended with boosted posting, and the trial's
    // credits pay for editing only (20 credits = 5 edits, lib/credits/trial-grant.ts).
    expect(landing["pricing.trialFinePrint"]).toBe(
      "{days} days free, with credits for {edits} edited videos.",
    );
  });

  it("has deleted the TRY MAX FREE eyebrow pill, element and key", () => {
    /*
     * Owner, 2026-09-02, pointing at the "✨ TRY MAX FREE, POSTED FOR YOU"
     * chip above the typeform heading: *"remove this"*.
     *
     * ⚠️ THE ELEMENT, NOT ONLY THE TEXT. This pill had already been edited
     * once — it read "Five videos posted for you, free" until 2026-09-01 —
     * so "changed the string again" was the likely half-measure. Asserting
     * the key is gone from the catalogue AND that no call site references it
     * is what makes an emptied-but-present `<motion.div>` fail.
     */
    expect(source).not.toContain('t("pricing.trialPill")');
    expect(landing).not.toHaveProperty("pricing.trialPill");
    // ⬅️ THE HEADING AND SUBHEAD BELOW IT USED TO BE PINNED HERE AS "NOT IN
    // SCOPE, MUST STAY". They are now deleted too, by a later and explicit
    // ruling — owner, 2026-09-03, pointing at them: *"remove this"*. So the
    // assertion inverts rather than disappearing: the pill's deletion is still
    // proved above, and these two must not creep back either.
    //
    // ⚠️ KEY AND CALL SITE, BOTH. An emptied-but-present `<motion.h2>` leaves
    // a margin where a heading was, which is the failure this file's pill
    // assertion above exists to catch; the same standard applies here.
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
    // The OLD footnote, which sat under every card and hand-typed its own
    // number. Its replacement is one button on one card, reading a token.
    expect(source).not.toContain("trial starts on Max");
    expect(source).not.toContain("Start with a 7-day free trial");
  });
});

describe("⛔ THE CARDS ARE NOT REACHABLE UNTIL THE TYPEFORM IS FINISHED", () => {
  /*
   * ═══ WHY THIS DESCRIBE EXISTS, AND WHAT IT REPLACES ═════════════════════
   *
   * Owner, 2026-09-02, on a screenshot of Lite, Pro and Max fully priced
   * without his having answered anything: *"I already told you I shouldnt be
   * able to see this unless I finish the typeform"*. THE SECOND TIME — the
   * first (*"what happened to doing the form first before showing cards"*)
   * was answered by deleting a "Skip to pricing" button. That closed one way
   * past the flow. SCROLLING was the other, and scrolling is what he found.
   *
   * ⚠️ WHY NOTHING WENT RED THE FIRST TIME, because this is the actual defect
   * and knowing it is what stops a third recurrence:
   *
   *   1. The pre-reveal guard that OWNS the rule
   *      (components/pricing/__tests__/EarningsFlow.test.tsx, "NO PRICE, PLAN
   *      NAME OR PLAN COST BEFORE THE REVEAL") does render real text — but it
   *      renders `<EarningsFlow />` ALONE. These cards are a SIBLING in
   *      app/page.tsx and were never in the tree it inspected. Its scope was
   *      the flow's six screens, never the page below them.
   *
   *   2. The page-level guard below this one compared SOURCE ORDER only —
   *      flow index < cost index < card index. That stayed true the entire
   *      time the bug was live, because the cards WERE below the flow. They
   *      were simply always rendered.
   *
   *   ⛔ NOTHING DEFAULTED TO TRUE. `flowAnswers` starts `null` and always
   *      did; `onComplete` is the only thing that sets it. It was a gap in
   *      what was ASSERTED, not a broken condition — which is why "check the
   *      state's initial value" would not have found it either, and why the
   *      assertions below are about the SHAPE of the render, not the state.
   */
  const gate = pricingCode.indexOf("{flowAnswers ? (");
  // ⚠️ THE SPLIT IS MATCHED WITH ITS INDENTATION, and that is not cosmetic.
  // A bare `") : "` finds the FIRST one after the gate, which is the billing
  // ternary INSIDE a card (`{yearly ? (…) : (…)}`) — that put two thirds of
  // the price markup in the wrong slice and made this guard fail on its own
  // correct fix. The gate's own arms sit at the section's 8-space level.
  //
  // ⬅️ THE ELSE ARM IS `null` NOW, NOT A BLOCK. The gate used to have two
  // arms — cards, or a "Finish the four questions" band standing in for them.
  // The sections were merged (owner: *"I told you the pricing section and quiz
  // section should be combined"*), so the unfinished FORM is what an
  // unanswered visitor sees and the else arm has nothing left to render.
  const split = pricingCode.indexOf("\n        ) : null}", gate);
  /** What renders ONLY after `onComplete` has fired. */
  const behindTheGate = pricingCode.slice(gate, split);
  /**
   * What an unanswered visitor gets instead — which is now everything in the
   * section OUTSIDE the ternary, i.e. the flow itself. The name is kept
   * because every assertion below reads "…is not visible before the typeform
   * is finished", and that question is unchanged; only the answer's shape is.
   */
  const beforeTheGate = pricingCode.slice(0, gate);

  it("extracted both branches (guards the slice itself)", () => {
    // Without this every assertion below passes vacuously on an empty string
    // if the ternary is ever reshaped.
    expect(gate).toBeGreaterThan(-1);
    expect(split).toBeGreaterThan(gate);
    expect(behindTheGate.length).toBeGreaterThan(1000);
    expect(beforeTheGate.length).toBeGreaterThan(200);
  });

  it("holds the state at null until the flow completes, and only the flow sets it", () => {
    expect(source).toContain(
      "const [flowAnswers, setFlowAnswers] = useState<EarningsFlowInput | null>(null)",
    );
    // 2026-09-03: the handler also keeps the plan half of the answers (for the
    // "Recommended for you" badge), so it is a block now — but `flowAnswers`
    // is still set ONLY inside `onComplete` and cleared only in `onReset`.
    const code = stripComments(source);
    expect(code).toMatch(
      /onComplete=\{\(answers, needs\) => \{\s*setFlowAnswers\(answers\);\s*setFlowNeeds\(needs\);/,
    );
    const setters = code.match(/setFlowAnswers\(/g) ?? [];
    // the boot restore of a fresh saved set, onComplete, onReset — nothing else
    expect(setters).toHaveLength(3);
  });

  it("puts EVERY price, plan name and plan bullet BEHIND the gate", () => {
    // The cards themselves, not merely the earnings line inside them.
    expect(behindTheGate).toContain("md:grid-cols-2");
    expect(behindTheGate).not.toContain('name: "Lite"');
    expect(behindTheGate).toContain('name: "Pro"');
    expect(behindTheGate).toContain('name: "Max"');
    expect(behindTheGate).toContain("PRICING[card.key]");
    expect(behindTheGate).toContain("formatPrice");
    // ⬅️ 2026-09-04: the cards are the price, the short lists and the button
    // now (owner: *"just use the actual price"*); the badge, the video-unit
    // headline, the inheritance line and the toggle are gone, not moved.
    expect(behindTheGate).toContain('t("pricing.perMonthUnit")');
    expect(behindTheGate).toContain('t("pricing.yearlyBilling"');
    expect(behindTheGate).toContain("planLines(t, card.key)");
    expect(behindTheGate).toContain("planNotLines(t, card.key)");
    expect(behindTheGate).toContain('t("pricing.trialCtaMax", TRIAL_VARS)');
  });

  it("shows NONE of them before it — this is the assertion he had to make twice", () => {
    for (const forbidden of [
      "PRICING[",
      "vidsForPrice",
      "formatPrice",
      "PlanEarningsBadge",
      "planLines",
      "planNotLines",
      "pricing.yearlyBilling",
      "pricing.trialCtaMax",
      "pricing.trialNoCard",
      "pricing.trialFinePrint",
      "plan.railsSummary",
      "md:grid-cols-3",
      "Lite",
      "Pro",
      "Max",
    ]) {
      expect(beforeTheGate, `"${forbidden}" is visible before the typeform is finished`).not.toContain(forbidden);
    }
    // ⬅️ THE GATE BAND'S OWN COPY WAS CHECKED HERE AND NO LONGER EXISTS.
    // `pricing.lockedHeading{Lead,Accent}` and `pricing.lockedCta` were the
    // block that stood where the cards go until the flow was finished; the
    // sections were merged (owner: *"I told you the pricing section and quiz
    // section should be combined"*) and the unfinished FORM is the "not yet"
    // state now, so the band and its three keys are gone.
    //
    // ⚠️ THE RULE THEY WERE CHECKED AGAINST STILL BINDS — it just has nothing
    // pre-reveal left to bind to except the flow's own screens, which
    // components/pricing/__tests__/EarningsFlow.test.tsx asserts on RENDERED
    // TEXT. This is the belt-and-braces half: nothing pre-reveal may name a
    // plan, a price or a credit, so those keys must stay deleted rather than
    // come back somewhere quieter.
    for (const key of [
      "pricing.lockedHeading",
      "pricing.lockedHeadingLead",
      "pricing.lockedHeadingAccent",
      "pricing.lockedCta",
    ]) {
      expect(landing).not.toHaveProperty(key);
      expect(source).not.toContain(`t("${key}")`);
    }
  });

  it("GATES BY NOT RENDERING, never by hiding — a hidden card is still read aloud", () => {
    /*
     * ⚠️ THE FAILURE MODE THIS CATCHES is the one that satisfies the
     * screenshot and none of the instruction: `hidden`, `opacity-0`,
     * `max-h-0` or `aria-hidden` leave the prices in the served HTML, in the
     * tab order and in the screen reader's virtual cursor. The gate is a
     * conditional render or it is not a gate.
     */
    // ⚠️ NOT a blanket "no aria-hidden" — the cards legitimately hide a
    // decorative `&middot;` separator with it. What is banned is hiding the
    // CARDS from assistive tech, which is a computed/branching value.
    expect(behindTheGate).not.toMatch(/aria-hidden=\{[^}]*flowAnswers/);
    expect(beforeTheGate).not.toContain("aria-hidden={");
    expect(pricingCode).not.toMatch(/flowAnswers\s*\?\s*""\s*:\s*"hidden"/);
    expect(pricingCode).not.toMatch(/!flowAnswers\s*&&\s*"(hidden|opacity-0|sr-only)"/);
  });

  it("⛔ leaves no blank gap, and no dead end for a keyboard or screen reader", () => {
    /*
     * ⬅️ ══ REWRITTEN 2026-09-03: THERE IS NO SECOND BLOCK TO REACH ═══════
     *
     * This used to assert two things about the GATE BAND — that the space was
     * not left blank, and that a visitor who could not see the flow could
     * still reach it through a real `<a href="#plan-questions">`.
     *
     * Both obligations are now met by STRUCTURE rather than by copy, because
     * the pricing section and the quiz became one section (owner: *"I told
     * you the pricing section and quiz section should be combined, where is
     * there a separate section for pricing?"*, and *"depending on if the
     * person has filled out the form they either see the form or they see the
     * results and pricing cards"*).
     *
     *   THE GAP: there is no gap. The slot that used to hold the band holds
     *   nothing at all, because the FORM is what an unfinished visitor sees —
     *   it is the same section, not a second one below it.
     *
     *   THE DEAD END: there is no dead end. The flow is the section, so
     *   reaching the section is reaching the flow; no in-page link is needed
     *   to travel between two halves that are now one.
     *
     * ⛔ WHAT MUST NOT COME BACK is a second addressable block. That is the
     * defect the owner named, and it is what these assertions now pin.
     */
    // Exactly ONE anchor id in the section, and it is the section's own.
    expect(pricingCode).toContain('<section id="pricing" data-landing-anchor>');
    expect(pricingCode).not.toContain('id="plans"');
    expect(pricingCode).not.toContain('id="plan-questions"');
    expect(pricingCode).not.toContain('href="#plan-questions"');
    // ⛔ And no second snap point: the page's `y proximity` snap belongs to
    // the typeform stage. A second opt-in made the cards fight it for the
    // same gesture.
    expect(pricingCode).not.toContain("scrollSnapAlign");
    // The section's anchor still clears the fixed nav — an anchor that lands
    // under a 56px bar is not a way in, and at 375 the page's own
    // `scroll-padding-top` does not apply (it sits inside a `min-width: 768px`
    // media query), so the ATTRIBUTE and the RULE behind it are both asserted.
    expect(
      readFileSync(join(process.cwd(), "app/globals.css"), "utf8"),
    ).toMatch(
      // 2026-09-03: the nav is a floating glass pill and `--nav-height` is 0
      // on the landing, so the clearance is the token OR the pill's 68px,
      // whichever is larger — the token alone would scroll the anchor under
      // the pill.
      /\[data-landing-anchor\]\s*\{[^}]*scroll-margin-top:\s*max\(var\(--nav-height\),\s*68px\)/,
    );
    // ⛔ THE ONE MOUNT SERVES BOTH STATES. `<EarningsFlow />` is the form for
    // a visitor who has not finished and its own reveal for one who has, so
    // it is mounted OUTSIDE the `flowAnswers` ternary — mounting it inside
    // would mean an unfinished visitor sees a section with nothing in it.
    const flowAt = pricingCode.indexOf("<EarningsFlow");
    const gateAt = pricingCode.indexOf("{flowAnswers ? (");
    expect(flowAt).toBeGreaterThan(-1);
    expect(gateAt).toBeGreaterThan(-1);
    expect(flowAt).toBeLessThan(gateAt);
    // …and the cards branch has NO else: the "not finished" face is the form
    // above it, not a band.
    expect(pricingCode).toMatch(/\{flowAnswers \? \([\s\S]*\) : null\}/);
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

describe("the flow comes first and the price comes after it", () => {
  it("orders the section: flow, then cost, then plans", () => {
    // ⬅️ `<EarningsFlow />` gained the `onComplete` / `onReset` state contract
    // with this page, so the anchor is the opening tag. The ORDER it pins is
    // the owner's instruction: the questions come BEFORE the price.
    // ⬅️ The trial card used to sit between `cost` and `cards` and is gone
    // (2026-09-01); the trial is the Max button now, which is INSIDE the grid,
    // so there is no fourth position left to assert.
    // ⬅️ THE MIDDLE MARKER IS THE INTERVAL TOGGLE (2026-09-04). The cost
    // eyebrow moved into the flow with the cards' own step; the toggle is what
    // now stands between the flow and the grid, and it is the control the
    // owner asked for back (*"I don't see the yearly toggle"*).
    const flow = pricingSection.indexOf("<EarningsFlow");
    const cost = pricingSection.indexOf('t("flow.cards.monthly")');
    const cards = pricingSection.indexOf("md:grid-cols-2");
    expect(flow).toBeGreaterThan(-1);
    expect(flow).toBeLessThan(cost);
    expect(cost).toBeLessThan(cards);
    expect(pricingSection.indexOf('t("pricing.trialCtaMax"')).toBeGreaterThan(
      cards,
    );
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

  it("⬅️ INVERTED 2026-09-04 — the big number is the ACTUAL PRICE, not a count of UGC videos", () => {
    // ⛳ 2026-09-04, owner: *"For these pricing cards make them simpler and wider
    // as well. Bro, there's just so much reiteration of everything. There are so
    // many fucking words. It's so wordy. No one wants to read all this. Honestly
    // instead of framing it as charging per UGC video, just use the actual price
    // because if they filled out the form they can see the potential earnings
    // they have. They can easily just compare the potential earnings to the cost
    // of the subscription. Get rid of the subtext under the subscription name."*
    // The "N UGC videos /mo" headline, its "what N videos pay you, not a video
    // limit" caption and `vidsForPrice` are gone from this page. (The helper
    // still exists for /pricing, which is untouched.)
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
    // The monthly list price is the big number, with "/mo" beside it, and the
    // yearly price is the one line under it — both from PRICING.
    /*
     * ⬅️ THE BIG NUMBER FOLLOWS THE TOGGLE NOW (2026-09-04, later the same
     * day): *"Also I don't see the yearly toggle to get to the yearly
     * prices."* So it is `yearly ? yearlyMonthly : monthly` rather than a
     * single expression, and the assertion is the property that mattered all
     * along — BOTH figures come out of `PRICING` and through `formatPrice`,
     * and neither is typed.
     */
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
    // No sentence under the name: the tagline key is gone with its element.
    expect(pricingCode).not.toContain("planTagline");
    expect(landing).not.toHaveProperty("plan.tagline.lite");
    // No "Everything in Lite, plus:" preamble either.
    expect(pricingCode).not.toContain("planInheritLine");
    expect(landing).not.toHaveProperty("plan.inherit");
  });

  it("each card's lists are SHORT: at most five noun lines, at most two absences, no sentences", () => {
    // Owner: *"There are so many fucking words. It's so wordy. No one wants
    // to read all this."* PLAN_CARD_LINES is what the cards render.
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
      // ⬅️ WAS "ONE row per card says boosted". Boosted deals no longer exist
      // (2026-10-21), so NO row may say it.
      expect(
        [...get, ...not].filter((l) => /boosted|premium/i.test(l)),
        `${tier}: no boosted row`,
      ).toHaveLength(0);
    }
    expect(PLAN_CARD_LINES.max.not).toEqual([]);
    // Lite (off sale, kept for its subscribers) lacks editing.
    expect(PLAN_CARD_LINES.lite.not.join(" | ").toLowerCase()).toContain("editing");
    expect(PLAN_CARD_LINES.lite.not.join(" | ").toLowerCase()).not.toContain("boosted");
    // Planning access is not a tier distinction; the research agent still is.
    expect(PLAN_CARD_LINES.pro.not.join(" | ").toLowerCase()).toContain("research agent");
    expect(PLAN_CARD_LINES.pro.not.join(" | ").toLowerCase()).not.toContain("planner");
    expect(PLAN_CARD_LINES.max.get.join(" | ").toLowerCase()).toContain("research agent");
    expect(PLAN_CARD_LINES.max.get.join(" | ").toLowerCase()).not.toContain("planner");
  });

  it("the Lite bullet list is non-empty, and its absences are the two real ones", () => {
    expect(PLAN_CARD_LINES.lite.get.length).toBeGreaterThan(2);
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
    // ⬅️ "boosted" left this list 2026-10-21: no tier has boosted deals now,
    // so it is not a Lite absence.
    expect(absences).not.toContain("boosted");
    /*
     * ⬅️ "credit" -> "editing" (2026-09-02). Owner, on the two rows:
     * *"These are the same features. Why did you list them twice as not having
     * it in the Lite plan?"*, then *"It should mention how it's not having the
     * editors, like auto editing."*
     *
     * ⚠️ NOT A WEAKENING. The list still has to name the two real absences;
     * what changed is that the second is named as the CAPABILITY (editing)
     * instead of the MECHANISM (credits), which is what made the two rows
     * indistinguishable to a reader. "credits" is banned outright now, so
     * reverting to the mechanism word fails here rather than quietly landing.
     */
    expect(absences).toContain("editing");
    expect(absences).not.toContain("credit");
    for (const nowIncluded of ["drive", "research agent"]) {
      expect(absences, `LITE has ${nowIncluded} — it must not be listed as absent`)
        .not.toContain(nowIncluded);
    }
    // ⬅️ "inspiration" LEFT that list on 2026-09-03. The library is PRO+ now
    // (owner: *"limit the inspiration page to pro and max plan no lite"*;
    // PLAN_FEATURES' "Video inspiration scraper" row is `lite: false`), and
    // the owner then asked every card to say *"what each plan does not
    // include"* — so Lite's list names it, and this asserts it does.
    expect(absences).toContain("inspiration");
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

  it("/pricing/decide no longer sells Lite, and still names its decline history", () => {
    expect(decide).not.toContain("Continue with Lite");
    expect(decide).not.toContain('"Choose Lite"');
    expect(decide).toContain("/api/pricing/decision/free");
    expect(decide).not.toContain("$0");
    expect(decide).not.toContain("Downgrade to Free");
  });

  it("/pricing no longer offers the Lite tier (off sale 2026-10-21)", () => {
    expect(pricing).not.toContain('tier: "LITE"');
    expect(pricing).not.toContain("Ripple Lite");
    expect(pricing).not.toContain("You drop to the Free plan");
  });
});
