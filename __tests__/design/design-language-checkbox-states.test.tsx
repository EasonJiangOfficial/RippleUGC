// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — the checkbox specimen has an OFF state.
 *
 * The switch beside it got its own state guard
 * (`design-language-switch-states.test.tsx`). The checkbox did not, and it is
 * the odder of the two: it is the only control on the page whose state is a
 * DOM property rather than React state, and it ships UNCONTROLLED —
 * `<input type="checkbox" defaultChecked />`. Two failures live in exactly
 * that gap, and the whole suite is blind to both.
 *
 *  1. IT STOPS BEING A CONTROL. `defaultChecked` -> `checked` is the obvious
 *     tidy-up, and it is what a controlled-component refactor produces if the
 *     `onChange` is forgotten. React then re-renders the box back to checked
 *     after every click: the reviewer can never see the unchecked specimen,
 *     and the only signal is a console warning nobody reads in a harness.
 *     `design-language-check-binding.test.tsx` renders the page and asserts
 *     `inputs.some((i) => i.checked)` — which is still true. So is every
 *     other guard here: none of them ever clicks it.
 *
 *  2. THE OFF STATE IS PAINTED BY NOTHING BEING TRUE. There is no
 *     `.dl-checkbox` off-rule; the empty box IS `.dl-checkbox` with the
 *     `input:checked + .dl-checkbox` rules failing to match, and the tick is
 *     hidden by `.dl-checkbox svg { opacity: 0 }` for the same reason. That
 *     makes "these selectors STOP matching" the actual specification of the
 *     unchecked control. check-binding proves each of those selectors matches
 *     while checked; nobody proves any of them un-matches. Rewrite the reveal
 *     as `.dl-check .dl-checkbox svg { opacity: 1 }` — dropping the
 *     `:checked` — and the tick paints on an empty box in every state, while
 *     check-binding still passes, because the selector it looks for still
 *     matches the checked specimen.
 *
 * jsdom evaluates selectors properly, so both are answerable here: click the
 * real control, then take the checked selectors out of the page's OWN sheet
 * and require every one to stop matching.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

/** The page's own sheet — RippleLoader injects a separate `rl-` one. */
function sheet(container: HTMLElement): string {
  const own = Array.from(container.querySelectorAll("style"))
    .map((s) => s.textContent ?? "")
    .filter((t) => t.includes(".dl-root {"));
  expect(own).toHaveLength(1);
  return own[0].replace(/\/\*[\s\S]*?\*\//g, "");
}

/**
 * Every selector in the sheet that only describes the CHECKED control, taken
 * from the sheet rather than retyped here — a renamed class fails as a
 * missing selector instead of quietly testing a rule that no longer exists.
 */
function checkedSelectors(css: string): string[] {
  return Array.from(css.matchAll(/([^{}]*\.dl-check[^{}]*)\{/g))
    .map((m) => m[1].trim())
    .filter((s) => s.includes(":checked"));
}

const mount = (theme: "light" | "dark" = "light") => {
  const { container } = render(<DesignLanguageClient initialTheme={theme} />);
  const box = container.querySelector<HTMLInputElement>('.dl-check input[type="checkbox"]');
  expect(box).not.toBeNull();
  return { container, box: box! };
};

describe("design-language — the checkbox specimen is a control, not a picture of one", () => {
  it("renders exactly one, and opens ON — a page with none would pass every check below vacuously", () => {
    const { container, box } = mount();
    expect(
      container.querySelectorAll('.dl-check input[type="checkbox"]'),
    ).toHaveLength(1);
    expect(box.checked).toBe(true);
  });

  it("unchecks on a click, so the specimen can be seen in the state it has no rule for", async () => {
    const user = userEvent.setup();
    const { box } = mount();
    await user.click(box);
    expect(box.checked).toBe(false);
  });

  it("checks again on the next click, so the demonstration is two-way", async () => {
    const user = userEvent.setup();
    const { box } = mount();
    await user.click(box);
    await user.click(box);
    expect(box.checked).toBe(true);
  });

  it("toggles from the keyboard too — the visible box is a label, the control is the input", async () => {
    const user = userEvent.setup();
    const { box } = mount();
    box.focus();
    expect(box).toHaveFocus();
    await user.keyboard(" ");
    expect(box.checked).toBe(false);
  });

  it("toggles by its label, which is the whole reason the painted box is aria-hidden", async () => {
    const user = userEvent.setup();
    const { container, box } = mount();
    const label = container.querySelector<HTMLElement>(".dl-check")!;
    await user.click(label.querySelector(".dl-checkbox")!);
    expect(box.checked).toBe(false);
  });
});

describe("design-language — the checked paint really lifts when the box is unchecked", () => {
  it("declares checked rules at all — a sheet with none would pass vacuously", () => {
    const { container } = mount();
    // The Day fill, the Night edge, the tick's reveal, the focus ring.
    expect(checkedSelectors(sheet(container)).length).toBeGreaterThanOrEqual(3);
  });

  it.each(["light", "dark"] as const)(
    "%s: every one of them stops matching once the control is off",
    async (theme) => {
      const user = userEvent.setup();
      const { container, box } = mount(theme);
      const selectors = checkedSelectors(sheet(container));

      await user.click(box);
      expect(box.checked).toBe(false);

      const stillPainting = selectors.filter((sel) => container.querySelector(sel) !== null);
      expect(stillPainting).toEqual([]);
    },
  );

  it("keeps the tick's reveal gated on :checked, so an empty box is really empty", () => {
    const { container } = mount();
    const tickRules = checkedSelectors(sheet(container)).filter((s) => /\bsvg\b/.test(s));
    // If nothing gates the tick on :checked, the reveal was rewritten to fire
    // at rest and the empty box carries a mark it never earned.
    expect(tickRules.length).toBeGreaterThan(0);
  });
});
