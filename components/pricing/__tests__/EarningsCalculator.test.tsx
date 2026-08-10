// @vitest-environment jsdom
/**
 * EarningsCalculator — behaviour, not source shape.
 *
 * The static guard (app/__tests__/landing-earnings-calculator-leads-pricing.test.ts)
 * proves the component is in the right PLACE and has the right SHAPE. It cannot
 * prove the thing actually renders a number, so this does:
 *
 *   · zero typing — a believable figure is on screen at first paint;
 *   · the assumption is rendered NEXT TO that figure, not hidden;
 *   · moving either control moves the number, in the direction a visitor
 *     expects, and to the value the pay engine would produce;
 *   · reset returns to the opening state.
 */
import { describe, it, expect } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";

import { EarningsCalculator } from "@/components/pricing/EarningsCalculator";
import {
  DEFAULT_CPM_RATE,
  DEFAULT_MONTHLY_VIEWS,
  MAX_CPM_RATE,
  MAX_MONTHLY_VIEWS,
  MIN_CPM_RATE,
  computeLandingEarnings,
  formatEarnings,
} from "@/lib/landing/earnings-calculator";

const viewsSlider = () =>
  screen.getByLabelText("Your monthly views") as HTMLInputElement;
const rateSlider = () =>
  screen.getByLabelText(/^Campaign rate per/) as HTMLInputElement;

/** The headline figure, read off the DOM rather than off a test literal. */
function headline(): string {
  const region = screen.getByRole("region", {
    name: /Creators are paid per/i,
  });
  const el = within(region)
    .getAllByText(/^\$[\d,]+$/)
    .at(0);
  return el?.textContent ?? "";
}

describe("zero typing", () => {
  it("shows a real monthly figure on first paint, with no interaction", () => {
    render(<EarningsCalculator />);
    const expected = formatEarnings(
      computeLandingEarnings({
        monthlyViews: DEFAULT_MONTHLY_VIEWS,
        cpmRate: DEFAULT_CPM_RATE,
      }).monthlyDollars,
    );
    expect(expected).toBe("$100");
    expect(headline()).toBe(expected);
  });

  it("opens both controls on the documented defaults", () => {
    render(<EarningsCalculator />);
    expect(viewsSlider().value).toBe(String(DEFAULT_MONTHLY_VIEWS));
    expect(Number(rateSlider().value)).toBe(DEFAULT_CPM_RATE);
  });

  it("renders the annual projection alongside the monthly one", () => {
    render(<EarningsCalculator />);
    expect(screen.getByText("$1,200")).toBeTruthy();
    expect(screen.getByText(/over 12 months at this pace/i)).toBeTruthy();
  });
});

describe("the assumption sits next to the number", () => {
  it("prints the exact arithmetic IN THE SAME PANEL as the figure", () => {
    render(<EarningsCalculator />);
    // "100,000 views × $1.00 per 1,000" — the whole calculation, on one line,
    // inside the region that holds the headline. Scoped with `within` rather
    // than a bare screen query BECAUSE a bare query matches twice: the rate
    // also appears in the disclosure under the slider. Two mentions is the
    // intended design (readout + explanation), so the assertion has to name
    // WHICH one it means — the one next to the number.
    const region = screen.getByRole("region", {
      name: /Creators are paid per/i,
    });
    const readout = within(region).getByText(/100,000 views/);
    expect(readout.textContent).toMatch(/100,000 views/);
    expect(readout.textContent).toMatch(/\$1\.00 per/);
    expect(readout.textContent).toMatch(/1,000/);

    // …and the same rate is restated under the control that sets it.
    expect(screen.getAllByText(/\$1\.00 per/).length).toBeGreaterThanOrEqual(2);
  });

  it("says out loud that campaigns set their own rate", () => {
    render(<EarningsCalculator />);
    // The one sentence that stops a visitor leaving with "RippleUGC pays $1
    // per 1,000 views" in their head.
    expect(screen.getByText(/Campaigns set their own rate/i)).toBeTruthy();
  });

  it("says the views are the visitor's, not our estimate", () => {
    render(<EarningsCalculator />);
    expect(screen.getByText(/Your views, not our estimate/i)).toBeTruthy();
  });

  it("names the deal terms the model leaves out", () => {
    render(<EarningsCalculator />);
    expect(
      screen.getByText(/no cap, no minimum views, no rate tiers/i),
    ).toBeTruthy();
    expect(screen.getByText(/Nothing here is guaranteed work/i)).toBeTruthy();
  });
});

describe("the default sits VISIBLY inside the track, not pinned to the stop", () => {
  /**
   * Found by looking at the rendered control, not by reasoning about it. With
   * MAX_MONTHLY_VIEWS at 5,000,000 the 100,000 default rendered at 2% of the
   * track: the thumb was flush against the left stop, so the opening value
   * read as a MINIMUM rather than as a starting point, and every believable
   * creator figure was crammed into the first fiftieth of the travel.
   *
   * "Strictly inside the range" (which the maths tests already assert) was
   * true the whole time and did not catch it. Position as a FRACTION does.
   */
  it("the views thumb opens at >= 8% and <= 60% of its travel", () => {
    render(<EarningsCalculator />);
    const el = viewsSlider();
    const pos =
      (Number(el.value) - Number(el.min)) /
      (Number(el.max) - Number(el.min));
    expect(pos).toBeGreaterThanOrEqual(0.08);
    expect(pos).toBeLessThanOrEqual(0.6);
  });

  it("the rate thumb opens at >= 8% and <= 60% of its travel", () => {
    render(<EarningsCalculator />);
    const el = rateSlider();
    const pos =
      (Number(el.value) - Number(el.min)) /
      (Number(el.max) - Number(el.min));
    expect(pos).toBeGreaterThanOrEqual(0.08);
    expect(pos).toBeLessThanOrEqual(0.6);
  });

  it("both controls have enough steps to be draggable on a phone", () => {
    render(<EarningsCalculator />);
    for (const el of [viewsSlider(), rateSlider()]) {
      const steps =
        (Number(el.max) - Number(el.min)) / Number(el.step || 1);
      expect(steps).toBeGreaterThanOrEqual(19);
      // …and not so many that one pixel of travel is several steps.
      expect(steps).toBeLessThanOrEqual(1000);
    }
  });

  it("exposes MIN as a real floor rather than a negative-capable input", () => {
    render(<EarningsCalculator />);
    expect(Number(viewsSlider().min)).toBe(0);
    expect(Number(rateSlider().min)).toBe(MIN_CPM_RATE);
  });
});

describe("adjusting it", () => {
  it("more views -> a bigger number, matching the maths module exactly", () => {
    render(<EarningsCalculator />);
    fireEvent.change(viewsSlider(), { target: { value: "1000000" } });
    const expected = formatEarnings(
      computeLandingEarnings({ monthlyViews: 1_000_000, cpmRate: DEFAULT_CPM_RATE })
        .monthlyDollars,
    );
    expect(expected).toBe("$1,000");
    expect(headline()).toBe(expected);
  });

  it("a higher rate -> a bigger number", () => {
    render(<EarningsCalculator />);
    fireEvent.change(rateSlider(), { target: { value: "3" } });
    expect(headline()).toBe("$300");
  });

  it("both together compose", () => {
    render(<EarningsCalculator />);
    fireEvent.change(viewsSlider(), { target: { value: "1000000" } });
    fireEvent.change(rateSlider(), { target: { value: "2.5" } });
    // 1,000,000 / 1,000 x $2.50 = $2,500
    expect(headline()).toBe("$2,500");
    expect(screen.getAllByText(/1M views/).length).toBeGreaterThan(0);
  });

  it("clamps a value past the slider ceiling instead of accepting it", () => {
    // The control's max is a real bound: a range input clamps, so the number
    // must follow the clamped value rather than the requested one. This is
    // what caught the ceiling change when MAX_MONTHLY_VIEWS came down.
    render(<EarningsCalculator />);
    fireEvent.change(viewsSlider(), { target: { value: "99999999" } });
    expect(Number(viewsSlider().value)).toBe(MAX_MONTHLY_VIEWS);
    fireEvent.change(rateSlider(), { target: { value: "99" } });
    expect(Number(rateSlider().value)).toBe(MAX_CPM_RATE);
  });

  it("zero views reads as zero, not as a broken or hidden state", () => {
    render(<EarningsCalculator />);
    fireEvent.change(viewsSlider(), { target: { value: "0" } });
    expect(headline()).toBe("$0");
    // The annual line must agree rather than going blank or NaN.
    expect(screen.getAllByText("$0").length).toBeGreaterThanOrEqual(2);
  });

  it("the echoed assumption tracks the controls", () => {
    render(<EarningsCalculator />);
    fireEvent.change(rateSlider(), { target: { value: "3.5" } });
    expect(screen.getAllByText(/\$3\.50 per/).length).toBeGreaterThan(0);
  });
});

describe("reset", () => {
  it("is disabled at the defaults and enabled once something moves", () => {
    render(<EarningsCalculator />);
    const reset = screen.getByRole("button", { name: /reset/i });
    // Always in the DOM — mounting it on change would shift the layout.
    expect((reset as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(viewsSlider(), { target: { value: "500000" } });
    expect((reset as HTMLButtonElement).disabled).toBe(false);
  });

  it("returns both controls and the figure to the opening state", () => {
    render(<EarningsCalculator />);
    fireEvent.change(viewsSlider(), { target: { value: "750000" } });
    fireEvent.change(rateSlider(), { target: { value: "4.75" } });
    expect(headline()).not.toBe("$100");

    fireEvent.click(screen.getByRole("button", { name: /reset/i }));
    expect(viewsSlider().value).toBe(String(DEFAULT_MONTHLY_VIEWS));
    expect(Number(rateSlider().value)).toBe(DEFAULT_CPM_RATE);
    expect(headline()).toBe("$100");
  });
});

describe("accessibility", () => {
  it("both sliders are real, labelled range inputs", () => {
    render(<EarningsCalculator />);
    for (const el of [viewsSlider(), rateSlider()]) {
      expect(el.type).toBe("range");
      expect(el.getAttribute("aria-label")).toBeTruthy();
    }
  });

  it("the widget is a labelled region", () => {
    render(<EarningsCalculator />);
    expect(
      screen.getByRole("region", { name: /Creators are paid per 1,000 views/i }),
    ).toBeTruthy();
  });
});
