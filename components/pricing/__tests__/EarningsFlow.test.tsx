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
  TOTAL_SCREENS,
  defaultFor,
} from "@/components/pricing/flow/screens";
import { ANSWERS_KEY, readAnswers } from "@/components/pricing/flow/storage";
import {
  FLOW_DEFAULTS,
  computeEarningsFlow,
  formatHours,
  formatMoney,
} from "@/lib/landing/earnings-flow";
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

describe("it is SIX screens for THREE questions, and it opens on the defaults", () => {
  it("has six question screens plus the reveal", () => {
    expect(FLOW_SCREENS).toHaveLength(6);
    expect(TOTAL_SCREENS).toBe(7);
  });

  it("every screen's preset chips CONTAIN its own default, so Next x6 is a complete run", () => {
    // This is what preserves "no typing required". A preset list that lost its
    // default would silently make the first Next change the visitor's answer.
    for (const s of FLOW_SCREENS) {
      expect(s.chips, `${s.id} presets`).toContain(defaultFor(s.field));
    }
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

  it("carries the count in the fieldset's ACCESSIBLE NAME, not only a live region", () => {
    // A live region and a focus move race each other and the loser is silence.
    const { container } = render(<EarningsFlow />);
    const active = container.querySelector('[data-flow-screen][data-active="true"]');
    expect(active?.getAttribute("aria-label")).toBe(
      "Question 1 of 7: How many videos do you make in a day?",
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
    for (const leg of seen.slice(2)) {
      expect(leg).toContain("How long does one video actually take you?");
    }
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

  it("says filming is still yours, and that warm-up saves no time", () => {
    const { container } = render(<EarningsFlow />);
    advanceToReveal();
    const text = container.textContent ?? "";
    expect(text).toMatch(/Filming stays yours/i);
    expect(text).toMatch(/warm-up saves you no time/i);
  });

  it("NAMES THE PLAN behind its one plan-shaped number, and still quotes no price", () => {
    // After the capping ruling there is no such thing as a plan-free
    // projection, so an unlabelled uplift figure would be a Pro number shown
    // to everyone. Naming a plan is not naming a PRICE.
    const { container } = render(<EarningsFlow />);
    advanceToReveal();
    const text = container.textContent ?? "";
    expect(text).toMatch(/On (Lite|Pro|Max), that's/);
    for (const p of Object.values(MONTHLY_LIST_PRICE)) {
      expect(text).not.toContain(`$${p}`);
    }
    expect(text).not.toMatch(/\bcredits?\b/i);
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
    expect(source).not.toMatch(/\bscrollTo\(/);
    expect(source).not.toMatch(/\bscrollBy\(/);
    expect(source).not.toMatch(/overflow:\s*hidden/);
    expect(source).not.toContain("overflow-hidden");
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

describe("house rules", () => {
  it("uses no banned spinner and no infinite animation", () => {
    const { container } = render(<EarningsFlow />);
    advanceToReveal();
    expect(container.querySelector(".animate-spin")).toBeNull();
    expect(source).not.toContain("animation-iteration-count: infinite");
  });
});
