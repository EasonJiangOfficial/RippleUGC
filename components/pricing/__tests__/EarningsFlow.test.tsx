// @vitest-environment jsdom
/**
 * THE FLOW COMPONENT — it is a flow, it leaks no price, and its reveal agrees
 * with the module.
 *
 * The load-bearing test here is "no price before the reveal". It is the
 * owner's explicit requirement (*"I don't want you to reveal the price. The
 * price should come after the flow"*) and the easiest one to regress: one
 * helpful "Pro starts at $149" added to a step's hint would undo it silently.
 * So it is asserted on the RENDERED TEXT of every pre-reveal step, not on a
 * source grep.
 */
import { render, screen, fireEvent, within } from "@testing-library/react";
import { describe, it, expect } from "vitest";

import { EarningsFlow } from "@/components/pricing/EarningsFlow";
import {
  FLOW_DEFAULTS,
  computeEarningsFlow,
  formatHours,
  formatMoney,
} from "@/lib/landing/earnings-flow";
import { PRICING, MONTHLY_LIST_PRICE } from "@/lib/pricing-display";

/** Walk from step 0 to the reveal by clicking the forward control each time. */
function advanceToReveal() {
  // 3 question steps -> the reveal.
  for (let i = 0; i < 3; i++) {
    fireEvent.click(screen.getByRole("button", { name: /Next|See what/i }));
  }
}

describe("it opens pre-filled on the owner's defaults", () => {
  it("needs zero typing: 5 / $25 / 15 / 10 / 10 / 10 are already in the fields", () => {
    render(<EarningsFlow />);

    expect(screen.getByLabelText("Videos per day")).toHaveValue(5);

    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    expect(screen.getByLabelText("Base pay per video")).toHaveValue(25);

    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    expect(screen.getByLabelText("Editing it")).toHaveValue(15);
    expect(screen.getByLabelText("Filming it")).toHaveValue(10);
    expect(screen.getByLabelText("Posting it")).toHaveValue(10);
    expect(screen.getByLabelText("Ideating it")).toHaveValue(10);
  });

  it("reads as a flow: progress, one question at a time, Back disabled at the start", () => {
    const { container } = render(<EarningsFlow />);

    expect(screen.getByText("Step 1 of 4")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Back/i })).toBeDisabled();
    // One question on screen, not a dense form of six.
    expect(container.querySelectorAll("input")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    expect(screen.getByText("Step 2 of 4")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Back/i })).toBeEnabled();
  });

  it("keeps answers when you step backwards", () => {
    render(<EarningsFlow />);
    fireEvent.change(screen.getByLabelText("Videos per day"), {
      target: { value: "9" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    fireEvent.click(screen.getByRole("button", { name: /Back/i }));
    expect(screen.getByLabelText("Videos per day")).toHaveValue(9);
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

  it("renders none of them on any question step", () => {
    const { container } = render(<EarningsFlow />);

    for (let step = 0; step < 3; step++) {
      const text = container.textContent ?? "";
      expect(text.length).toBeGreaterThan(20); // not vacuous
      for (const pattern of FORBIDDEN) {
        expect(
          pattern.test(text),
          `step ${step + 1} leaked ${pattern} in: ${text}`,
        ).toBe(false);
      }
      fireEvent.click(screen.getByRole("button", { name: /Next|See what/i }));
    }
  });

  it("the only dollar figure before the reveal is the visitor's OWN base pay", () => {
    const { container } = render(<EarningsFlow />);
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    const text = container.textContent ?? "";
    expect(text).toContain("$");
    expect(text).toMatch(/base pay per video/i);
    // ...and it is an input the visitor controls, not a quoted figure.
    expect(screen.getByLabelText("Base pay per video")).toHaveValue(
      FLOW_DEFAULTS.basePayPerVideo,
    );
  });
});

describe("the reveal", () => {
  const expected = computeEarningsFlow(FLOW_DEFAULTS);

  it("prints exactly what the module computes at the defaults", () => {
    const { container } = render(<EarningsFlow />);
    advanceToReveal();

    expect(screen.getByText("Step 4 of 4")).toBeInTheDocument();
    const text = container.textContent ?? "";

    // $3,750 today, 112.5 hrs of work, 87.5 back, 116 more videos, $6,650 all in.
    expect(text).toContain(formatMoney(expected.monthlyBasePay));
    expect(text).toContain(formatHours(expected.hoursPerMonthToday));
    expect(text).toContain(formatHours(expected.hoursSavedPerMonth));
    expect(text).toContain(formatHours(expected.hoursPerMonthWithRipple));
    expect(text).toContain(String(expected.extraVideosPerMonth));
    expect(text).toContain(formatMoney(expected.totalMonthlyEarnings));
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
    // The demand caveat — the honest limit on "more videos you could make".
    expect(text).toMatch(/still need the campaigns/i);
  });

  it("tracks a changed answer through to the reveal", () => {
    const { container } = render(<EarningsFlow />);
    fireEvent.change(screen.getByLabelText("Videos per day"), {
      target: { value: "10" },
    });
    advanceToReveal();
    const doubled = computeEarningsFlow({
      ...FLOW_DEFAULTS,
      videosPerDay: 10,
    });
    expect(container.textContent).toContain(
      formatMoney(doubled.monthlyBasePay),
    );
    expect(doubled.monthlyBasePay).toBe(7_500);
  });

  it("still shows no plan price at the reveal — pricing lives on the page below", () => {
    const { container } = render(<EarningsFlow />);
    advanceToReveal();
    const text = container.textContent ?? "";
    for (const p of Object.values(MONTHLY_LIST_PRICE)) {
      expect(text).not.toContain(`$${p}`);
    }
    expect(text).not.toMatch(/\bcredits?\b/i);
  });

  it("starts over back at step 1 on the defaults", () => {
    render(<EarningsFlow />);
    fireEvent.change(screen.getByLabelText("Videos per day"), {
      target: { value: "12" },
    });
    advanceToReveal();
    fireEvent.click(screen.getByRole("button", { name: /Start over/i }));
    expect(screen.getByText("Step 1 of 4")).toBeInTheDocument();
    expect(screen.getByLabelText("Videos per day")).toHaveValue(
      FLOW_DEFAULTS.videosPerDay,
    );
  });
});

describe("house rules", () => {
  it("uses no banned spinner", () => {
    const { container } = render(<EarningsFlow />);
    advanceToReveal();
    expect(container.querySelector(".animate-spin")).toBeNull();
  });

  it("marks up the progress rail for assistive tech without duplicating it", () => {
    const { container } = render(<EarningsFlow />);
    const rail = container.querySelector('[aria-hidden="true"]');
    expect(rail).not.toBeNull();
    expect(
      within(container).getByText("Step 1 of 4"),
    ).toHaveAttribute("aria-live", "polite");
  });
});
