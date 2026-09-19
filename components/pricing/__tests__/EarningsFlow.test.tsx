// @vitest-environment jsdom
/**
 * THE TYPEFORM — it is a flow, it leaks no price, its reveal agrees with the
 * module, and it does not touch the scroll position.
 *
 * ⬅️ REWRITTEN, NOT REPLACED, when the three-step form became a six-screen
 * typeform. Every assertion the old file made still has a descendant here: the
 * defaults are still pre-filled, Back still keeps answers, the reveal still
 * prints exactly what the module computes, and NO PRICE BEFORE THE REVEAL is
 * still asserted on RENDERED TEXT rather than a source grep.
 *
 * That last one is the load-bearing test in this file. It is the owner's
 * explicit requirement (*"I don't want you to reveal the price. The price
 * should come after the flow"*) and the easiest to regress: one helpful "Pro
 * starts at $149" added to a hint would undo it silently.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { describe, it, expect, beforeEach, vi } from "vitest";

import { EarningsFlow } from "@/components/pricing/EarningsFlow";
import {
  FLOW_SCREENS,
  NEED_SLIDER_MAX,
  RESULT_BEATS,
  TOTAL_SCREENS,
  defaultFor,
} from "@/components/pricing/flow/screens";
import {
  NEED_DEFAULTS,
  derivePosted,
  planEditingBudget,
  recommendPlan,
  type PlanNeeds,
} from "@/components/pricing/flow/recommend";
import { ANSWERS_KEY, readAnswers } from "@/components/pricing/flow/storage";
import {
  DAYS_PER_MONTH,
  FLOW_DEFAULTS,
  PLAN_AUTOMATED_LEGS,
  VIDEO_LEGS,
  computeEarningsFlow,
  computePlanVideoDay,
  dealScaledMonthlyIncome,
  dealScaledVideosPerDay,
  formatHours,
  formatMoney,
} from "@/lib/landing/earnings-flow";
import {
  BOOSTED_PLATFORMS,
  creditBreakdown,
  formatCredits,
} from "@/lib/pricing/credit-breakdown";
import { PLAN_LIMITS } from "@/lib/plan-features";
import { PRICING, MONTHLY_LIST_PRICE } from "@/lib/pricing-display";
import { TimeSplit } from "@/components/pricing/flow/graphics";
import { translatorFor } from "@/lib/i18n/catalogue";

/** The bar's own labels are English here; the geometry is what is under test. */
const translate = translatorFor("en", "landing");

/**
 * The tier name as the beat prints it. ⛔ DERIVED FROM THE PICK, never typed:
 * `recommendPlan` chooses the tier, and two of these assertions used to spell
 * "Pro" into the regex — so the 2026-09-05 ideation ruling, which moves the
 * default answer set onto MAX, failed them for saying the right thing.
 */
const tierName = (tier: string) => tier.charAt(0).toUpperCase() + tier.slice(1);

/**
 * ⚠️ COMMENTS STRIPPED, and it is load-bearing here. This file's docblocks
 * deliberately NAME the shapes these guards forbid ("`100vh` on iOS is the
 * large viewport", "not `type="number"`", "no `overflow: hidden`") because
 * saying why is what stops somebody reintroducing them. Matching the raw
 * source would fail on the explanation instead of the code. Assert against
 * what RUNS, not against the notes.
 */
const stripComments = (s: string) =>
  s
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");

const source = stripComments(
  readFileSync(
    join(process.cwd(), "components/pricing/EarningsFlow.tsx"),
    "utf8",
  ),
);

beforeEach(() => {
  window.localStorage.clear();
});

/**
 * Click Next until the result chapter opens on its FIRST beat, the jump.
 *
 * ⚠️ THE NAME IS KEPT ON PURPOSE. The result used to be one screen; it is
 * three beats now (`RESULT_BEATS`), and every assertion that was about the
 * reveal's opening moment is still about this one. The two walkers below reach
 * the other beats, so a test says which beat it means.
 */
function advanceToReveal() {
  for (let i = 0; i < FLOW_SCREENS.length + 2; i++) {
    if (screen.queryByRole("button", { name: /Start over/i })) return;
    const next = screen.queryByRole("button", { name: /Next|See what/i });
    if (!next) return;
    fireEvent.click(next);
  }
}

/** …and one more Next, onto the PLAN beat. */
function advanceToPlanBeat() {
  advanceToReveal();
  fireEvent.click(screen.getByRole("button", { name: /Which plan fits/i }));
}

/** …and one more again, onto the CARDS beat. */
function advanceToCardsBeat() {
  advanceToPlanBeat();
  fireEvent.click(screen.getByRole("button", { name: /See all plans/i }));
}

/** Which beat the chapter is showing, or null on a question screen. */
function activeBeat(container: HTMLElement): string | null {
  return (
    container
      .querySelector('[data-flow-screen][data-active="true"]')
      ?.getAttribute("data-flow-result") ?? null
  );
}

/** The visible question on the screen currently shown. */
function activeQuestion(container: HTMLElement): string {
  const fs = container.querySelector<HTMLElement>(
    '[data-flow-screen][data-active="true"]',
  );
  return fs?.textContent ?? "";
}

describe("TEN screens for TWO chapters, and it opens on the defaults", () => {
  /*
   * ⬅️ WAS SIX (2026-09-03). The owner's three earnings questions are
   * untouched; four PLAN questions joined them so a plan can be recommended
   * rather than guessed at. Every assertion the six-screen version made has a
   * descendant here — the defaults are still pre-filled, the price is still
   * absent before the reveal, and the reveal still agrees with the module.
   */
  it("has ten question screens plus a THREE-BEAT result chapter", () => {
    /*
     * ⬅️ WAS "plus the reveal" (one screen). Owner, 2026-09-04, on the
     * reveal's top-right button: *"Why is there a button to go to the prices
     * of the plans when, legit, the pricing cards are right under the thing?
     * Either make it a separate page or a separate step after the conclusion
     * where the pricing cards reveal themselves, or just remove these buttons
     * or replace them somewhere else"*. The cards became the step, so the
     * button is unnecessary rather than merely absent.
     *
     * ⛳ NINE, NOT TEN, SINCE 2026-09-04. The plan chapter's "How many videos a
     * month do you want posted for you?" is DELETED: it asked the volume a
     * second time, nine screens after screen one asked it, and it opened on
     * the DEFAULT day — so a visitor who answered ten and left the slider
     * alone had a form that believed five. Owner: *"initially in the form I
     * said I can make 10 but its saying 5 without ripple? this is a bug"* and
     * *"why are there 2 steps with this when it's suppoesd to be just 1,
     * boosting postina and warmup come hand and hand"*. `posted` is derived
     * from the volume answer (`derivePosted`) and is never asked.
     */
    expect(FLOW_SCREENS).toHaveLength(9);
    expect(RESULT_BEATS).toEqual(["jump", "plan", "cards"]);
    expect(TOTAL_SCREENS).toBe(12);
  });

  it("walks the three result beats forward and back, one Next each", () => {
    const { container } = render(<EarningsFlow />);
    advanceToReveal();
    expect(activeBeat(container)).toBe("jump");
    fireEvent.click(screen.getByRole("button", { name: /Which plan fits/i }));
    expect(activeBeat(container)).toBe("plan");
    fireEvent.click(screen.getByRole("button", { name: /See all plans/i }));
    expect(activeBeat(container)).toBe("cards");
    // ⛔ AND THE LAST BEAT IS A DEAD END. There is nothing after the cards, so
    // there is no forward control left to press — which is the whole reason
    // the "See what each plan gets you" anchor could be deleted.
    expect(screen.queryByRole("button", { name: /See all plans/i })).toBeNull();
    // Back walks the same path, and Start over is on every beat.
    fireEvent.click(screen.getByRole("button", { name: /Back/i }));
    expect(activeBeat(container)).toBe("plan");
    fireEvent.click(screen.getByRole("button", { name: /Back/i }));
    expect(activeBeat(container)).toBe("jump");
    expect(screen.getByRole("button", { name: /Start over/i })).toBeInTheDocument();
  });

  it("⛔ THE DELETED ANCHOR IS GONE, not renamed", () => {
    // Owner: *"just remove these buttons or replace them somewhere else"*.
    expect(source).not.toContain("flow.reveal.seePlans");
    expect(source).not.toContain("goToPlans");
    render(<EarningsFlow />);
    advanceToReveal();
    expect(
      screen.queryByRole("link", { name: /See what each plan gets you/i }),
    ).toBeNull();
  });

  it("every CHIP screen's presets contain its own default, so Next-through is a complete run", () => {
    // This is what preserves "no typing required". A preset list that lost its
    // default would silently make the first Next change the visitor's answer.
    // ⚠️ A SLIDER SCREEN HAS THE SAME PROPERTY BY CONSTRUCTION — its track
    // opens ON the default rather than offering a list that could omit it — so
    // it is asserted separately below rather than exempted.
    for (const s of FLOW_SCREENS) {
      if (s.control !== "chips") continue;
      expect(s.chips, `${s.id} presets`).toContain(defaultFor(s.field));
    }
  });

  it("every SLIDER screen's default is inside its own track", () => {
    for (const s of FLOW_SCREENS) {
      if (s.control !== "slider") continue;
      const value = defaultFor(s.field);
      expect(value, `${s.id} default`).toBeGreaterThanOrEqual(s.min);
      expect(value, `${s.id} default`).toBeLessThanOrEqual(s.sliderMax!);
      expect(s.sliderMax, `${s.id} track`).toBe(NEED_SLIDER_MAX);
    }
  });

  it("⛳ THE PLAN CHAPTER IS THREE QUESTIONS, and posting is not one of them", () => {
    /*
     * ⬅️ WAS FOUR. Owner, 2026-09-04: *"why are there 2 steps with this when
     * it's suppoesd to be just 1, boosting postina and warmup come hand and
     * hand"*. Warm-up and posting are ONE product (lib/plan/boosted-campaigns
     * .ts: the partner warms the accounts and posts by hand), so they are one
     * question — and the volume it duplicated is already screen one's.
     */
    const plan = FLOW_SCREENS.filter((s) => s.inPlanChapter);
    expect(plan.map((s) => s.id)).toEqual(["edited", "boosted", "deals"]);
    expect(plan.map((s) => s.id)).not.toContain("posted");
    // ⛔ And they come AFTER the earnings questions. The earnings reveal is a
    // ruling the owner already made; the plan questions extend the form, they
    // do not reorder it.
    expect(FLOW_SCREENS.slice(0, 6).every((s) => !s.inPlanChapter)).toBe(true);
  });

  it("shows ONE question at a time and every other screen is inert", () => {
    const { container } = render(<EarningsFlow />);
    const screens = container.querySelectorAll("[data-flow-screen]");
    expect(screens).toHaveLength(FLOW_SCREENS.length);
    expect(
      container.querySelectorAll('[data-flow-screen][data-active="true"]'),
    ).toHaveLength(1);
    // ⚠️ SIX NON-INERT FIELDSETS IN ONE FORM makes a screen reader read six
    // legends and six radio groups, and the tab order becomes the intended one
    // six times over.
    const inert = container.querySelectorAll("[data-flow-screen][inert]");
    expect(inert).toHaveLength(FLOW_SCREENS.length - 1);
  });

  it("⛳ THE STICKY BACK/NEXT BAR IS NAMED AND HAS NO FILL OF ITS OWN", () => {
    /*
     * ⬅️ ADDED 2026-09-04, REWRITTEN THE SAME DAY. The bar used to be painted
     * from `--loud` directly, and a custom property is not interpolated: the
     * bar SNAPPED to the destination colour in one frame and sat as a
     * hard-edged band across the bottom of the stage while the plate behind it
     * crossfaded (measured on /pricing/decide: t=53ms bar rgb(2, 9, 58),
     * section rgb(0, 47, 167)). The first fix gave it a matching transition.
     * The plate no longer crossfades at all — the next colour arrives as ONE
     * ring that expands from the chosen answer — so the bar is now painted
     * from that same ring by app/globals.css (`[data-flow-bar]::before` is the
     * plate, `::after` the ring clipped to its own circle), and a `bg-` class
     * on the bar would paint OVER both and bring the seam back.
     */
    const { container } = render(<EarningsFlow />);
    const bar = container.querySelector("[data-flow-bar]");
    expect(bar).not.toBeNull();
    expect(bar?.className).not.toMatch(/\bbg-/);
    expect(bar?.className).toContain("sticky");
  });

  it("⛳ NOTHING PLAYS WHERE IT CANNOT BE SEEN: no layout means no run, no leaving screen", () => {
    /*
     * jsdom has no layout, and `beginWater` refuses a stage whose rect is
     * zero — the same guard the scroll correction uses. So in here a
     * navigation is a clean cut: one active screen, every other one hidden
     * and inert, no ring, no held plate, and no screen mounted twice. It is
     * also the reduced-motion contract, asserted on the one runtime that can
     * observe it.
     */
    const { container } = render(<EarningsFlow />);
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    expect(container.querySelector("[data-flow-ring]")).toBeNull();
    expect(container.querySelector("[data-flow-plate]")).toBeNull();
    expect(container.querySelector("[data-flow-run]")).toBeNull();
    expect(
      container.querySelectorAll('[data-flow-screen][data-active="leaving"]'),
    ).toHaveLength(0);
    expect(
      container.querySelectorAll('[data-flow-screen][data-active="true"]'),
    ).toHaveLength(1);
    expect(
      container.querySelectorAll("[data-flow-screen]:not([hidden])"),
    ).toHaveLength(1);
  });

  it("carries the count in the fieldset's ACCESSIBLE NAME, not only a live region", () => {
    // A live region and a focus move race each other and the loser is silence.
    const { container } = render(<EarningsFlow />);
    const active = container.querySelector('[data-flow-screen][data-active="true"]');
    expect(active?.getAttribute("aria-label")).toBe(
      `Question 1 of ${FLOW_SCREENS.length}: How many videos do you make in a day?`,
    );
    // ⛔ `aria-hidden` may never sit on the element that takes focus: it is
    // prohibited, and it focuses "nothing" for a screen reader.
    expect(active?.getAttribute("aria-hidden")).toBeNull();
    expect(active?.getAttribute("tabindex")).toBe("-1");
  });

  it("walks the owner's three questions and four legs, in order", () => {
    const { container } = render(<EarningsFlow />);
    const seen: string[] = [];
    for (let i = 0; i < FLOW_SCREENS.length; i++) {
      seen.push(activeQuestion(container));
      fireEvent.click(screen.getByRole("button", { name: /Next|See what/i }));
    }
    // The three APPROVED question sentences survive verbatim…
    expect(seen[0]).toContain("How many videos do you make in a day?");
    expect(seen[1]).toContain("What's your base pay per video?");
    // …and the third is a chapter, so its sentence is the eyebrow above the
    // four leg screens rather than being discarded.
    for (const leg of seen.slice(2, 6)) {
      expect(leg).toContain("How long does one video actually take you?");
    }
    // The plan chapter is its own four screens under its own eyebrow.
    for (const plan of seen.slice(6)) {
      expect(plan).toContain("What do you want Ripple to do for you?");
    }
    // ⛳ THREE, NOT FOUR: the duplicate volume question is gone (see above).
    expect(seen[6]).toContain("edited for you");
    expect(seen[7]).toContain("warmed up and posted for you");
    expect(seen[8]).toContain("UGC deals");
  });

  it("keeps the four APPROVED leg labels as the four leg screens", () => {
    // ⚠️ DELIBERATELY NOT TITLED "the six verbatim questions". Only the leg
    // LABELS are owner-approved; turning them into question screens, the added
    // full stops and the four hints are DERIVED copy and are asserted
    // separately below, so a copy change is a copy change and not a broken
    // contract.
    const { container } = render(<EarningsFlow />);
    const seen: string[] = [];
    for (let i = 0; i < FLOW_SCREENS.length; i++) {
      seen.push(activeQuestion(container));
      fireEvent.click(screen.getByRole("button", { name: /Next|See what/i }));
    }
    expect(seen[2]).toContain("Ideating it");
    expect(seen[3]).toContain("Filming it");
    expect(seen[4]).toContain("Editing it");
    expect(seen[5]).toContain("Posting it");
  });

  it("the DERIVED per-leg hints, asserted apart from the approved copy", () => {
    const { container } = render(<EarningsFlow />);
    for (let i = 0; i < 2; i++) {
      fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    }
    expect(activeQuestion(container)).toContain(
      "Coming up with the concept, the hook, the script.",
    );
  });

  it("uses NATIVE radios for the chips, not role=radio on buttons", () => {
    // Native gets roving focus, arrow-key SELECTION, grouping, form semantics
    // and forced-colors for free, and a hand-rolled group gets the keyboard
    // contract wrong anyway (arrows select, they do not merely move).
    const { container } = render(<EarningsFlow />);
    const active = container.querySelector('[data-flow-screen][data-active="true"]')!;
    const radios = active.querySelectorAll('input[type="radio"]');
    // Four presets plus "Other".
    expect(radios).toHaveLength(FLOW_SCREENS[0].chips.length + 1);
    expect(active.querySelectorAll('[role="radio"]')).toHaveLength(0);
  });

  it("selecting a chip goes to the next question", () => {
    // Owner, 2026-09-18: if they pick an answer they should not have to
    // hit Next. Arrow keys still only select — see the change-without-click
    // test below.
    const { container } = render(<EarningsFlow />);
    fireEvent.click(within(container).getByText("10"));
    expect(activeQuestion(container)).toContain(
      "What's your base pay per video?",
    );
  });

  it("arrowing a radio does NOT skip the screen", () => {
    const { container } = render(<EarningsFlow />);
    const ten = within(container).getByRole("radio", { name: /^10$/ });
    fireEvent.change(ten, { target: { checked: true } });
    expect(activeQuestion(container)).toContain(
      "How many videos do you make in a day?",
    );
  });

  it("Back is disabled at the start, and keeps answers when you step backwards", () => {
    const { container } = render(<EarningsFlow />);
    expect(screen.getByRole("button", { name: /Back/i })).toBeDisabled();
    fireEvent.click(within(container).getByText("10"));
    fireEvent.click(screen.getByRole("button", { name: /Back/i }));
    const active = container.querySelector('[data-flow-screen][data-active="true"]')!;
    const checked = active.querySelector<HTMLInputElement>(
      'input[type="radio"]:checked',
    );
    expect(checked?.closest("label")?.textContent).toBe("10");
  });

  it("Back is type=button, so Enter on it can never advance the flow", () => {
    // A bare <button> inside a <form> defaults to type="submit".
    const back = screen.queryByRole("button", { name: /Back/i });
    render(<EarningsFlow />);
    expect(
      screen.getByRole("button", { name: /Back/i }).getAttribute("type"),
    ).toBe("button");
    expect(back).toBeNull();
  });
});

describe("NO PRICE, PLAN NAME OR PLAN COST BEFORE THE REVEAL", () => {
  /**
   * Anything that would tell a visitor what RippleUGC costs. The plan prices
   * are read from the live PRICING record rather than written down, so a
   * repricing cannot walk past this guard.
   */
  const FORBIDDEN: RegExp[] = [
    /\bLite\b/i,
    /\bPro\b/i,
    /\bMax\b/i,
    /\bcredits?\b/i,
    /\bplan\b/i,
    /\bsubscri/i,
    /\bbilled\b/i,
    /\/mo\b/,
    /per month/i,
    ...Object.values(MONTHLY_LIST_PRICE).map((p) => new RegExp(`\\$${p}\\b`)),
    ...Object.values(PRICING).map(
      (p) => new RegExp(`\\$?${p.yearlyTotal.toLocaleString("en-US")}`),
    ),
  ];

  it("renders none of them on any of the six question screens", () => {
    const { container } = render(<EarningsFlow />);

    for (let step = 0; step < FLOW_SCREENS.length; step++) {
      // Only the ACTIVE screen's text — the other five are `hidden` + `inert`
      // and are not shown to anybody.
      const text = activeQuestion(container);
      expect(text.length).toBeGreaterThan(20); // not vacuous
      for (const pattern of FORBIDDEN) {
        expect(
          pattern.test(text),
          `screen ${step + 1} leaked ${pattern} in: ${text}`,
        ).toBe(false);
      }
      fireEvent.click(screen.getByRole("button", { name: /Next|See what/i }));
    }
  });

  it("the only dollar figure before the reveal is the visitor's OWN base pay", () => {
    const { container } = render(<EarningsFlow />);
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    const text = activeQuestion(container);
    expect(text).toContain("$");
    expect(text).toMatch(/base pay per video/i);
    // …and it is a control the visitor sets, not a figure quoted at them.
    expect(text).toContain(`$${FLOW_DEFAULTS.basePayPerVideo}`);
  });
});

describe("the reveal", () => {
  const expected = computeEarningsFlow(FLOW_DEFAULTS);

  it("prints exactly what the module computes at the defaults", () => {
    /*
     * ⬅️ RETARGETED 2026-09-04 onto the figures the rebuilt jump beat prints.
     *
     * Owner, stating what the whole form is for: *"The goal of the typeform is
     * to make the creator realize how many more videos they could be pumping
     * out"* and *"Readjust the results at the end of the form based on that
     * motive."* So the largest thing is the VIDEO jump and the money is two
     * figures under it, still with the before-figure and still qualified by
     * the plan that delivers it.
     *
     * ⛔ THE PROPERTY IS UNCHANGED AND IS THE ONLY ONE THAT MATTERED: every
     * number on the screen comes out of the module, never out of the JSX.
     */
    const { container } = render(<EarningsFlow />);
    advanceToReveal();
    const text = container.textContent ?? "";
    const rec = recommendPlan(NEED_DEFAULTS, FLOW_DEFAULTS);
    const day = computePlanVideoDay(FLOW_DEFAULTS, rec.recommended);

    // The one DISPLAY-scale element on the beat is the jump, not the money.
    expect(container.querySelector("[data-flow-jump]")).not.toBeNull();

    // The money with the plan, still qualified with the tier that earns it —
    // an unqualified figure promises every visitor a number only PRO delivers.
    expect(text).toContain(formatMoney(dealScaledMonthlyIncome(FLOW_DEFAULTS.basePayPerVideo, FLOW_DEFAULTS.videosPerDay, NEED_DEFAULTS.deals, rec.recommended)));
    expect(text).toMatch(
      new RegExp(`with Ripple, on ${tierName(rec.recommended)}`, "i"),
    );
    expect(day.monthlyEarningsOnPlan).toBeGreaterThan(expected.monthlyBasePay);

    // The before-figure survives, still labelled as the before.
    expect(text).toMatch(/before Ripple/i);
    expect(text).toContain(formatMoney(expected.monthlyBasePay));

    // ⛔ AND THIS BEAT IS STILL PRICE-FREE. The price appears one Next later,
    // on the plan beat, where the recommendation has to stand on its own.
    for (const p of Object.values(MONTHLY_LIST_PRICE)) {
      expect(text).not.toContain(`$${p}`);
    }
  });
  it("⛳ THE JUMP IS THE HEADLINE, and it is ONE number out of their answers", () => {
    /*
     * ⬅️ THE HEADLINE IS MONEY NOW (2026-09-05). Owner, on a hero reading
     * "With Max you could make 9 a day": *"this should be talking about money
     * not videos"*. So `[data-flow-jump]` prints
     * `PlanVideoDay.monthlyEarningsOnPlan` and the VIDEO figure it is derived
     * from moved to the graphic below it (`flow.jump.videosHeading`) and to
     * the cap note, which is where a videos-a-day number belongs.
     *
     * ⛔ EVERY PROPERTY BELOW IS THE ONE IT ALWAYS WAS, re-read through the
     * money: the headline is a CALCULATION out of their four answers, it is
     * NOT the stated day times four, and when the plan's posting limit binds
     * the beat says whose limit it is instead of quietly printing less.
     *
     * Owner, 2026-09-04: *"The goal of the typeform is to make the creator
     * realize how many more videos they could be pumping out"*.
     *
     * ⛳ AND THE NUMBER IS A CALCULATION, NOT A DEFAULT. Owner, reading the
     * first build's "make 10 to 20": *"is the 10-20 number the calculation or
     * is the amount you set as default? You shouldnt use default numbers, use
     * calculations from the quesitons"*. So the hero is
     * `computePlanVideoDay(answers, plan).videosPerDay` and this test computes
     * it the same way — from the ANSWERS, so a changed answer must move it.
     */
    const { container, unmount } = render(<EarningsFlow />);
    advanceToReveal();
    const rec = recommendPlan(NEED_DEFAULTS, FLOW_DEFAULTS);
    const day = computePlanVideoDay(FLOW_DEFAULTS, rec.recommended);
    const hero = container.querySelector("[data-flow-jump]")!.textContent!;
    expect(day.cappedByPlan).toBe(false);
    expect(day.filmMissing).toBe(false);
    expect(hero).toBe(formatMoney(dealScaledMonthlyIncome(FLOW_DEFAULTS.basePayPerVideo, FLOW_DEFAULTS.videosPerDay, NEED_DEFAULTS.deals, rec.recommended)));
    // ⛔ AND IT IS THE SAME DAY, PRICED. One model behind both, so the hero and
    // the videos-a-day graphic under it can never quote two different months.
    expect(day.monthlyEarningsOnPlan).toBe(
      day.videosPerDay * DAYS_PER_MONTH * FLOW_DEFAULTS.basePayPerVideo,
    );
    // ⛔ NOT the old band: the stated day doubled and re-doubled must NOT be
    // what is printed, which is the whole of the owner's correction.
    expect(day.videosPerDay).not.toBe(FLOW_DEFAULTS.videosPerDay * 4);
    unmount();

    /*
     * ⚠️ THE CAP IS THE HALF THAT KEEPS IT HONEST. A day the answers scale
     * past the plan's own `postsPerDay` is held at the cap, and the beat says
     * whose cap it is rather than quietly printing a smaller number.
     */
    /*
     * ⛳ THE ANSWERS MOVED 2026-09-04, NOT THE CLAIM. It was 30 videos a day at
     * the default legs, which used to overshoot every cap because the model
     * took the whole EDIT leg off for free. Editing is credit-metered now
     * (owner: *"I swear pro and max are different"*) and `NEED_DEFAULTS` asks
     * for none of it, so those answers no longer reach a ceiling — this is a
     * creator who films fast and posts a lot, which does.
     */
    /*
     * ⛳ A TWELVE-MINUTE EDIT LEG SINCE 2026-09-05, and the change is the
     * ideation ruling rather than a tuned number. MAX leaves them a QUARTER of
     * the find-ideas leg now, so this creator's video costs 2.5 minutes more
     * than it did and the same budget stopped reaching MAX's ceiling — the cap
     * this test is about was simply no longer in play. Quicker editing puts it
     * back in play; every other figure is still read from the model.
     */
    const bigAnswers = {
      ...FLOW_DEFAULTS,
      videosPerDay: 50,
      minutesPerLeg: { ideate: 10, film: 2, edit: 12, post: 10 },
    };
    const big = render(<EarningsFlow initialAnswers={bigAnswers} />);
    advanceToReveal();
    const bigRec = recommendPlan(NEED_DEFAULTS, bigAnswers);
    const bigDay = computePlanVideoDay(
      bigAnswers,
      bigRec.recommended,
      planEditingBudget(NEED_DEFAULTS, bigRec.recommended),
    );
    expect(bigDay.cappedByPlan).toBe(true);
    expect(bigDay.videosPerDay).toBe(PLAN_LIMITS[bigRec.recommended].postsPerDay);
    expect(
      big.container.querySelector("[data-flow-jump]")!.textContent,
    ).toBe(formatMoney(dealScaledMonthlyIncome(bigAnswers.basePayPerVideo, bigAnswers.videosPerDay, NEED_DEFAULTS.deals, bigRec.recommended)));
    // …and the screen says WHY it stops there rather than just stopping.
    // ⛳ THE CAP NOTE IS WHERE THE VIDEO NUMBER SURVIVES ON THIS BEAT, and it
    // has to: a money hero held down by a POSTING limit is unexplained unless
    // the limit is stated in the unit it is expressed in.
    expect(big.container.textContent).toMatch(
      new RegExp(`${bigDay.videosPerDay} a day is`, "i"),
    );
  });
  it("prices the jump in MONEY as exactly two figures, today and with the plan", () => {
    /*
     * ⬅️ WAS "at both ends of the band" — three money figures in one sentence,
     * for a band that no longer exists. Owner, 2026-09-04: *"all this is too
     * wordy it needs to be expressed with graphics and ui better"*. Two big
     * figures ARE the comparison; the sentence restating them was the third
     * copy of it.
     *
     * ⬅️ AND RETARGETED OFF `[data-flow-money]` (2026-09-05), WHICH IS GONE
     * WITH THE SECTION IT MARKED. Owner: *"also remove this section beucase
     * it'll be stated up top how much potential money you could make with
     * ripple"*. The two figures did not go — they became the beat's HERO — so
     * what this test pins is unchanged and now reads them where they live:
     * the with-plan figure IS `[data-flow-jump]`, the before-figure IS the
     * counted `[data-reveal-hero]` above it, and both still carry their label.
     *
     * ⛔ AND STILL EXACTLY TWO. A third money figure on this beat is the
     * "What that pays" section growing back under another name.
     */
    const { container } = render(<EarningsFlow />);
    advanceToReveal();
    const rec = recommendPlan(NEED_DEFAULTS, FLOW_DEFAULTS);
    const day = computePlanVideoDay(FLOW_DEFAULTS, rec.recommended);
    expect(container.querySelector("[data-flow-jump]")?.textContent).toBe(
      formatMoney(dealScaledMonthlyIncome(FLOW_DEFAULTS.basePayPerVideo, FLOW_DEFAULTS.videosPerDay, NEED_DEFAULTS.deals, rec.recommended)),
    );
    expect(container.querySelector("[data-reveal-hero]")?.textContent).toBe(
      formatMoney(expected.monthlyBasePay),
    );
    // Both labelled, and the with-plan one still names the tier that earns it.
    // ⛳ THE TIER IS DERIVED, NOT TYPED (2026-09-05). This read `/with Ripple, on
    // Pro/i`, and it broke on the merge that brought the find-ideas split —
    // which changes what `recommendPlan` returns for these defaults. A literal
    // tier here is the same class of bug as a literal rate: it keeps passing
    // until the recommender moves, then fails for a reason that has nothing to
    // do with what this case is about. Its two siblings (:493, :670) already
    // derive it the same way.
    expect(container.textContent).toMatch(/before Ripple/i);
    expect(container.textContent).toMatch(
      new RegExp(`with Ripple, on ${tierName(rec.recommended)}`, "i"),
    );
    // ⛔ THE DELETED SECTION IS GONE, NOT RENAMED.
    expect(container.querySelector("[data-flow-money]")).toBeNull();
    expect(container.textContent).not.toMatch(/What that pays/i);
    /*
     * ⛔ NOT "count every `$` in the container" — that was tried and it reads
     * 6, because the ten QUESTION screens are still mounted (hidden + inert)
     * and one of them is the base-pay control the visitor set. A count over
     * the whole tree is a test about the DOM's shape, not about this beat.
     */
  });
  it("⬅️ THE HERO IS THE VIDEO JUMP NOW, and the money still names its plan", () => {
    /*
     * ⬅️ INVERTED 2026-09-04, AND THE EARLIER RULING IS NOT LOST.
     *
     * Owner, 2026-09-01: *"the big number should be what they make with ripple
     * then theres a comparison number number thats next to it for wihtout
     * ripple"*. That put MONEY at the top, which was right against the state
     * before it (the hero used to be what they earn WITHOUT the product).
     *
     * Owner, 2026-09-04: *"The goal of the typeform is to make the creator
     * realize how many more videos they could be pumping out"*. So the largest
     * thing is the VIDEO jump, and the money is two figures under it — still
     * with the before-figure and still qualified by the plan that delivers it.
     *
     * ⬅️ THE "WITH RIPPLE" FIGURE IS `monthlyEarningsOnPlan` NOW, not
     * `computePersonalizedPlanProjection`. Same model, one source: the money
     * is the day the visitor's own answers imply, at their own base pay, so
     * the money figure and the video figure above it cannot disagree.
     */
    const { container } = render(<EarningsFlow />);
    advanceToReveal();
    const text = container.textContent ?? "";
    const rec = recommendPlan(NEED_DEFAULTS, FLOW_DEFAULTS);
    const day = computePlanVideoDay(FLOW_DEFAULTS, rec.recommended);

    // The one DISPLAY-scale element on the beat is the jump, not the money.
    expect(container.querySelector("[data-flow-jump]")).not.toBeNull();

    // Still qualified with the tier that earns it — an unqualified figure
    // promises every visitor a number only that tier delivers.
    expect(text).toContain(formatMoney(dealScaledMonthlyIncome(FLOW_DEFAULTS.basePayPerVideo, FLOW_DEFAULTS.videosPerDay, NEED_DEFAULTS.deals, rec.recommended)));
    expect(text).toMatch(
      new RegExp(`with Ripple, on ${tierName(rec.recommended)}`, "i"),
    );
    expect(day.monthlyEarningsOnPlan).toBeGreaterThan(expected.monthlyBasePay);
    // ⛔ AND IT IS THE SAME DAY THE HERO PRINTS. One model, two sentences.
    expect(
      dealScaledMonthlyIncome(
        FLOW_DEFAULTS.basePayPerVideo,
        FLOW_DEFAULTS.videosPerDay,
        NEED_DEFAULTS.deals,
        rec.recommended,
      ),
    ).toBeGreaterThan(expected.monthlyBasePay);

    // The before-figure survives, still labelled as the before.
    expect(text).toMatch(/before Ripple/i);
    expect(text).toContain(formatMoney(expected.monthlyBasePay));

    // ⛔ AND THIS BEAT IS STILL PRICE-FREE.
    for (const p of Object.values(MONTHLY_LIST_PRICE)) {
      expect(text).not.toContain(`$${p}`);
    }
  });
  it("⛳ DRAWS where a video's time goes, instead of writing it out", () => {
    /*
     * ⬅️ WAS three tick-marked sentences under "Where the extra videos come
     * from", which were themselves four capability chips before that. Owner,
     * 2026-09-04, on the sentences: *"all this is too wordy it needs to be
     * expressed with graphics and ui better"* and *"and more"*.
     *
     * ⛔ WHAT IS PINNED IS THE FACTS AND THE FORM: the four legs with the
     * visitor's own minutes, the legs THIS plan covers drawn apart from the
     * one it does not, and no paragraph anywhere near them.
     */
    const { container } = render(<EarningsFlow />);
    advanceToReveal();
    const rec = recommendPlan(NEED_DEFAULTS, FLOW_DEFAULTS);
    const graphic = container.querySelector("[data-flow-timesplit]")!;
    expect(graphic).not.toBeNull();
    expect(container.textContent).toContain("Where a video's time goes");
    // ⛔ THE PROSE IT REPLACED IS GONE FROM THE DOM, not merely restyled.
    expect(container.textContent).not.toContain(
      "Where the extra videos come from",
    );

    // Every leg, with the minutes the visitor actually gave.
    const text = graphic.textContent ?? "";
    for (const leg of VIDEO_LEGS) {
      expect(text).toContain(`${FLOW_DEFAULTS.minutesPerLeg[leg]} min`);
    }
    // Both totals: the whole video today, and what it still costs on the plan.
    const day = computePlanVideoDay(FLOW_DEFAULTS, rec.recommended);
    expect(text).toContain(`${day.minutesPerVideoToday} min`);
    expect(text).toContain(`${day.minutesPerVideoOnPlan} min`);
    // And the legs Ripple takes are the plan's own, never a hard-coded set.
    expect(PLAN_AUTOMATED_LEGS[rec.recommended]).not.toContain("film");
    expect(text).toMatch(/Ripple does this/i);

    /*
     * ⛳ AND THE LEGEND ROW IS GONE (2026-09-04). The four legs used to be a
     * KEY above an unlabelled bar, so reading the graphic meant matching four
     * swatches to four slices. Owner: *"everything should be understandable to
     * the creator, the graphics and everything ... it should be easy to
     * understand and intuitive"*. Every label sits on its own segment now, on
     * a leader, inside the label layer — which is what this asserts: the leg
     * names are INSIDE `[data-flow-timelabels]`, not in a list beside it.
     */
    const labels = graphic.querySelector("[data-flow-timelabels]");
    expect(labels).not.toBeNull();
    for (const leg of VIDEO_LEGS) {
      expect(labels!.textContent).toContain(
        `${FLOW_DEFAULTS.minutesPerLeg[leg]} min`,
      );
    }
    // ⛔ NO SECOND COPY OF THE LEGS ANYWHERE IN THE GRAPHIC. A key that
    // survived beside the labels would be the wordiness this replaced.
    expect(graphic.querySelector("ul")).toBeNull();
    // One label per leg, and each one carries its own minutes.
    expect(labels!.children).toHaveLength(VIDEO_LEGS.length);
  });

  it("⛳ DRAWS today against all three plans, which is what replaced the boxes", () => {
    /*
     * ⬅️ THIS IS WHERE "What each plan saves you" WENT. Two bordered boxes on
     * the plan beat, Pro and Max, each with an hours figure and a money
     * figure. Owner: *"all this is too wordy it needs to be expressed with
     * graphics and ui better"*. One axis, four columns, Lite included — which
     * the boxes never were — and the hours line under it.
     */
    const { container } = render(<EarningsFlow />);
    advanceToReveal();
    const rec = recommendPlan(NEED_DEFAULTS, FLOW_DEFAULTS);
    const graphic = container.querySelector("[data-flow-videos]")!;
    expect(graphic.querySelectorAll("[data-day-column]")).toHaveLength(4);
    expect(
      graphic.querySelector('[data-day-column="today"]')?.textContent,
    ).toContain(String(FLOW_DEFAULTS.videosPerDay));
    for (const tier of ["lite", "pro", "max"] as const) {
      expect(
        graphic.querySelector(`[data-day-column="${tier}"]`)?.textContent,
      ).toContain(
        String(
          dealScaledVideosPerDay(
            FLOW_DEFAULTS.videosPerDay,
            NEED_DEFAULTS.deals,
            tier,
          ),
        ),
      );
    }
    // The hours the boxes used to carry, still derived, now one line.
    const day = computePlanVideoDay(FLOW_DEFAULTS, rec.recommended);
    expect(container.textContent).toContain(
      `${formatHours(day.hoursSavedPerMonth)} hours back a month`,
    );
    // ⛔ AND THE BOXES ARE GONE FROM THE DOM.
    expect(container.querySelector("[data-savings-plan]")).toBeNull();
  });
  it("says filming is still yours by DRAWING it, not by claiming it", () => {
    /*
     * ⬅️ WAS a sentence, `flow.filming` ("Filming stays yours ... about 10
     * minutes"), deleted 2026-09-04 with the rest of the beat's prose. The
     * FACT is load-bearing and survives in the graphic: filming is the one leg
     * still filled in on the "With {plan}" row, and `PLAN_AUTOMATED_LEGS` —
     * the record the whole model reads — is what guarantees it.
     */
    const { container } = render(<EarningsFlow />);
    advanceToReveal();
    const rec = recommendPlan(NEED_DEFAULTS, FLOW_DEFAULTS);
    expect(PLAN_AUTOMATED_LEGS[rec.recommended]).not.toContain("film");
    const day = computePlanVideoDay(
      FLOW_DEFAULTS,
      rec.recommended,
      planEditingBudget(NEED_DEFAULTS, rec.recommended),
    );
    /*
     * ⛳ CHANGED TO THE NEW RULING, 2026-09-04, AND IT IS A STRONGER CLAIM.
     * It asserted the plan row collapses to the FILM minutes. That was only
     * true because the old model gave every plan the whole edit leg for free.
     * `NEED_DEFAULTS` asks for no editing, so what a video still costs is
     * filming AND editing — and the graphic prints that, rather than a saving
     * nobody bought. Filming is what is left when the edits ARE paid for,
     * which is the second half below.
     */
    /*
     * ⛳ AND THE FIND-IDEAS MINUTES THE PLAN LEAVES THEM (2026-09-05). Owner:
     * *"instead of, let's say, 10 minutes finding an idea, they could probably
     * only spend 5 minutes. For max bring that number down to 2.5 minutes"*.
     * So what a video still costs is filming, editing, and the share of the
     * find-ideas leg this tier does not take — read from `coverage.ideate`,
     * which is the same number the bar draws the hollow half from.
     */
    expect(day.editCoverage).toBe(0);
    const ideasLeft =
      FLOW_DEFAULTS.minutesPerLeg.ideate * (1 - day.coverage.ideate);
    expect(ideasLeft).toBeGreaterThan(0);
    expect(day.minutesPerVideoOnPlan).toBe(
      Math.round(
        FLOW_DEFAULTS.minutesPerLeg.film +
          FLOW_DEFAULTS.minutesPerLeg.edit +
          ideasLeft,
      ),
    );
    expect(
      container.querySelector("[data-flow-timesplit]")?.textContent,
    ).toContain(`${day.minutesPerVideoOnPlan} min`);
    // …and filming is still the one leg NO budget can buy back.
    const paid = computePlanVideoDay(FLOW_DEFAULTS, rec.recommended, {
      editedShare: 1,
      maxEditedPerMonth: Number.MAX_SAFE_INTEGER,
    });
    expect(paid.minutesPerVideoOnPlan).toBe(
      Math.round(FLOW_DEFAULTS.minutesPerLeg.film + ideasLeft),
    );
    expect(paid.coverage.film).toBe(0);
    expect(container.textContent).not.toMatch(/warm-up saves you no time/i);
  });
  it("prints exactly ONE price on the plan beat, the recommended tier's", () => {
    /*
     * ⬅️ WAS "LISTS PRO AND MAX as savings". The two savings boxes are deleted
     * (owner, 2026-09-04: *"all this is too wordy it needs to be expressed
     * with graphics and ui better"*) and the comparison they made is drawn on
     * the realisation beat now, across all three tiers instead of two.
     *
     * ⬅️ THE PRICE-FREE CLAUSE IS WHAT SURVIVES HERE, AND IT IS NOT WEAKENED.
     * The owner's rule is *"I don't want you to reveal the price. The price
     * should come after the flow"* — the flow, not the recommendation. Every
     * question screen and the JUMP beat stay price-free (asserted above), and
     * this beat prints exactly ONE price: the tier it recommends.
     */
    const { container } = render(<EarningsFlow />);
    advanceToPlanBeat();
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/leaving on the table/i);
    expect(text).not.toContain("What each plan saves you");
    expect(container.querySelector("[data-savings-plan]")).toBeNull();

    const shown = Object.entries(MONTHLY_LIST_PRICE).filter(([, p]) =>
      text.includes(`$${p}`),
    );
    expect(shown).toHaveLength(1);
    expect(shown[0][0].toLowerCase()).toBe(
      recommendPlan(NEED_DEFAULTS, FLOW_DEFAULTS).recommended,
    );
    /*
     * A CREDIT ALLOWANCE IS NOT A PRICE, and no dollar amount is attached to
     * one anywhere on this beat: a pack's price lives in Stripe and is not
     * reachable from this surface at all (lib/credits/packs.ts).
     */
    expect(
      container.querySelector("[data-flow-boosted]")?.textContent,
    ).not.toMatch(/\$\d/);
  });
  it("states the Pro/Max tie instead of inventing a difference", () => {
    /*
     * Owner, 2026-09-01: *"also how is pro and max the same earnings"*.
     *
     * ⚠️ THEY GENUINELY ARE, AT THE DEFAULTS, AND IT IS NOT A BUG.
     * `PLAN_AUTOMATED_LEGS` gives PRO and MAX the IDENTICAL legs, so the only
     * thing MAX buys is posting capacity — which cannot bind until the visitor
     * posts more than PRO's `postsPerDay`. ⛔ The fix was never to make the
     * numbers differ; it was to say why they tie and where they stop tying.
     *
     * ⬅️ RETARGETED 2026-09-04 onto the DAY rather than onto the deleted
     * savings boxes. Same claim, said against the figure the beats now print.
     */
    /*
     * ⛳ NOW THE THIRD OF THREE SHAPES (2026-09-04). Editing is credit-metered,
     * so PRO and MAX can also differ — owner: *"I swear pro and max are
     * different, max has more features than pro that reduce time more doesnt
     * it?"* The beat prints exactly one line, and which one is a fact about
     * this visitor's answers:
     *   no editing asked for  → `flow.plan.noEditingTie`
     *   MAX's credits reach further → `flow.plan.maxEdits`
     *   neither → this one, the posting-capacity tie.
     */
    /*
     * ⛳ AND A FOURTH CONDITION ON BOTH TIE LINES (2026-09-05). Owner:
     * *"instead of, let's say, 10 minutes finding an idea, they could probably
     * only spend 5 minutes. For max bring that number down to 2.5 minutes"*.
     * `IDEATION_COVERED_SHARE` is 0.5 against 0.75, so a find-ideas leg with
     * any minutes in it parts the two tiers on its own — with NOTHING bought.
     * Both sentences are gated on the two modelled days actually agreeing now,
     * so a tie can only be claimed where there is one, and both halves of this
     * test are asserted on a creator whose ideas cost them no time.
     */
    const noIdeas = {
      ...FLOW_DEFAULTS,
      minutesPerLeg: { ...FLOW_DEFAULTS.minutesPerLeg, ideate: 0 },
    };
    // `NEED_DEFAULTS` asks for no editing at all, so nothing is bought on
    // either tier and the beat says exactly that.
    const bare = render(<EarningsFlow initialAnswers={noIdeas} />);
    advanceToPlanBeat();
    expect(NEED_DEFAULTS.edited).toBe(0);
    expect(bare.container.textContent).toContain(
      "You asked for no editing, so Pro and Max give you back the same time.",
    );
    bare.unmount();

    /*
     * ⛔ AND IT IS NOT SAID WHEN IT IS NOT TRUE. The SAME month with the
     * owner's own ten-minute find-ideas leg models 7 a day on Pro against 8 on
     * Max, so the sentence would be a claim the strip above it disproves.
     */
    const split = render(<EarningsFlow />);
    advanceToPlanBeat();
    expect(split.container.textContent).not.toContain(
      "You asked for no editing, so Pro and Max give you back the same time.",
    );
    split.unmount();

    // A month with a LITTLE editing, well inside PRO's credits: the two tiers
    // buy the same day and the difference is posting capacity alone.
    const needs = { posted: 150, edited: 10, boosted: 0, deals: 1 };
    const { container } = render(
      <EarningsFlow initialAnswers={noIdeas} initialNeeds={needs} />,
    );
    advanceToPlanBeat();
    const pro = computePlanVideoDay(noIdeas, "pro", planEditingBudget(needs, "pro"));
    const max = computePlanVideoDay(noIdeas, "max", planEditingBudget(needs, "max"));
    expect(pro.cappedByCredits).toBe(false);
    /*
     * ⛔ THE TIE IS ASSERTED ON THE **EXACT** DAY, NOT THE ROUNDED ONE, and so
     * is the component's. `videosPerDay` is floored, so 9.44 and 9.94 both
     * print "9": the old check passed on a month where MAX edits 25 more
     * videos, and the sentence it let through told that visitor the two tiers
     * are equal until PRO's cap binds. They are not, and the cap is nowhere
     * near. A tie means MAX buys no extra editing and the unrounded days match.
     */
    expect(pro.videosPerDayExact).toBe(max.videosPerDayExact);
    expect(pro.editedPerMonth).toBe(max.editedPerMonth);
    expect(container.textContent).toContain(
      `Pro stops at ${PLAN_LIMITS.pro.postsPerDay} posts a day`,
    );
    // ⛔ AND IT NO LONGER STATES A LAW ABOUT THE TWO TIERS. The claim is about
    // the month this visitor described, which is the only month it is true of.
    expect(container.textContent).toContain("For the month you described");
  });

  it("⛳ SAYS HOW MANY MORE VIDEOS MAX EDITS, when its credits reach further", () => {
    /*
     * Owner, 2026-09-04: *"I swear pro and max are different, max has more
     * features than pro that reduce time more doesnt it?"*
     *
     * An hour of editing a video is where the credits gap moves a real day: at
     * five minutes a video the 25-edit-a-month difference is 125 minutes out
     * of thousands and the two tiers round to the same figure, which the line
     * above states honestly instead of dressing up.
     */
    const answers = {
      ...FLOW_DEFAULTS,
      videosPerDay: 2,
      minutesPerLeg: { ideate: 5, film: 5, edit: 60, post: 5 },
    };
    const needs = { posted: 60, edited: 60, boosted: 0, deals: 1 };
    const { container, unmount } = render(
      <EarningsFlow initialAnswers={answers} initialNeeds={needs} />,
    );
    advanceToPlanBeat();
    const pro = computePlanVideoDay(answers, "pro", planEditingBudget(needs, "pro"));
    const max = computePlanVideoDay(answers, "max", planEditingBudget(needs, "max"));
    expect(max.editedPerMonth).toBeGreaterThanOrEqual(pro.editedPerMonth);
    const extra = max.editedPerMonth - pro.editedPerMonth;
    if (extra > 0) {
      expect(container.textContent).toContain(
        `Max edits ${extra} more videos a month for you than Pro.`,
      );
    }
    expect(recommendPlan(needs, answers).recommended).toBe("max");
    // ⛔ AND ONLY ONE OF THE THREE LINES EVER RENDERS.
    expect(container.textContent).not.toContain("You asked for no editing");
    unmount();

    /*
     * ⛳ AND IT IS SILENT UNDER A PRO RECOMMENDATION, which is the placement
     * the owner's ruling names: *"under Max, {extraEdits} more edited for you
     * a month"*. Read back on a Pro pick it printed "Max edits 25 more videos
     * a month for you than Pro" directly beneath "Pro is the one." — an advert
     * for the tier we did not choose, in the slot that justifies the one we
     * did. The FACT is unchanged; only the tier that may say it is.
     */
    /*
     * ⛳ A ZERO FIND-IDEAS LEG SINCE 2026-09-05. With six minutes of it, the
     * ruling alone (Pro keeps half, Max a quarter) clears `MAX_UPLIFT_SHARE`
     * and the pick is MAX — so the set stopped being a PRO pick and the test
     * stopped testing what it is named for. The four legs are re-cut to keep
     * the same 20-minute video with its ideation at zero; the credit ask is
     * untouched, which is what makes PRO the smallest fitting tier here.
     */
    const proNeeds = { posted: 150, edited: 75, boosted: 30, deals: 2 };
    const proAnswers = {
      ...FLOW_DEFAULTS,
      minutesPerLeg: { ideate: 0, film: 5, edit: 5, post: 10 },
    };
    const proRec = recommendPlan(proNeeds, proAnswers);
    expect(proRec.recommended).toBe("pro");
    expect(
      computePlanVideoDay(proAnswers, "max", planEditingBudget(proNeeds, "max"))
        .editedPerMonth,
    ).toBe(
      computePlanVideoDay(proAnswers, "pro", planEditingBudget(proNeeds, "pro"))
        .editedPerMonth,
    );
    const onPro = render(
      <EarningsFlow initialAnswers={proAnswers} initialNeeds={proNeeds} />,
    );
    advanceToPlanBeat();
    expect(onPro.container.textContent).toContain("Pro is the one.");
    expect(onPro.container.textContent).not.toContain("Max edits");
    /*
     * ⛳ BUT IT IS NOT SILENT — that was the second half of the defect. With
     * `flow.plan.maxEdits` gated on a MAX pick, this month printed NOTHING in
     * the slot whose whole job is to say how the tiers differ, or worse fell
     * through to the capacity tie and claimed they do not differ at all.
     * `flow.plan.proEnough` names the gap and still lands on PRO.
     */
    const proExtra =
      computePlanVideoDay(proAnswers, "max", planEditingBudget(proNeeds, "max"))
        .editedPerMonth -
      computePlanVideoDay(proAnswers, "pro", planEditingBudget(proNeeds, "pro"))
        .editedPerMonth;
    const proMaxDay = computePlanVideoDay(
      proAnswers,
      "max",
      planEditingBudget(proNeeds, "max"),
    ).videosPerDay;
    /*
     * ⛳ REWORDED 2026-09-04, SAME TWO NUMBERS. It read "Max would edit N more
     * a month and still only get you to M a day, so Pro is the buy." Read once
     * as the creator, "still only get you to" is a put-down of a tier we also
     * sell, in the one sentence whose job is to make the cheaper plan feel
     * like enough. Owner: *"everything should be understandable to the
     * creator"*. The gap is still named and it still lands on PRO.
     */
    if (proExtra > 0) {
      expect(onPro.container.textContent).toContain(
        `Max would edit ${proExtra} more for you a month, but you would still make ${proMaxDay} a day. Pro is enough.`,
      );
    } else {
      expect(onPro.container.textContent).toContain(
        "Max gives you back the same time as Pro",
      );
    }
  });

  it("⛳ DRAWS FACEBOOK, AND PRICES THE VIDEO ACROSS ALL FOUR PLATFORMS", () => {
    /*
     * Owner, 2026-09-04, on a diagram that showed three marks and priced a
     * boosted video across three: *"have facebook on there an include it in
     * calculations"*.
     *
     * ⛔ THE COUNT IS NOT ASSERTED AS 4. `BOOSTED_PLATFORMS` is the one source
     * the diagram, the credit tiles and the recommender all read; pinning a
     * literal here would be the second platform list the constant exists to
     * prevent.
     *
     * ⛳ THE ANSWER SET IS EXPLICIT NOW, AND THAT IS THE NEW RULING RATHER THAN
     * a convenience: `NEED_DEFAULTS` asks for NO boosting, and the diagram is
     * no longer drawn for a month that has none of it (owner, 2026-09-04:
     * *"dont overwhelm them"*). Rendered at the defaults this asserted the
     * marks of a graphic the visitor should never have been shown.
     */
    const needs: PlanNeeds = { posted: 150, edited: 10, boosted: 15, deals: 2 };
    const { container } = render(<EarningsFlow initialNeeds={needs} />);
    advanceToPlanBeat();
    const diagram = container.querySelector("[data-flow-boosted-diagram]")!;
    const text = diagram.textContent ?? "";
    for (const mark of ["Instagram", "TikTok", "YouTube", "Facebook"]) {
      expect(text).toContain(mark);
    }
    const credits = creditBreakdown("PRO");
    expect(credits.platforms).toBe(BOOSTED_PLATFORMS);
    // The per-video total is the per-platform price times every platform.
    expect(credits.perBoostedVideo).toBe(
      credits.perBoostedPlatform * BOOSTED_PLATFORMS,
    );
    expect(text).toContain(`${formatCredits(credits.perBoostedVideo)} credits a video`);
    // …and the recommender prices the same month against the same count.
    expect(recommendPlan(needs, FLOW_DEFAULTS).platforms).toBe(
      BOOSTED_PLATFORMS,
    );
  });
  it("withholds the HOURS CLAIM when the answers describe an impossible day", () => {
    // 50 videos a day at 45 minutes each is a 37.5-hour day. The money is
    // still computed and shown; only the claim about their hours is withheld,
    // and nothing they typed is rewritten.
    const answers = { ...FLOW_DEFAULTS, videosPerDay: 50 };
    const { container } = render(<EarningsFlow initialAnswers={answers} />);
    advanceToReveal();
    const text = container.textContent ?? "";
    expect(text).toMatch(/more than a day's worth of work per day/i);
    expect(text).toContain(formatMoney(50 * 30 * 25));
  });
  it("tracks a changed answer through to the reveal", () => {
    const { container } = render(<EarningsFlow />);
    fireEvent.click(within(container).getByText("10"));
    advanceToReveal();
    const doubled = computeEarningsFlow({ ...FLOW_DEFAULTS, videosPerDay: 10 });
    expect(container.textContent).toContain(formatMoney(doubled.monthlyBasePay));
    expect(doubled.monthlyBasePay).toBe(7_500);
  });

  it("starts over back at screen 1 on the defaults, and calls onReset", () => {
    const onReset = vi.fn();
    const { container } = render(<EarningsFlow onReset={onReset} />);
    fireEvent.click(within(container).getByText("10"));
    advanceToReveal();
    fireEvent.click(screen.getByRole("button", { name: /Start over/i }));
    expect(onReset).toHaveBeenCalledOnce();
    expect(activeQuestion(container)).toContain(
      "How many videos do you make in a day?",
    );
    const active = container.querySelector('[data-flow-screen][data-active="true"]')!;
    expect(
      active.querySelector<HTMLInputElement>('input[type="radio"]:checked')
        ?.closest("label")?.textContent,
    ).toBe(String(FLOW_DEFAULTS.videosPerDay));
  });
});

describe("the state contract with the page, and the one store", () => {
  it("hands the completed answers up, so the cards never reach into the flow", () => {
    const onComplete = vi.fn();
    const { container } = render(<EarningsFlow onComplete={onComplete} />);
    fireEvent.click(within(container).getByText("10"));
    advanceToReveal();
    expect(onComplete).toHaveBeenCalledOnce();
    expect(onComplete.mock.calls[0][0].videosPerDay).toBe(10);
  });

  it("writes the answers to localStorage ON COMPLETION and nowhere earlier", () => {
    const { container } = render(<EarningsFlow />);
    // Halfway through is not an answer, and must not be stored as one.
    for (let i = 0; i < FLOW_SCREENS.length - 1; i++) {
      fireEvent.click(screen.getByRole("button", { name: /Next|See what/i }));
      expect(window.localStorage.getItem(ANSWERS_KEY)).toBeNull();
    }
    // …the LAST Next is the one that completes it.
    fireEvent.click(screen.getByRole("button", { name: /Next|See what/i }));
    const saved = readAnswers();
    expect(saved?.answers).toEqual(FLOW_DEFAULTS);
    expect(Number.isNaN(Date.parse(saved!.answeredAt))).toBe(false);
    void container;
  });

  it("opens on a supplied answer set, for a stale-answer redo", () => {
    const prefilled = { ...FLOW_DEFAULTS, videosPerDay: 3 };
    const { container } = render(
      <EarningsFlow initialAnswers={prefilled} prefilledNote="From 12 Mar." />,
    );
    expect(container.textContent).toContain("From 12 Mar.");
    const active = container.querySelector('[data-flow-screen][data-active="true"]')!;
    expect(
      active.querySelector<HTMLInputElement>('input[type="radio"]:checked')
        ?.closest("label")?.textContent,
    ).toBe("3");
  });
});

describe("⛔ NO SCROLL-JACKING — asserted on the source, because it is a ban", () => {
  it("registers no wheel, touchmove or scroll listener and never moves the page itself", () => {
    // The honest statement, and the one that matters: nothing listens to
    // `wheel`, `touchmove` or document `scroll`, and nothing moves the page
    // except a click the visitor made on a link.
    expect(source).not.toMatch(/addEventListener\(\s*["']wheel["']/);
    expect(source).not.toMatch(/addEventListener\(\s*["']touchmove["']/);
    expect(source).not.toMatch(/window\.addEventListener\(\s*["']scroll["']/);
    expect(source).not.toMatch(/\bscrollBy\(/);
    expect(source).not.toMatch(/overflow:\s*hidden/);
    expect(source).not.toContain("overflow-hidden");
  });

  it("moves the page ONLY on a navigation the visitor made, never on paint", () => {
    /*
     * ⬅️ 2026-09-01. A blanket `expect(source).not.toMatch(/\bscrollTo\(/)`
     * stood here, and it was the RIGHT ban for its era: nothing in this file
     * moved the page except two anchors.
     *
     * ⚠️ IT WAS ALSO BANNING THE FIX FOR A REAL BUG. Owner: *"why is the
     * typeform making you scroll up"*. The stage rested 56px too low — the
     * nav offset was applied twice, by this component's `scroll-margin-top`
     * AND by `scroll-padding-top` in app/globals.css — so the sticky bar with
     * BACK and NEXT sat below the fold and advancing left the visitor
     * scrolling to finish a question. `scrollIntoView` is the one API BOTH
     * offsets apply to, so the fix has to set an absolute position.
     *
     * ⛔ SO THE BAN IS NARROWED, NOT DROPPED, and what replaces it is
     * STRICTER than a string ban: it pins the three properties the ban existed
     * to protect, on the only `scrollTo` allowed to exist.
     */
    const calls = source.match(/scrollTo\(/g) ?? [];
    expect(calls).toHaveLength(1);

    // 1. It is INSIDE the step effect, not at module or render scope.
    //    ⚠️ Anchored on CODE, not on a comment: `source` here is the raw file,
    //    but a comment is the one thing a later edit is free to reword.
    const effect = source.slice(
      source.indexOf("if (!navigated.current) return;"),
      source.indexOf("const goTo ="),
    );
    expect(effect).toContain("window.scrollTo({");

    // 2. ⛔ NEVER ON FIRST PAINT. `navigated` is only ever set by `goTo`, so
    //    this guard is what stops the stage stealing the page on load — the
    //    single most important property in this whole describe block.
    expect(effect).toMatch(/if\s*\(!navigated\.current\)\s*return;/);
    expect(effect.indexOf("!navigated.current")).toBeLessThan(
      effect.indexOf("window.scrollTo"),
    );

    // 3. It NO-OPS when the stage is already in place, so a visitor who
    //    scrolled deliberately is not yanked back by an idle re-render.
    expect(effect).toMatch(/Math\.abs\(offset\)\s*<=\s*4\)\s*return;/);

    // 4. ⛔ And it still reads no scroll events to decide any of this.
    expect(effect).not.toContain("addEventListener");
  });

  it("the only scrollIntoView call is inside a key handler the visitor fired", () => {
    /*
     * ⬅️ TIGHTENED FROM THREE TO ONE (2026-09-04), because the anchors went.
     * "See what each plan gets you" and the shared `goToPlans` that moved the
     * page for it are deleted — the cards are a STEP now, so nothing scrolls
     * to them. What is left is ESCAPE, which is the keyboard's way out of the
     * questions.
     *
     * ⛔ AND THE RULE IS UNCHANGED AND STRICTER: the page is still moved only
     * by a deliberate act of the visitor, and there is one fewer place that
     * can happen.
     */
    const calls = source.match(/scrollIntoView/g) ?? [];
    expect(calls.length).toBe(1);
    // ⛔ NO HISTORY WRITES AT ALL ANY MORE. `history.replaceState` existed for
    // the deleted anchor; a push was always banned and still is.
    expect(source).not.toContain("history.pushState");
    expect(source).not.toContain("history.replaceState");
  });

  it("uses svh and NEVER vh — 100vh on iOS is the LARGE viewport", () => {
    expect(source).toContain("100svh");
    expect(source).not.toMatch(/100vh/);
  });

  it("measures the keyboard with visualViewport, not a height media query", () => {
    // `svh` does not track the on-screen keyboard: since Chrome 108, and on
    // iOS, the keyboard shrinks only the VISUAL viewport, so a `100svh` stage
    // does not shrink and `@media (min-height:)` never re-evaluates.
    expect(source).toContain("window.visualViewport");
    expect(source).toContain("--kb-inset");
  });

  it("never autofocuses an input — the keyboard opens only when asked for", () => {
    // `pointer: fine` is the wrong test: an iPad with a trackpad reports it
    // and still raises a software keyboard. The simplest correct rule is
    // never, and the visitor opens it by tapping "Other".
    expect(source).not.toContain("autoFocus");
    expect(source).toContain("preventScroll: true");
  });

  it("uses type=text + inputMode=numeric, never type=number", () => {
    // `pattern` is ignored on type=number, its spinners are a 12px tap target,
    // and it reports an empty string for invalid input, so one stray keystroke
    // blanks the field and silently clamps to `min`.
    expect(source).not.toMatch(/type="number"/);
    expect(source).toContain('inputMode="numeric"');
  });
});

describe("⛳ ROUND THREE: THE DEALS STORY AND THE EDIT LEG'S OWN LABEL", () => {
  /** Answer every screen with the defaults except the plan half. */
  const toJump = (needs: PlanNeeds) => {
    const utils = render(<EarningsFlow initialNeeds={needs} />);
    advanceToReveal();
    return utils;
  };

  it("⛳ DRAWS THE DEALS THEY COULD RUN, out of their own per-deal rate", () => {
    /*
     * Owner, 2026-09-04: *"whats this info used for, the monthly amount of
     * vids is divided across these deals, do you meanion how many more ugc
     * deals a person can onboard ... Say a ugc deal makes them post 3 vids a
     * day, thats the basline you should do calculations from"*. The baseline
     * is THEIRS — their videos a day over their own deal count — and the four
     * columns are the same four the videos graphic already draws.
     */
    const needs: PlanNeeds = { posted: 150, edited: 75, boosted: 0, deals: 2 };
    const { container } = toJump(needs);
    const rec = recommendPlan(needs, FLOW_DEFAULTS);
    const graphic = container.querySelector("[data-flow-deals]");
    expect(graphic).not.toBeNull();
    const figure = (key: string) =>
      container.querySelector(`[data-deal-column="${key}"] p`)!.textContent;
    expect(figure("today")).toBe(String(rec.needs.deals));
    for (const tier of ["lite", "pro", "max"] as const) {
      expect(figure(tier), tier).toBe(String(rec.dealsPossible[tier]));
    }
  });

  it("⛳ ASKS FOR THE DEAL COUNT rather than dividing by zero", () => {
    const { container } = toJump({ posted: 150, edited: 75, boosted: 0, deals: 0 });
    expect(container.querySelector("[data-flow-deals]")).toBeNull();
    expect(
      screen.getByText(/Tell us your deals to see how many more/i),
    ).toBeInTheDocument();
  });

  it("⛳ LABELS THE EDIT LEG with what is covered of what they asked for", () => {
    /*
     * Owner, 2026-09-04: *"why is editing not covered and chekced off when max
     * campaign allwos auto editing"*. The segment was always split by the
     * minutes Ripple really takes; what it could not say is what the split was
     * OF. ⛔ THE GEOMETRY IS UNCHANGED — the two halves still sum to
     * `minutesPerVideoOnPlan` — this is the sentence that makes it readable.
     */
    const needs: PlanNeeds = { posted: 150, edited: 150, boosted: 0, deals: 2 };
    const { container } = toJump(needs);
    const rec = recommendPlan(needs, FLOW_DEFAULTS);
    const day = computePlanVideoDay(
      FLOW_DEFAULTS,
      rec.recommended,
      planEditingBudget(rec.needs, rec.recommended),
    );
    expect(day.editsRequestedPerMonth).toBeGreaterThan(0);
    expect(
      container.querySelector("[data-flow-edited-label]")?.textContent,
    ).toBe(
      `${day.editedPerMonth} of ${day.editsRequestedPerMonth} edited for you.`,
    );
  });

  it("⛳ SAYS WHY THE EDIT LEG IS INKED when they asked for no editing", () => {
    /*
     * ⛔ NOT "0 of 0 edited for you" — that is arithmetic, not a fact about
     * their month. And not silence either: silence is what the owner was
     * looking at when he asked *"why is editing not covered and chekced off
     * when max campaign allwos auto editing"*. The bar answers it in place.
     */
    const { container } = toJump({ posted: 150, edited: 0, boosted: 0, deals: 2 });
    const label = container.querySelector("[data-flow-edited-label]");
    expect(label?.textContent).toContain("You asked for no editing");
    expect(label?.textContent).not.toMatch(/0 of 0/);
  });
});

describe("⛳ THE RECOMMENDATION ON THE REVEAL", () => {
  /** Answer the ten screens, overriding the four plan sliders on the way. */
  function runWith(needs: PlanNeeds) {
    const utils = render(<EarningsFlow initialNeeds={needs} />);
    advanceToPlanBeat();
    return utils;
  }

  /** …and one Next further, onto the CARDS beat, which now carries the working. */
  function runToCards(needs: PlanNeeds) {
    const utils = runWith(needs);
    fireEvent.click(screen.getByRole("button", { name: /See all plans/i }));
    return utils;
  }

  it("names a tier, and it is the one the pure function picks", () => {
    const needs: PlanNeeds = { posted: 150, edited: 60, boosted: 30, deals: 4 };
    const { container } = runWith(needs);
    const expected = recommendPlan(needs, FLOW_DEFAULTS);
    const block = container.querySelector("[data-flow-recommendation]");
    expect(block).not.toBeNull();
    expect(
      container.querySelector("[data-flow-pick]")?.textContent?.toLowerCase(),
    ).toContain(expected.recommended);
  });

  it("compares a VA month to the subscription, with checks on Ripple", () => {
    // Owner, 2026-09-18: $2 / post / platform vs $2 all 4, and safer
    // than VA / API (VPN drop = shadowban). Decide ends on this beat.
    // VA price is videos/day × 30 × 4 platforms × $2 — their input, not a
    // stored posted slider.
    const needs: PlanNeeds = { posted: 150, edited: 60, boosted: 30, deals: 4 };
    const { container } = runWith(needs);
    const table = container.querySelector("[data-flow-va-compare]");
    expect(table).not.toBeNull();
    const text = table?.textContent ?? "";
    expect(text).toContain("$2 / platform");
    expect(text).toContain("$2 all 4");
    expect(text).toContain("$1,200");
    expect(text).toContain("Shadowban");
    expect(text).toContain("Safe");
    expect(container.querySelectorAll("[data-flow-va-row]")).toHaveLength(3);
    expect(table?.querySelectorAll("svg").length).toBeGreaterThanOrEqual(3);
  });

  it("loads the VA price from videos a day × 30, not a stale posted count", () => {
    const needs: PlanNeeds = { posted: 60, edited: 60, boosted: 30, deals: 2 };
    const { container } = render(
      <EarningsFlow
        initialNeeds={needs}
        initialAnswers={{ ...FLOW_DEFAULTS, videosPerDay: 10 }}
      />,
    );
    advanceToPlanBeat();
    expect(
      container.querySelector('[data-flow-va-hero="other"]')?.textContent,
    ).toBe("$2,400");
  });

  it("SHOWS THE WORKING, on the CARDS beat where the three cards are", () => {
    /*
     * A bare verdict is an assertion the reader has to take on faith. The
     * point of this screen is that Pro-over-Lite is CHECKABLE.
     *
     * ⬅️ MOVED OFF THE PLAN BEAT 2026-09-04. A comparison of all three tiers
     * sitting on the beat that argues for ONE of them made that beat an
     * argument and a table at once (owner: *"all this is too wordy"*); here
     * the chips and the table are the introduction to the three cards
     * immediately below them, which is what they were always describing.
     */
    const needs: PlanNeeds = { posted: 150, edited: 60, boosted: 30, deals: 4 };
    const { container } = runToCards(needs);
    const rec = recommendPlan(needs, FLOW_DEFAULTS);
    const text = container.textContent ?? "";
    expect(text).toContain(String(rec.needs.posted));
    expect(text).toContain(String(rec.postsPerDay));
    expect(text).toContain(String(rec.needs.deals));
    const pick = rec.tiers.find((row) => row.tier === rec.recommended)!;
    expect(text).toContain(String(pick.creditsNeeded));
    // One column per sold tier, not just the winner.
    expect(container.querySelectorAll("[data-tier-fit]")).toHaveLength(
      rec.tiers.length,
    );
    // ⛔ AND THE MARK AND THE VERDICT CANNOT DISAGREE.
    expect(
      container
        .querySelector(`[data-tier-fit="${rec.recommended}"]`)
        ?.getAttribute("data-recommended"),
    ).toBe("true");
    /*
     * ⛳ FIVE FIGURES, NEVER SIX — AND THEY ARE FIGURES NOW, NOT SENTENCES.
     *
     * ⬅️ THEY WERE FIVE BORDERED CHIPS, each a whole sentence: "You post 150
     * videos a month, about 5 a day", "No boosted deals needed", "UGC deals
     * (brand campaigns you post for): 2", "About 300 credits a month (credits
     * pay for editing and boosted deals)". Owner, 2026-09-04: *"everything
     * should be understandable to the creator, the graphics and everything,
     * dont overwhelm them, it should be easy to understand and intuitive"*.
     *
     * ⚠️ "about {perDay} a day" WENT WITH THEM, and that is deliberate rather
     * than lost: beat one's hero is that same day, in the largest type on the
     * chapter, two screens earlier.
     */
    const figures = container.querySelectorAll("[data-answer-figure]");
    expect(figures).toHaveLength(5);
    expect(
      [...figures].map((f) => f.getAttribute("data-answer-figure")),
    ).toEqual(["posts", "edited", "boosted", "deals", "credits"]);
    // Every value is the visitor's own answer, echoed back as a bare number.
    const figure = (key: string) =>
      container.querySelector(`[data-answer-figure="${key}"]`)!.textContent!;
    // ⚠️ GROUPED, all five of them. Read back at 390 the strip printed "1500"
    // beside "3,120" — the credits went through `formatCredits` and the four
    // answers through `String`. Five figures in one row are one number format.
    expect(figure("posts")).toContain(rec.needs.posted.toLocaleString("en-US"));
    expect(figure("edited")).toContain(rec.needs.edited.toLocaleString("en-US"));
    expect(figure("boosted")).toContain(rec.needs.boosted.toLocaleString("en-US"));
    expect(figure("deals")).toContain(rec.needs.deals.toLocaleString("en-US"));
    expect(figure("credits")).toContain(formatCredits(pick.creditsNeeded));
    /*
     * ⛔ AND NO LABEL IS A SENTENCE. The failure this replaces is a paragraph
     * cut into boxes, so the rule is on the SHAPE: a label is a short noun
     * phrase, it carries no parenthesis and no full stop.
     */
    for (const f of figures) {
      const label = f.querySelector("p:last-child")!.textContent!;
      expect(label.length, label).toBeLessThanOrEqual(20);
      expect(label, label).not.toMatch(/[().]/);
    }
  });
  it("offers the top-up pack, as a pill on the end of the credit bar", () => {
    /*
     * ⬅️ WAS A SENTENCE under the credits block (`flow.plan.topUp`). Owner,
     * 2026-09-04: *"all this is too wordy it needs to be expressed with
     * graphics and ui better"*. The pack is drawn where the shortfall is now.
     */
    const needs: PlanNeeds = { posted: 300, edited: 300, boosted: 120, deals: 3 };
    const rec = recommendPlan(needs, FLOW_DEFAULTS);
    expect(rec.shortfall).toBeGreaterThan(0);
    const { container } = runWith(needs);
    const spend = container.querySelector("[data-flow-credit-spend]")!
      .textContent!;
    expect(spend).toContain(`+${rec.topUp!.credits}`);
    /*
     * ⛔ NAMED BY SIZE, NEVER BY PRICE. `CreditPack` deliberately carries no
     * amount; Stripe is the only place a pack price lives.
     */
    expect(spend).not.toMatch(/\$\d/);
  });
  it("⛳ ALWAYS NAMES A PLAN NOW, because the volume answer always describes work", () => {
    /*
     * ⬅️ WAS "says nothing at all when the visitor described no work", which
     * fed `{ posted: 0, ... }` and asserted the beat rendered nothing. THAT
     * STATE NO LONGER EXISTS (2026-09-04): `posted` is derived from the volume
     * answer (`derivePosted`), and `INPUT_LIMITS.videosPerDay.min` is 1 — so
     * every visitor who reaches the reveal has told us about at least thirty
     * videos a month, whatever they answered in the plan chapter. A visitor
     * who asks Ripple for no editing, no boosting and no deals is not a
     * visitor with no month; they are a visitor whose month is all normal
     * posting, and the plan beat answers that.
     *
     * ⛔ The rest of the beat still sizes itself to what they asked for: the
     * boosted explainer collapses to one line and the credit bar to one
     * sentence. Both are asserted elsewhere in this file.
     */
    const { container } = runWith({ posted: 0, edited: 0, boosted: 0, deals: 0 });
    expect(container.querySelector("[data-flow-recommendation]")).not.toBeNull();
    expect(container.querySelector("[data-flow-pick]")?.textContent).toBeTruthy();
  });

  it("comes AFTER the realisation, on its own beat — the jump still leads", () => {
    /*
     * ⬅️ WAS "keeps the earnings hero ABOVE it", asserted as DOM order on one
     * screen. They are two screens now, so the ordering claim is about the
     * chapter rather than about one innerHTML — and it is the same claim: the
     * reader meets what Ripple does for them before they meet a plan.
     */
    expect(RESULT_BEATS.indexOf("jump")).toBeLessThan(
      RESULT_BEATS.indexOf("plan"),
    );
    const { container } = render(<EarningsFlow initialNeeds={NEED_DEFAULTS} />);
    advanceToReveal();
    expect(container.querySelector("[data-flow-jump]")).not.toBeNull();
    expect(container.querySelector("[data-flow-recommendation]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Which plan fits/i }));
    expect(container.querySelector("[data-flow-recommendation]")).not.toBeNull();
    expect(container.querySelector("[data-flow-jump]")).toBeNull();
  });

  it("⛳ EXPLAINS A BOOSTED DEAL AND WHAT CREDITS BUY, as graphics carrying their numbers", () => {
    /*
     * Owner, 2026-09-04, on the sentence this first replaced ("Boosted deals
     * are worked out from the share of your videos you want boosted, and each
     * boosted post is priced across 3 platforms"): *"This doesn't make sense
     * and doesn't mean anything to a UGC creator. You have to explain stuff
     * like boosted campaigns: what they mean, how many credits it costs per
     * video, how many videos they could get out with the amount of credits,
     * etc."*
     *
     * ⬅️ AND THEN, ON THE SIX LINES THAT ANSWERED IT: *"all this is too wordy
     * it needs to be expressed with graphics and ui better"*. So the same six
     * facts are a diagram and a bar. Every one of them is asserted here, on
     * the RENDERED text, priced through the ledger.
     */
    const needs: PlanNeeds = { posted: 150, edited: 10, boosted: 15, deals: 2 };
    const { container } = runWith(needs);
    const rec = recommendPlan(needs, FLOW_DEFAULTS);
    const credits = creditBreakdown(rec.recommended === "max" ? "MAX" : "PRO");
    const boosted = container.querySelector("[data-flow-boosted]")!.textContent!;

    // ⛔ THE OLD SENTENCE IS GONE FROM THE DOM, not merely moved.
    expect(container.textContent).not.toMatch(/worked out from the share/i);
    // What it is, on how many platforms — one line, then the diagram.
    expect(boosted).toContain(`${rec.platforms} platforms`);
    expect(
      container.querySelector("[data-flow-boosted-diagram]"),
    ).not.toBeNull();
    // What it costs, per platform AND per video, priced through the ledger.
    expect(boosted).toContain(
      `${formatCredits(credits.perBoostedPlatform)} credits`,
    );
    expect(boosted).toContain(
      `${formatCredits(credits.perBoostedVideo)} credits a video`,
    );

    // The two unit-price tiles.
    const spend = container.querySelector("[data-flow-credit-spend]")!;
    expect(spend.querySelector('[data-credit-tile="edit"]')?.textContent)
      .toContain(`${formatCredits(credits.perEdit)} credits a video`);
    expect(spend.querySelector('[data-credit-tile="boost"]')?.textContent)
      .toContain(`${formatCredits(credits.perBoostedPlatform)} credits a platform`);

    // …and THEIR month, split across the bar: what they asked for, and what is
    // left, said in what it still buys.
    expect(spend.querySelector('[data-credit-segment="edits"]')?.textContent)
      .toContain(String(needs.edited));
    expect(spend.querySelector('[data-credit-segment="boosted"]')?.textContent)
      .toContain(String(needs.boosted));
    const left =
      credits.credits - needs.edited * credits.perEdit - rec.boostedCredits;
    expect(left).toBeGreaterThan(0);
    expect(spend.querySelector('[data-credit-segment="left"]')?.textContent)
      .toContain(String(Math.floor(left / credits.perEdit)));

    // The pack ladder the owner asked for keeps its sentence: it has no number
    // to draw (a pack's price lives in Stripe, not in this repo).
    expect(container.textContent).toMatch(
      /cheaper per credit the bigger the pack/i,
    );
    // And that the ordinary rail is free, as ONE line with a check.
    expect(container.textContent).toMatch(/Normal posting is free/i);
    expect(container.textContent).toContain(String(credits.freePostsPerDay));
  });
  it("⛔ THE RECOMMENDED COLUMN NEVER CARRIES A CROSS", () => {
    /*
     * ⬅️ THE DEFECT, READ OFF THE BUILT SCREEN 2026-09-04. The PRO card,
     * badged RECOMMENDED, printed "Credits a month 90 ✗" one line under a
     * strip saying the visitor's month wants 300 credits. A visitor reads
     * that as: the plan you picked for me does not cover my month. The screen
     * was arguing against its own answer.
     *
     * Owner, on the chapter: *"for the typeform it should tell a story about
     * the creator's workflow and the potential"*. A story does not contradict
     * itself two paragraphs apart.
     *
     * ⛳ THE RULE THAT FIXES IT IS STRUCTURAL, NOT COSMETIC. The cross means
     * exactly one thing now — "this tier does not offer it, and you asked for
     * it" — and only LITE can print those words, because `RECOMMENDABLE_TIERS`
     * is PRO and MAX and both route to the editors, hold credits and may
     * boost. A row the tier DOES offer but that their month outgrows shows the
     * number and no glyph: it is a size, not a failure.
     */
    const sets: PlanNeeds[] = [
      { posted: 150, edited: 75, boosted: 0, deals: 2 },
      { posted: 900, edited: 900, boosted: 0, deals: 2 },
      { posted: 1500, edited: 750, boosted: 60, deals: 1 },
      { posted: 150, edited: 0, boosted: 0, deals: 1 },
      { posted: 300, edited: 300, boosted: 120, deals: 3 },
    ];
    for (const needs of sets) {
      const { container, unmount } = runToCards(needs);
      const rec = recommendPlan(needs, FLOW_DEFAULTS);
      const column = container.querySelector(
        `[data-tier-fit="${rec.recommended}"]`,
      )!;
      expect(column.getAttribute("data-recommended")).toBe("true");
      const crosses = [...column.querySelectorAll("svg")].filter(
        (g) => g.getAttribute("aria-label") === "Does not cover your month",
      );
      expect(
        crosses.map((g) => g.parentElement?.textContent),
        `${rec.recommended} on ${JSON.stringify(needs)}`,
      ).toEqual([]);
      // ⛔ AND THE GLYPH IS NOT MERELY HIDDEN ON THE PICK: wherever a cross
      // does appear, the words beside it say the tier does not offer the thing.
      for (const other of container.querySelectorAll("[data-tier-fit]")) {
        for (const g of other.querySelectorAll("svg")) {
          if (g.getAttribute("aria-label") !== "Does not cover your month") continue;
          expect(g.parentElement?.textContent).toContain("Not on this plan");
        }
      }
      unmount();
    }
  });

  it("⛳ ONE NUMBER FOR WHAT THEIR MONTH USES, THE SAME ON BOTH BEATS", () => {
    /*
     * The plan beat draws their month as a credit bar; the cards beat prints
     * it as a figure. They were two derivations — the bar re-computed its
     * segments from `creditBreakdown` and never carried the extra-boosted-deal
     * charge at all — so the picture and the number could disagree about the
     * same month. `TierFit` carries the split now and both beats read it.
     */
    const needs: PlanNeeds = { posted: 300, edited: 200, boosted: 90, deals: 4 };
    const rec = recommendPlan(needs, FLOW_DEFAULTS);
    const pick = rec.tiers.find((row) => row.tier === rec.recommended)!;
    const { container } = runWith(needs);
    const onPlanBeat = container
      .querySelector("[data-credits-used]")!
      .getAttribute("data-credits-used");
    fireEvent.click(screen.getByRole("button", { name: /See all plans/i }));
    const onCardsBeat = container
      .querySelector("[data-credits-used]")!
      .getAttribute("data-credits-used");
    expect(onPlanBeat).toBe(onCardsBeat);
    expect(onCardsBeat).toBe(String(pick.creditsNeeded));
    // …and the figure the reader actually sees is that number, formatted.
    expect(
      container.querySelector('[data-answer-figure="credits"]')?.textContent,
    ).toContain(formatCredits(pick.creditsNeeded));
    // ⛔ THE SPLIT SUMS TO IT. A bar drawn from parts that do not add up to
    // the printed figure is the defect in a different costume.
    expect(
      pick.creditsForEdits + pick.creditsForBoosted + pick.creditsForDeals,
    ).toBe(pick.creditsNeeded);
  });

  it("⛳ says what the tier's credits DO to their month, instead of crossing it out", () => {
    /*
     * The story upstream is true and the row now tells it: PRO's 90 credits
     * edit 22 of the 75 videos they asked for, and a pack covers the rest.
     * ⛔ `{edits}` is `computePlanVideoDay(...).editedPerMonth` — beat one's
     * own coverage figure — so the two beats cannot quote different counts.
     */
    const needs: PlanNeeds = { posted: 150, edited: 75, boosted: 0, deals: 2 };
    const { container } = runToCards(needs);
    const rec = recommendPlan(needs, FLOW_DEFAULTS);
    for (const tier of ["pro", "max"] as const) {
      const row = rec.tiers.find((r) => r.tier === tier)!;
      const edited = computePlanVideoDay(
        FLOW_DEFAULTS,
        tier,
        planEditingBudget(needs, tier),
      ).editedPerMonth;
      expect(row.editedPerMonth).toBe(edited);
      const note = container.querySelector(
        `[data-tier-fit="${tier}"] [data-credits-note]`,
      )!.textContent!;
      expect(note).toContain(`Edits ${edited} of your ${needs.edited}`);
      // A shortfall is a pack, never a failure glyph.
      expect(row.shortfall).toBeGreaterThan(0);
      expect(note).toContain(`+${row.topUp!.credits} from a pack`);
      expect(note).not.toMatch(/\$/);
    }
    // ⛔ AND LITE, WHICH HAS NO CREDITS AT ALL, SAYS SO IN WORDS RATHER THAN
    // PRINTING "0". A bare zero in a column of real numbers reads as an
    // allowance that ran out, not as a tier that never had one.
    const lite = container.querySelector('[data-tier-fit="lite"]')!.textContent!;
    expect(lite).toContain("Not on this plan");
    expect(
      container.querySelector('[data-tier-fit="lite"] [data-credits-note]'),
    ).toBeNull();
  });

  it("⛳ explains a boosted deal only when it is IN their month", () => {
    /*
     * Owner, 2026-09-04: *"dont overwhelm them, it should be easy to
     * understand and intuitive"*. A visitor who answered "no boosted deals"
     * was shown the whole diagram — six nodes, four brand marks, four credit
     * badges and a total pill — explaining, in detail, a thing that is not in
     * their month. It is one line with the `i` now, and the tooltip still
     * holds the rest.
     */
    const none: PlanNeeds = { posted: 150, edited: 75, boosted: 0, deals: 2 };
    const off = runWith(none);
    expect(
      off.container.querySelector("[data-flow-boosted-diagram]"),
    ).toBeNull();
    const line = off.container.querySelector("[data-flow-boosted]")!.textContent!;
    // The one line still says what it is, what it costs, and that they said no.
    expect(line).toContain(`${recommendPlan(none, FLOW_DEFAULTS).platforms} platforms`);
    expect(line).toContain(
      `${formatCredits(creditBreakdown("PRO").perBoostedVideo)} credits a video`,
    );
    expect(line).toMatch(/asked for none/i);
    // ⛔ The `i` is NOT dropped with the diagram — it is what holds the rest.
    expect(
      off.container.querySelector(
        '[data-flow-boosted] [data-testid="boosted-tip-trigger"]',
      ),
    ).not.toBeNull();
    off.unmount();

    // …and a month that DOES boost keeps the diagram, plus its own figure.
    const some: PlanNeeds = { posted: 1500, edited: 750, boosted: 60, deals: 1 };
    const on = runWith(some);
    const rec = recommendPlan(some, FLOW_DEFAULTS);
    expect(on.container.querySelector("[data-flow-boosted-diagram]")).not.toBeNull();
    const yours = on.container.querySelector("[data-flow-boosted-yours]")!.textContent!;
    expect(yours).toContain(String(some.boosted));
    expect(yours).toContain(formatCredits(rec.boostedCredits));
    expect(rec.boostedCredits).toBeGreaterThan(0);
  });

  it("⛳ a month that spends no credits gets ONE LINE, not a full bar", () => {
    /*
     * Somebody who asked for no editing and no boosting buys neither, so the
     * spend bar drew a single full segment of LEFTOVERS labelled with edits
     * they never asked for: a picture of a budget in use, for a month that
     * uses none.
     *
     * ⚠️ THE TEST IS `creditsNeeded`, NOT two answer fields. A boosted DEAL
     * past the tier's included count also spends, and a condition written on
     * `edited === 0 && boosted === 0` would have missed it.
     */
    const needs: PlanNeeds = { posted: 150, edited: 0, boosted: 0, deals: 1 };
    const rec = recommendPlan(needs, FLOW_DEFAULTS);
    expect(rec.tiers.find((r) => r.tier === rec.recommended)!.creditsNeeded).toBe(0);
    const { container } = runWith(needs);
    const spend = container.querySelector("[data-flow-credit-spend]")!;
    // The two unit-price tiles stay: they are what a credit IS.
    expect(spend.querySelector('[data-credit-tile="edit"]')).not.toBeNull();
    // The bar and every segment are gone.
    expect(spend.querySelectorAll("[data-credit-segment]")).toHaveLength(0);
    expect(container.textContent).toMatch(/Your month uses no credits/i);
  });

  it("names the PRICE of the tier it recommends, and only that tier's", () => {
    const needs: PlanNeeds = { posted: 150, edited: 10, boosted: 15, deals: 2 };
    const { container } = runWith(needs);
    const rec = recommendPlan(needs, FLOW_DEFAULTS);
    expect(container.querySelector("[data-flow-price]")?.textContent).toBe(
      `$${PRICING[rec.recommended].monthly}`,
    );
    // ⛔ AND IT IS NEVER LITE. Owner, 2026-09-04: *"the light plan should never
    // really be recommended ... it should never recommend the light plan."*
    expect(rec.recommended).not.toBe("lite");
    expect(container.querySelector("[data-flow-why]")?.textContent).toBeTruthy();
  });
});

describe("the store carries BOTH halves, and the parent is handed both", () => {
  /**
   * ⛳ `posted` IS WRITTEN DERIVED, NOT AS ANSWERED (2026-09-04). It is no
   * longer a question, so a payload carrying a `posted` that disagrees with
   * the volume answer beside it is a stored contradiction — which is exactly
   * the bug the owner hit: *"initially in the form I said I can make 10 but
   * its saying 5 without ripple? this is a bug"*.
   */
  const derived = (needs: PlanNeeds): PlanNeeds => ({
    ...needs,
    posted: derivePosted(FLOW_DEFAULTS),
  });

  it("writes the plan answers alongside the earnings ones on completion", () => {
    const needs: PlanNeeds = { posted: 90, edited: 30, boosted: 0, deals: 2 };
    render(<EarningsFlow initialNeeds={needs} />);
    expect(window.localStorage.getItem(ANSWERS_KEY)).toBeNull();
    advanceToReveal();
    const saved = readAnswers();
    expect(saved?.needs).toEqual(derived(needs));
    expect(saved?.answers).toEqual(FLOW_DEFAULTS);
  });

  it("hands the parent both halves, so the cards never reach into the flow", () => {
    const onComplete = vi.fn();
    const needs: PlanNeeds = { posted: 90, edited: 30, boosted: 0, deals: 2 };
    render(<EarningsFlow initialNeeds={needs} onComplete={onComplete} />);
    advanceToReveal();
    expect(onComplete).toHaveBeenCalledWith(FLOW_DEFAULTS, derived(needs));
  });

  it("a RELOAD re-derives the same recommendation", () => {
    const needs: PlanNeeds = { posted: 210, edited: 90, boosted: 45, deals: 4 };
    render(<EarningsFlow initialNeeds={needs} />);
    advanceToReveal();
    // The reload: nothing in the module caches, so a fresh read IS the reload.
    const restored = readAnswers()!;
    expect(recommendPlan(restored.needs, restored.answers)).toEqual(
      recommendPlan(needs, FLOW_DEFAULTS),
    );
  });

  it("⛳ THE STORED MONTH FOLLOWS THE VOLUME ANSWER, WHICH IS THE OWNER'S BUG", () => {
    /*
     * Owner, 2026-09-04: *"initially in the form I said I can make 10 but its
     * saying 5 without ripple? this is a bug"*.
     *
     * ⛳ THE REPRODUCTION, AT THE ROOT. The plan half opened on
     * `NEED_DEFAULTS.posted`, which is `FLOW_DEFAULTS.videosPerDay * 30` — 150
     * a month, i.e. FIVE A DAY — and nothing tied it to screen one. A visitor
     * who clicked the 10 chip and then pressed Next through the plan chapter
     * left a form that held both answers at once, and every figure fed by the
     * plan half quoted five.
     *
     * This drives the REAL screen: it clicks the chip, walks the flow, and
     * reads back what was stored and what the recommender then derived.
     */
    render(<EarningsFlow />);
    fireEvent.click(screen.getByRole("radio", { name: /^10$/ }));
    advanceToReveal();
    const saved = readAnswers()!;
    expect(saved.answers.videosPerDay).toBe(10);
    // ⛔ Not 150. One volume, theirs, in both halves of the payload.
    expect(saved.needs.posted).toBe(10 * DAYS_PER_MONTH);
    expect(recommendPlan(saved.needs, saved.answers).needs.posted).toBe(
      10 * DAYS_PER_MONTH,
    );
    // And the beat prints the same volume back at them.
    /*
     * ⬅️ RETARGETED 2026-09-05, AND THE CLAIM IS UNCHANGED. It read
     * `/You make 10 videos a day today/`; the beat's before-figure is MONEY
     * now (owner: *"this should be talking about money not videos"*), so the
     * same "one volume, theirs" property is asserted through the figure that
     * volume produces. ⛔ Ten a day at their own base pay, never a literal:
     * a hard-coded "$7,500" here would pass a beat that quoted five a day at
     * double the base pay.
     */
    expect(
      screen.getByText(
        formatMoney(
          computeEarningsFlow({ ...FLOW_DEFAULTS, videosPerDay: 10 })
            .monthlyBasePay,
        ),
      ),
    ).toBeInTheDocument();
  });
});

describe("⛳ REDUCED MOTION COLLAPSES EVERY MOTION TO INSTANT", () => {
  /*
   * The look stays; the motion budget goes to zero. Asserted on the SOURCE for
   * the CSS half, because jsdom has no cascade and no `@media` evaluation, and
   * a component test that "passes" against a stylesheet jsdom never parsed
   * would be worse than no test.
   */
  const css = stripComments(
    readFileSync(join(process.cwd(), "app/globals.css"), "utf8"),
  );

  it("zeroes the duration token every flow animation is written against", () => {
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toContain("--duration-state: 0ms");
  });

  it("stops the water transition outright, canvas loop included", () => {
    /*
     * ⬅️ WAS "stops the three directions' fields outright" (2026-09-04). The
     * three ambience skins were deleted with the graphs the owner cut, and the
     * water transition replaced them. The RULE is unchanged and is the reason
     * this test exists: a `requestAnimationFrame` loop is not stopped by a 0ms
     * duration, so the moving thing needs a stop of its own.
     */
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    // The CSS half: the ground swaps instead of crossfading, and no compositor
    // layer is retained for motion that will never happen.
    expect(reduced).toContain("[data-flow-ground]");
    expect(reduced).toContain("[data-flow-water]");
    expect(reduced).toContain("will-change: auto !important");
    // ⛔ The deleted skins stay deleted; their cancels are gone with them.
    expect(css).not.toContain("[data-morph-rank]");
    expect(css).not.toContain("view-transition-name");
  });

  it("the CANVAS half reads the media query itself and draws ONE frame", () => {
    // The JS half of the rule above, asserted on the source: jsdom has no 2D
    // context, so the loop cannot be observed by rendering it.
    const water = readFileSync(
      join(process.cwd(), "components/pricing/flow/WaterTransition.tsx"),
      "utf8",
    );
    expect(water).toContain('matchMedia("(prefers-reduced-motion: reduce)")');
    // One frame, then return -- never `requestAnimationFrame` under reduce.
    const branch = water.slice(water.indexOf("if (reduce) {"));
    expect(branch.slice(0, branch.indexOf("}"))).toContain("paint(1)");
    // ⛔ And the loop is bounded: it stops at t = 1, it never re-arms.
    expect(water).not.toContain("setInterval");
    expect(water).toContain("if (t < 1) raf = requestAnimationFrame(tick);");
    // The run itself is refused under reduce BEFORE any layer mounts, in the
    // component that starts it — the canvas branch above is the belt.
    const flow = readFileSync(
      join(process.cwd(), "components/pricing/EarningsFlow.tsx"),
      "utf8",
    );
    const begin = flow.slice(flow.indexOf("function beginWater("));
    expect(begin.slice(0, begin.indexOf("const chosen"))).toContain(
      'matchMedia("(prefers-reduced-motion: reduce)").matches',
    );
  });

  it("renders the reveal's figure at its final value, never counting to it", () => {
    // `CountUp` owns a JS branch because a CSS duration cannot express
    // "do not count".
    const media = vi.fn().mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("matchMedia", media);
    const { container } = render(<EarningsFlow />);
    advanceToReveal();
    // ⬅️ THE COUNTED FIGURE IS `monthlyBasePay` NOW. The one number that moves
    // on the beat is still the one number that moves; which number it is
    // followed the rebuild (the videos jump is the headline, the money is the
    // proof under it).
    const expectedFigure = formatMoney(
      computeEarningsFlow(FLOW_DEFAULTS).monthlyBasePay,
    );
    expect(container.querySelector("[data-reveal-hero]")?.textContent).toBe(
      expectedFigure,
    );
    vi.unstubAllGlobals();
  });
});

describe("⛔ THE MOTION LAYER ANIMATES NOTHING BUT transform AND opacity", () => {
  const css = stripComments(
    readFileSync(join(process.cwd(), "app/globals.css"), "utf8"),
  );

  it("names no layout-triggering property in any flow transition or keyframe", () => {
    /*
     * `width`, `height`, `top`, `left`, `padding` and `margin` in a transition
     * force layout on every frame and are the single most reliable way to turn
     * a designed motion into jank. `filter` is banned from ANIMATION too (a
     * per-frame raster) while remaining legal as a STATIC value — the
     * blur-stack behind the reveal figure is painted once and never moves.
     */
    // ⚠️ ANCHORED ON CODE, NOT ON A COMMENT. The comments are stripped above,
    // so a prose anchor slices from index -1 and silently tests nothing — the
    // `length` assertion below is what caught exactly that.
    const region = css.slice(
      css.indexOf('[data-flow-screen][data-active="true"] {'),
      css.indexOf("@media (prefers-reduced-motion: reduce)"),
    );
    expect(region.length).toBeGreaterThan(2000); // not a vacuous slice

    const animated: string[] = [];
    for (const match of region.matchAll(/(?:transition|animation):[^;]*;/g)) {
      animated.push(match[0]);
    }
    for (const match of region.matchAll(/@keyframes[^{]*\{[\s\S]*?\n  \}/g)) {
      animated.push(match[0]);
    }
    expect(animated.length).toBeGreaterThan(4);
    for (const block of animated) {
      for (const banned of [
        "width",
        "height",
        "top:",
        "left:",
        "padding",
        "margin",
        "filter",
      ]) {
        expect(block, `animates ${banned}: ${block}`).not.toContain(banned);
      }
    }
  });
});

describe("house rules", () => {
  it("uses no banned spinner and no infinite animation", () => {
    const { container } = render(<EarningsFlow />);
    advanceToReveal();
    expect(container.querySelector(".animate-spin")).toBeNull();
    expect(source).not.toContain("animation-iteration-count: infinite");
  });
});

describe("⛳ THE EDIT LEG READS AGAINST WHAT THEY ASKED FOR", () => {
  /*
   * THE DISAGREEMENT (2026-09-05). The hollow half of the edit segment is
   * `coverage.edit`, the share of the edit MINUTES Ripple takes, and it must
   * stay that — the two halves sum to `planMinutes`. The label under it counts
   * VIDEOS against the ones they ASKED to have edited. Two true ratios with
   * different denominators, so a month asking for half its videos edited drew
   * 8.7% hollow under a label reading "22 of 135 edited for you", and the only
   * way to read the picture was to not measure it.
   *
   * The inked remainder is now split at the ask. This pins the ratio the eye
   * actually measures, out of the rendered `flex-grow` values.
   */
  const editParts = () => {
    const { container } = render(
      <TimeSplit
        t={translate}
        legs={[
          { leg: "ideate", minutes: 10 },
          { leg: "film", minutes: 10 },
          { leg: "edit", minutes: 20 },
          { leg: "post", minutes: 10 },
        ]}
        /* Ripple takes a quarter of the edit MINUTES… */
        coverage={{ ideate: 1, film: 0, edit: 0.25, post: 1 }}
        planName="Max"
        todayMinutes={50}
        planMinutes={35}
        /* …because they asked for half their videos edited. So of what they
           asked for, half is covered — and that is what must be measurable. */
        editRequestedShare={0.5}
        editedLabel="10 of 20 edited for you."
      />,
    );
    const grows = Array.from(container.querySelectorAll<HTMLElement>("div[title]"))
      .filter((el) => el.getAttribute("title")?.startsWith("Edit"))
      .map((el) => Number(el.style.flexGrow));
    // Two rows on one scale: the "today" row's edit leg is one undivided part.
    return { today: grows.slice(0, 1), plan: grows.slice(1) };
  };

  it("draws the today row's edit leg whole and the plan row's in three", () => {
    const { today, plan } = editParts();
    expect(today).toEqual([20]);
    expect(plan).toHaveLength(3);
    // ⛔ EVERY MINUTE STILL LANDS WHERE IT DID. The split is a boundary, not a
    // new width: the three parts sum to the leg, and the covered part is still
    // exactly `coverage.edit` of it, which is what `planMinutes` was summed
    // from. This is the assertion that fails if the geometry is ever
    // "corrected" into disagreeing with the total.
    expect(plan[0] + plan[1] + plan[2]).toBeCloseTo(20);
    expect(plan[0]).toBeCloseTo(20 * 0.25);
  });

  it("makes hollow-of-asked equal covered-of-requested", () => {
    const { plan } = editParts();
    const [covered, askedNotCovered] = plan;
    expect(covered / (covered + askedNotCovered)).toBeCloseTo(10 / 20);
  });

  it("leaves a fully covered ask as one hollow segment, tick and all", () => {
    // The 100% case is the one the owner asked about (*"why is editing not
    // covered and chekced off when max campaign allwos auto editing"*), and it
    // must not gain a boundary it has no room for.
    const { container } = render(
      <TimeSplit
        t={translate}
        legs={[{ leg: "edit", minutes: 20 }]}
        coverage={{ ideate: 1, film: 0, edit: 1, post: 1 }}
        planName="Max"
        todayMinutes={20}
        planMinutes={0}
        editRequestedShare={1}
        editedLabel="20 of 20 edited for you."
      />,
    );
    const plan = Array.from(container.querySelectorAll<HTMLElement>("div[title]")).slice(1);
    expect(plan).toHaveLength(1);
    expect(Number(plan[0].style.flexGrow)).toBeCloseTo(20);
  });
});

describe("⛳ THE FIND-IDEAS LEG IS A SHARE, AND THE BAR SAYS WHOSE HALF IS WHOSE", () => {
  /*
   * Owner, 2026-09-05: *"For the pro it probably saves this: instead of, let's
   * say, 10 minutes finding an idea, they could probably only spend 5 minutes.
   * For max bring that number down to 2.5 minutes."*
   *
   * `IDEATION_COVERED_SHARE` is the ruling; this is the picture of it. The
   * segment gets the treatment the edit segment got the round before — the
   * covered share hollow with the tick, the remainder still inked — and its
   * label prints the minutes that are still THEIRS, which is the number he
   * said out loud.
   */
  const bar = (ideateCoverage: number, askedLabel: string | null = null) =>
    render(
      <TimeSplit
        t={translate}
        legs={[
          { leg: "ideate", minutes: 10 },
          { leg: "film", minutes: 10 },
          { leg: "edit", minutes: 20 },
          { leg: "post", minutes: 10 },
        ]}
        coverage={{ ideate: ideateCoverage, film: 0, edit: 0.25, post: 1 }}
        planName="Max"
        todayMinutes={50}
        planMinutes={35}
        editRequestedShare={0.5}
        editedLabel="10 of 20 edited for you."
        askedLabel={askedLabel}
      />,
    ).container;

  const ideateParts = (container: HTMLElement) =>
    Array.from(container.querySelectorAll<HTMLElement>("div[title]"))
      .filter((el) => el.getAttribute("title")?.startsWith("Find ideas"))
      .slice(1) // the today row's leg is one undivided part
      .map((el) => Number(el.style.flexGrow));

  it("draws the plan row's find-ideas leg in two, at the plan's own share", () => {
    for (const [share, hollow] of [
      [0.5, 5],
      [0.75, 7.5],
    ] as const) {
      const parts = ideateParts(bar(share));
      expect(parts, `share ${share}`).toHaveLength(2);
      // ⛔ EVERY MINUTE STILL LANDS WHERE IT DID: the two parts sum to the leg
      // and the hollow one is exactly the covered share of it.
      expect(parts[0] + parts[1]).toBeCloseTo(10);
      expect(parts[0]).toBeCloseTo(hollow);
    }
    // MAX's hollow half is strictly larger than PRO's on the same answers,
    // which is the whole visible claim of the ruling.
    expect(ideateParts(bar(0.75))[0]).toBeGreaterThan(
      ideateParts(bar(0.5))[0],
    );
  });

  it("labels the boundary with the minutes still theirs, halved or quartered", () => {
    expect(
      bar(0.5).querySelector('[data-flow-planmark="ideate"]')?.textContent,
    ).toContain("Find ideas 5 min");
    // ⛔ AND THE HALF SURVIVES. Rounding 2.5 to 2 or 3 would print a number the
    // owner did not say beside a width drawn from the exact one.
    expect(
      bar(0.75).querySelector('[data-flow-planmark="ideate"]')?.textContent,
    ).toContain("Find ideas 2.5 min");
  });

  it("marks nothing where the bar drew no boundary", () => {
    // Nothing covered, and the whole leg covered: at either end there is no
    // split inside the leg, so a label would be pointing at the leg's own edge.
    for (const share of [0, 1]) {
      expect(
        bar(share).querySelector('[data-flow-planmark="ideate"]'),
      ).toBeNull();
    }
  });

  it("names the dashed ask boundary, on its own leader", () => {
    // The polish owed from the round that drew the line: "135 asked", anchored
    // to the boundary the way the four leg labels are anchored to theirs.
    const withLabel = bar(0.75, "135 asked");
    expect(
      withLabel.querySelector('[data-flow-planmark="ask"]')?.textContent,
    ).toBe("135 asked");
    // ⛔ Absent when the caller hands it no label at all — which is the tier
    // that cannot edit (LITE). ⚠️ IT IS NO LONGER "absent when the ask is
    // zero": see the 2026-09-06 ruling block below.
    expect(bar(0.75).querySelector('[data-flow-planmark="ask"]')).toBeNull();
  });

  it("prints the visitor's OWN asked count on the live beat", () => {
    const needs = { posted: 150, edited: 75, boosted: 0, deals: 1 };
    const { container } = render(<EarningsFlow initialNeeds={needs} />);
    advanceToReveal();
    const rec = recommendPlan(needs, FLOW_DEFAULTS);
    const day = computePlanVideoDay(
      FLOW_DEFAULTS,
      rec.recommended,
      planEditingBudget(needs, rec.recommended),
    );
    expect(day.editsRequestedPerMonth).toBeGreaterThan(0);
    expect(
      container.querySelector('[data-flow-planmark="ask"]')?.textContent,
    ).toBe(`${day.editsRequestedPerMonth} asked`);
    // …and the find-ideas mark is their own leg, at the picked tier's share.
    expect(
      container.querySelector('[data-flow-planmark="ideate"]')?.textContent,
    ).toContain(
      `${FLOW_DEFAULTS.minutesPerLeg.ideate * (1 - day.coverage.ideate)} min`,
    );
  });
});

describe("⛳ A TICK MEANS TIME TAKEN IFF — AND THE LEG SAYS WHY IT HAS NONE", () => {
  /*
   * Owner, 2026-09-06, verbatim: *"tick means time taken iff"*, ruling on his
   * own earlier question: *"for the editing block on that section why isnt it
   * checked off, all the eidting is done for you with your videos on max and
   * pro"*.
   *
   * The tick keeps meaning MINUTES THAT REALLY CAME OFF. It is not moved onto
   * "this tier can do this leg", because at the defaults PRO's 90 included
   * credits buy 22 edits and MAX's 190 buy 47 (EDIT = 4 credits) against a 210
   * and 270-video month — 10.5% and 17.4% of the edit leg. Ticking the leg
   * would overstate the saving roughly twelvefold on PRO.
   *
   * ⚠️ WHAT WAS ACTUALLY BROKEN WAS THAT TWO DIFFERENT FACTS DREW THE SAME
   * PICTURE. `NEED_DEFAULTS.edited` is 0, so on the answer set the owner was
   * looking at the edit leg was one solid block with no tick, no dashed rule
   * and no mark — pixel for pixel the FILM leg, the one leg Ripple never
   * takes. "You asked for none" and "your credits cover N of M" were
   * indistinguishable. The ask boundary is now marked at ZERO too, so the leg
   * carries "0 asked" on its own start and the two states are told apart on
   * the picture.
   */
  const zeroAsk = () =>
    render(
      <TimeSplit
        t={translate}
        legs={[
          { leg: "ideate", minutes: 10 },
          { leg: "film", minutes: 10 },
          { leg: "edit", minutes: 15 },
          { leg: "post", minutes: 10 },
        ]}
        coverage={{ ideate: 0.75, film: 0, edit: 0, post: 1 }}
        planName="Max"
        todayMinutes={45}
        planMinutes={28}
        editRequestedShare={0}
        askedLabel="0 asked"
        editedLabel="You asked for no editing, so it stays yours."
      />,
    ).container;

  const editParts = (container: HTMLElement) =>
    Array.from(container.querySelectorAll<HTMLElement>("div[title]"))
      .filter((el) => el.getAttribute("title")?.startsWith("Edit"))
      .slice(1); // the today row's leg is one undivided part

  it("draws NO tick on an edit leg whose minutes did not come off", () => {
    // ⛔ THE RULING ITSELF. Nothing covered means nothing claimed: one part,
    // still inked, and no check anywhere in the leg.
    const parts = editParts(zeroAsk());
    expect(parts).toHaveLength(1);
    expect(parts[0].querySelector("svg")).toBeNull();
  });

  it("marks the ask at the leg's own start when they asked for none", () => {
    // The boundary is at 0% of the edit leg, which is where the mark lands —
    // the same arithmetic that puts "105 asked" partway along it. The edit leg
    // starts after ideate (10) and film (10) of a 45-minute video.
    const mark = zeroAsk().querySelector<HTMLElement>(
      '[data-flow-planmark="ask"]',
    );
    expect(mark?.textContent).toBe("0 asked");
    expect(mark?.style.insetInlineStart).toBe(`${(20 / 45) * 100}%`);
  });

  it("keeps the edit leg's sentence in the bar's own column, above the legend", () => {
    /*
     * ⛳ IT MOVED (2026-09-06). It used to be a full-width `<p>` AFTER the
     * "Ripple does this" legend, so the one line that says WHICH of the two
     * reasons applies sat under a legend about a different mark and read as a
     * footnote. Attached means: inside the plan row's bar column, next to the
     * mark layer, and BEFORE the legend in reading order.
     */
    const container = zeroAsk();
    const label = container.querySelector("[data-flow-edited-label]")!;
    const legend = Array.from(container.querySelectorAll("p")).find((p) =>
      p.textContent?.includes("Ripple does this"),
    )!;
    expect(label.parentElement?.querySelector("[data-flow-planmarks]")).not
      .toBeNull();
    expect(
      label.compareDocumentPosition(legend) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("tells the two reasons apart on the LIVE beat, at the real defaults", () => {
    /*
     * The end-to-end claim, in the visitor's own numbers rather than fixtures:
     * asking for none and asking for half must not render the same edit leg.
     */
    const none = render(
      <EarningsFlow
        initialNeeds={{ posted: 150, edited: 0, boosted: 0, deals: 2 }}
      />,
    );
    advanceToReveal();
    expect(
      none.container.querySelector('[data-flow-planmark="ask"]')?.textContent,
    ).toBe("0 asked");
    expect(
      none.container.querySelector("[data-flow-edited-label]")?.textContent,
    ).toContain("You asked for no editing");
    // ⛔ AND STILL NO TICK: nothing came off, so nothing is claimed.
    expect(editParts(none.container as HTMLElement)).toHaveLength(1);
    none.unmount();

    const some = render(
      <EarningsFlow
        initialNeeds={{ posted: 150, edited: 75, boosted: 0, deals: 2 }}
      />,
    );
    advanceToReveal();
    const rec = recommendPlan(
      { posted: 150, edited: 75, boosted: 0, deals: 2 },
      FLOW_DEFAULTS,
    );
    const day = computePlanVideoDay(
      FLOW_DEFAULTS,
      rec.recommended,
      planEditingBudget(
        { posted: 150, edited: 75, boosted: 0, deals: 2 },
        rec.recommended,
      ),
    );
    // A real partial share, drawn as a real part with the tick on it.
    expect(day.editCoverage).toBeGreaterThan(0);
    expect(day.editCoverage).toBeLessThan(1);
    const parts = editParts(some.container as HTMLElement);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts[0].querySelector("svg")).not.toBeNull();
    expect(
      some.container.querySelector('[data-flow-planmark="ask"]')?.textContent,
    ).toBe(`${day.editsRequestedPerMonth} asked`);
  });
});
