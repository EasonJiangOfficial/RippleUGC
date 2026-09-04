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
  TOTAL_SCREENS,
  defaultFor,
} from "@/components/pricing/flow/screens";
import {
  NEED_DEFAULTS,
  recommendPlan,
  type PlanNeeds,
} from "@/components/pricing/flow/recommend";
import { ANSWERS_KEY, readAnswers } from "@/components/pricing/flow/storage";
import {
  FLOW_DEFAULTS,
  WARMUP_MINUTES_PER_ACCOUNT,
  computeEarningsFlow,
  computePersonalizedPlanProjection,
  formatHours,
  formatMoney,
} from "@/lib/landing/earnings-flow";
import { PLAN_LIMITS } from "@/lib/plan-features";
import { PRICING, MONTHLY_LIST_PRICE } from "@/lib/pricing-display";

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

/** Click Next until the reveal. Six question screens, then the result. */
function advanceToReveal() {
  for (let i = 0; i < FLOW_SCREENS.length; i++) {
    fireEvent.click(screen.getByRole("button", { name: /Next|See what/i }));
  }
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
  it("has ten question screens plus the reveal", () => {
    expect(FLOW_SCREENS).toHaveLength(10);
    expect(TOTAL_SCREENS).toBe(11);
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

  it("⛳ THE PLAN CHAPTER IS FOUR QUESTIONS, one per thing Ripple can do", () => {
    const plan = FLOW_SCREENS.filter((s) => s.inPlanChapter);
    expect(plan.map((s) => s.id)).toEqual([
      "posted",
      "edited",
      "boosted",
      "deals",
    ]);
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
      `Question 1 of ${TOTAL_SCREENS}: How many videos do you make in a day?`,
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
    expect(seen[6]).toContain("posted for you");
    expect(seen[7]).toContain("edited for you");
    expect(seen[8]).toContain("warmed up and posted for you");
    expect(seen[9]).toContain("UGC deals");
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

  it("selecting a chip does NOT auto-advance", () => {
    // Auto-advance on selection is a screen-reader trap and steals the
    // visitor's chance to change their mind.
    const { container } = render(<EarningsFlow />);
    fireEvent.click(within(container).getByText("10"));
    expect(activeQuestion(container)).toContain(
      "How many videos do you make in a day?",
    );
  });

  it("Back is disabled at the start, and keeps answers when you step backwards", () => {
    const { container } = render(<EarningsFlow />);
    expect(screen.getByRole("button", { name: /Back/i })).toBeDisabled();
    fireEvent.click(within(container).getByText("10"));
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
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
    const { container } = render(<EarningsFlow />);
    advanceToReveal();
    const text = container.textContent ?? "";

    // $3,750 today, 112.5 hrs of work, 87.5 back, 116 more videos.
    expect(text).toContain(formatMoney(expected.monthlyBasePay));
    expect(text).toContain(formatHours(expected.hoursPerMonthToday));
    expect(text).toContain(formatHours(expected.hoursSavedPerMonth));
    expect(text).toContain(String(expected.extraVideosPerMonth));
  });

  it("LEADS WITH THE WITH-RIPPLE FIGURE, and names the plan it belongs to", () => {
    /*
     * Owner, 2026-09-01: *"the big number should be what they make with ripple
     * then theres a comparison number number thats next to it for wihtout
     * ripple"*. Before this the hero was `monthlyBasePay` — what the reader
     * already earns WITHOUT the product — so the largest thing on the screen
     * argued against the sale.
     *
     * ⚠️ THE QUALIFIER IS THE ASSERTION THAT MATTERS. The reveal renders
     * before a plan is chosen, so the hero is PRO's total and the screen has
     * to say so; an unqualified figure beside the before-figure promises every
     * visitor a number only PRO delivers. This test fails if the plan name is
     * ever dropped from the eyebrow.
     */
    const { container } = render(<EarningsFlow />);
    advanceToReveal();
    const text = container.textContent ?? "";
    const pro = computePersonalizedPlanProjection(FLOW_DEFAULTS, "pro");

    // $6,650 at the defaults — and it is bigger than what they earn today.
    expect(text).toContain(formatMoney(pro.totalMonthlyEarnings));
    expect(text).toMatch(/with Ripple, on Pro/i);
    expect(pro.totalMonthlyEarnings).toBeGreaterThan(expected.monthlyBasePay);

    // The before-figure survives, still labelled as the before, and it still
    // carries the derivation that makes it credible. ⛔ Neither may vanish:
    // without them the hero is an unsupported claim.
    const before = container.querySelector("[data-reveal-before]");
    expect(before).not.toBeNull();
    expect(before?.textContent).toContain(formatMoney(expected.monthlyBasePay));
    expect(before?.textContent).toMatch(/before Ripple/i);
    expect(before?.textContent).toContain(
      formatHours(expected.hoursPerMonthToday),
    );

    // The delta is the argument, so it is on screen rather than left as
    // subtraction for the reader.
    expect(text).toContain(`+${formatMoney(pro.extraMonthlyEarnings)}`);

    // ⛔ STILL PRICE-FREE. Naming a tier is not naming its cost.
    for (const p of Object.values(MONTHLY_LIST_PRICE)) {
      expect(text).not.toContain(`$${p}`);
    }
  });

  it("names the automated legs so the number is traceable", () => {
    render(<EarningsFlow />);
    advanceToReveal();
    for (const label of [
      "Auto-editing",
      "Auto-posting",
      "Auto-warm-up",
      "Ideation",
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });

  it("says filming is still yours, and prices warm-up PER ACCOUNT", () => {
    /*
     * ⬅️ INVERTED 2026-09-01, on the owner's own figure. This used to assert
     * the reveal says warm-up "saves you no time because nobody was doing it
     * by hand". Owner, verbatim: *"warmup is like 10 mins per account that itd
     * usually take"* — so that sentence is now false and the assertion that
     * pinned it would have kept it true.
     *
     * ⚠️ THE UNIT IS THE POINT. Warm-up is spent per ACCOUNT and the other
     * three capabilities are per VIDEO, so the chip must say which; a bare
     * "−10 min" beside "−15 min" of editing would read as a fifth per-video
     * saving and inflate the claim. `WARMUP_MINUTES_PER_ACCOUNT` is
     * interpolated, never typed, so the copy follows the constant.
     */
    const { container } = render(<EarningsFlow />);
    advanceToReveal();
    const text = container.textContent ?? "";
    expect(text).toMatch(/Filming stays yours/i);
    expect(text).not.toMatch(/warm-up saves you no time/i);
    expect(text).toContain(`−${WARMUP_MINUTES_PER_ACCOUNT} min / account`);
    expect(text).toMatch(
      new RegExp(`about ${WARMUP_MINUTES_PER_ACCOUNT} minutes`, "i"),
    );
  });

  it("LISTS PRO AND MAX as savings, still names no price", () => {
    /*
     * ⬅️ REWRITTEN 2026-09-01. It used to pin ONE computed plan and a
     * loss-framed sentence ("On Pro, that's $2,900 a month you're leaving on
     * the table"). Owner, two instructions on that line: *"list pro and max"*
     * and *"savings"*.
     *
     * The properties it protected are all still here and are STRICTER now:
     * every uplift figure is still labelled with the tier that delivers it
     * (an unlabelled uplift is a Pro number shown to everyone), and naming a
     * tier is still not naming its cost.
     */
    const { container } = render(<EarningsFlow />);
    advanceToReveal();
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/leaving on the table/i);
    expect(text).toContain("What each plan saves you");
    // BOTH tiers, each beside its own figure.
    expect(container.querySelector('[data-savings-plan="pro"]')).not.toBeNull();
    expect(container.querySelector('[data-savings-plan="max"]')).not.toBeNull();
    for (const plan of ["pro", "max"] as const) {
      const row = container.querySelector(`[data-savings-plan="${plan}"]`);
      expect(row?.textContent).toMatch(/hours saved a month, worth \$/);
    }
    // ⛔ STILL PRICE-FREE. This is the assertion the old test existed for and
    // it is unchanged.
    for (const p of Object.values(MONTHLY_LIST_PRICE)) {
      expect(text).not.toContain(`$${p}`);
    }
    /*
     * ⬅️ THE "credits" BAN NARROWED TO THE QUESTION SCREENS (2026-09-03), and
     * only because the owner moved the requirement: *"They saw how many
     * credits they need, how many campaigns they need."* Saying so is now the
     * reveal's job.
     *
     * ⛔ WHAT DID NOT CHANGE. The ban is UNTOUCHED on every pre-reveal screen
     * (see "NO PRICE, PLAN NAME OR PLAN COST BEFORE THE REVEAL" above, which
     * still lists /credits?/ among the forbidden patterns and asserts it on
     * rendered text). And the reveal is still PRICE-free: the subscription
     * prices above, and the top-up below, are both asserted absent. A credit
     * ALLOWANCE is not a price, and there is no dollar amount attached to it —
     * a pack's price lives in Stripe and is not available on this surface at
     * all (lib/credits/packs.ts).
     */
    expect(text).not.toMatch(/\$\s?\d+\s*(?:\/\s?mo|per month|a month, billed)/i);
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
     * This test is what stops a later "fix" from inventing a gap.
     */
    const { container } = render(<EarningsFlow />);
    advanceToReveal();
    const text = container.textContent ?? "";
    expect(text).toContain(
      `more than ${PLAN_LIMITS.pro.postsPerDay} a day`,
    );
    // The warm-up minutes are the ONE honest per-tier difference, and they are
    // derived from the boosted rail rather than asserted.
    const pro = container.querySelector('[data-savings-plan="pro"]');
    const max = container.querySelector('[data-savings-plan="max"]');
    expect(pro?.textContent).not.toBe(max?.textContent);
  });

  it("withholds the HOURS CLAIM when the answers describe an impossible day", () => {
    // 50 videos a day at 45 minutes each is a 37.5-hour day. The money is
    // still computed and shown; only the claim about their hours is withheld,
    // and nothing they typed is rewritten.
    const { container } = render(
      <EarningsFlow
        initialAnswers={{ ...FLOW_DEFAULTS, videosPerDay: 50 }}
      />,
    );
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

  it("the only scrollIntoView calls are inside a click or key handler the visitor fired", () => {
    // Two anchors, one shared handler, plus Escape. Three call sites, all of
    // them a deliberate act by the visitor.
    const calls = source.match(/scrollIntoView/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.length).toBeLessThanOrEqual(3);
    // …and it REPLACES rather than pushes: leaving the questions is not a
    // history entry, so Back still leaves the page.
    expect(source).toContain("history.replaceState");
    expect(source).not.toContain("history.pushState");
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

describe("⛳ THE RECOMMENDATION ON THE REVEAL", () => {
  /** Answer the ten screens, overriding the four plan sliders on the way. */
  function runWith(needs: PlanNeeds) {
    const utils = render(<EarningsFlow initialNeeds={needs} />);
    advanceToReveal();
    return utils;
  }

  it("names a tier, and it is the one the pure function picks", () => {
    const needs: PlanNeeds = { posted: 150, edited: 60, boosted: 30, deals: 4 };
    const { container } = runWith(needs);
    const expected = recommendPlan(needs);
    const block = container.querySelector("[data-flow-recommendation]");
    expect(block).not.toBeNull();
    expect(
      container.querySelector("[data-flow-pick]")?.textContent?.toLowerCase(),
    ).toContain(expected.recommended);
    // ⛔ AND IT IS MARKED ON THE COLUMN TOO, so the verdict and the table
    // cannot disagree about which tier is being recommended.
    expect(
      container
        .querySelector(`[data-tier-fit="${expected.recommended}"]`)
        ?.getAttribute("data-recommended"),
    ).toBe("true");
  });

  it("SHOWS THE WORKING — the month restated, and every tier against it", () => {
    // A bare verdict is an assertion the reader has to take on faith. The
    // point of this screen is that Pro-over-Lite is CHECKABLE.
    const needs: PlanNeeds = { posted: 150, edited: 60, boosted: 30, deals: 4 };
    const { container } = runWith(needs);
    const rec = recommendPlan(needs);
    const text = container.querySelector("[data-flow-recommendation]")!
      .textContent!;
    expect(text).toContain(String(rec.needs.posted));
    expect(text).toContain(String(rec.postsPerDay));
    expect(text).toContain(String(rec.needs.deals));
    const pick = rec.tiers.find((row) => row.tier === rec.recommended)!;
    expect(text).toContain(String(pick.creditsNeeded));
    // One column per sold tier, not just the winner.
    expect(container.querySelectorAll("[data-tier-fit]")).toHaveLength(
      rec.tiers.length,
    );
  });

  it("offers the top-up pack when the tier's included credits fall short", () => {
    const needs: PlanNeeds = { posted: 300, edited: 300, boosted: 120, deals: 3 };
    const rec = recommendPlan(needs);
    expect(rec.shortfall).toBeGreaterThan(0);
    const { container } = runWith(needs);
    const text = container.querySelector("[data-flow-recommendation]")!
      .textContent!;
    expect(text).toContain(rec.topUp!.name);
    expect(text).toContain(String(rec.topUp!.credits));
    // ⛔ NAMED BY SIZE, NEVER BY PRICE. `CreditPack` deliberately carries no
    // amount; Stripe is the only place a pack price lives.
    expect(text).not.toMatch(/\$\d/);
  });

  it("says nothing at all when the visitor described no work", () => {
    // "We recommend Lite" to somebody who asked for nothing is noise, and it
    // is also a recommendation made from an absence of information.
    const { container } = runWith({ posted: 0, edited: 0, boosted: 0, deals: 0 });
    expect(container.querySelector("[data-flow-recommendation]")).toBeNull();
  });

  it("keeps the earnings hero ABOVE it — the owner-approved figure still leads", () => {
    const { container } = runWith(NEED_DEFAULTS);
    const html = container.innerHTML;
    expect(html.indexOf("data-reveal-hero")).toBeGreaterThan(-1);
    expect(html.indexOf("data-reveal-hero")).toBeLessThan(
      html.indexOf("data-flow-recommendation"),
    );
  });
});

describe("the store carries BOTH halves, and the parent is handed both", () => {
  it("writes the plan answers alongside the earnings ones on completion", () => {
    const needs: PlanNeeds = { posted: 90, edited: 30, boosted: 0, deals: 2 };
    render(<EarningsFlow initialNeeds={needs} />);
    expect(window.localStorage.getItem(ANSWERS_KEY)).toBeNull();
    advanceToReveal();
    const saved = readAnswers();
    expect(saved?.needs).toEqual(needs);
    expect(saved?.answers).toEqual(FLOW_DEFAULTS);
  });

  it("hands the parent both halves, so the cards never reach into the flow", () => {
    const onComplete = vi.fn();
    const needs: PlanNeeds = { posted: 90, edited: 30, boosted: 0, deals: 2 };
    render(<EarningsFlow initialNeeds={needs} onComplete={onComplete} />);
    advanceToReveal();
    expect(onComplete).toHaveBeenCalledWith(FLOW_DEFAULTS, needs);
  });

  it("a RELOAD re-derives the same recommendation", () => {
    const needs: PlanNeeds = { posted: 210, edited: 90, boosted: 45, deals: 4 };
    render(<EarningsFlow initialNeeds={needs} />);
    advanceToReveal();
    // The reload: nothing in the module caches, so a fresh read IS the reload.
    const restored = readAnswers()!;
    expect(recommendPlan(restored.needs)).toEqual(recommendPlan(needs));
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
    const expected = formatMoney(
      computePersonalizedPlanProjection(FLOW_DEFAULTS, "pro")
        .totalMonthlyEarnings,
    );
    expect(container.querySelector("[data-reveal-hero]")?.textContent).toBe(
      expected,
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
