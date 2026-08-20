// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — the switch has to SHOW which way it is set.
 *
 * `.dl-switch` is the only control on the page whose state lives in an ARIA
 * attribute rather than a class or a DOM property, and every colour guard in
 * this folder is blind to it. `dl-colour.ts` filters its rule list with
 * STATEFUL = /:(hover|active|focus|focus-visible|checked|disabled)/ — an
 * attribute selector is not a pseudo-class, so `.dl-switch[aria-checked=
 * "true"]` is treated as a rule that applies AT REST and is measured on a
 * switch that may be off, while the base `.dl-switch` paint (a 14%-alpha
 * hairline) is measured as though it were the whole control. Neither reading
 * is a state.
 *
 * That matters most on Night, where the two lines that keep the switch
 * visible do completely different jobs:
 *
 *     .dl-switch[aria-checked="true"]            { background: var(--dl-accent); border-color: var(--dl-accent); }
 *     .dl-root.dark .dl-switch[aria-checked="true"] { border-color: var(--dl-link); }
 *
 * Klein #002FA7 is 1.86:1 on the night ground — an ON switch painted in it is
 * a dark rectangle on a dark page. The second line is the entire reason the
 * control exists in the dark, and deleting it (the obvious "the fill already
 * says Klein" tidy-up) breaks nothing else in the suite.
 *
 * So this joins the three claims nothing else holds: the switch really
 * toggles (mouse AND keyboard — `role="switch"` on a real <button> is what
 * buys Space/Enter, and swapping it for a styled <div> silently loses that),
 * each of its two states has an edge that clears the WCAG 1.4.11 3:1 floor
 * against the ground really behind it, and the state is carried by the knob's
 * position as well as by colour.
 */
import React from "react";
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";
import {
  SRC,
  stripComments,
  NON_TEXT,
  contrast,
  groundOf,
  over,
  resolve,
  type RGB,
  type Theme,
} from "./dl-colour";

/** Declarations of one rule of the scoped stylesheet, by exact selector. */
function rule(selector: string): Record<string, string> {
  const src = stripComments(SRC);
  const i = src.indexOf(`\n${selector} {`);
  if (i < 0) throw new Error(`DesignLanguageClient: no CSS rule for "${selector}"`);
  const end = src.indexOf("}", i);
  if (end < 0) throw new Error(`DesignLanguageClient: unterminated rule "${selector}"`);
  const out: Record<string, string> = {};
  for (const m of src.slice(i, end).matchAll(/([a-z-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

const BASE = rule(".dl-switch");
const ON = rule('.dl-switch[aria-checked="true"]');
const ON_NIGHT = rule('.dl-root.dark .dl-switch[aria-checked="true"]');
const KNOB = rule(".dl-switch::after");
const KNOB_ON = rule('.dl-switch[aria-checked="true"]::after');

/** `border: 1px solid var(--dl-border)` -> `var(--dl-border)`. */
const borderPaint = (shorthand: string) => shorthand.trim().split(/\s+(?=[^)]*(?:\(|$))/).pop()!;

const autoPost = () => screen.getByRole("switch", { name: "Auto-post" });

/** What a declared paint composites to over the ground behind the switch. */
function onGround(declared: string | undefined, theme: Theme, el: Element, ground: RGB): RGB | null {
  if (!declared) return null;
  const p = resolve(declared, theme, el);
  return p ? over(p.rgb, p.a, ground) : null;
}

describe("design-language — the Auto-post switch is really a switch", () => {
  beforeEach(() => {
    render(<DesignLanguageClient initialTheme="light" />);
  });

  it("renders one, and opens ON — an absent switch would pass every check below vacuously", () => {
    expect(autoPost().getAttribute("aria-checked")).toBe("true");
  });

  it("toggles both ways on a click, so the specimen can be seen in either state", async () => {
    const user = userEvent.setup();
    await user.click(autoPost());
    expect(autoPost().getAttribute("aria-checked")).toBe("false");
    await user.click(autoPost());
    expect(autoPost().getAttribute("aria-checked")).toBe("true");
  });

  it.each([" ", "{Enter}"])("toggles from the keyboard (%s), not the mouse only", async (key) => {
    const user = userEvent.setup();
    autoPost().focus();
    expect(autoPost()).toHaveFocus();
    await user.keyboard(key);
    expect(autoPost().getAttribute("aria-checked")).toBe("false");
  });
});

describe("design-language — the switch declares the rules the checks below measure", () => {
  it("paints a track and an edge at rest", () => {
    expect(BASE.background).toBeTruthy();
    expect(BASE.border).toBeTruthy();
  });

  it("repaints for the checked state, in both themes", () => {
    expect(ON.background).toBeTruthy();
    expect(ON["border-color"]).toBeTruthy();
    expect(ON_NIGHT["border-color"]).toBeTruthy();
  });

  it("states the premise: the checked FILL alone cannot be seen on the night ground", () => {
    // If this ever stops being true the night border rule is no longer load-
    // bearing, and the guard below would pass for the wrong reason.
    const { container } = render(<DesignLanguageClient initialTheme="dark" />);
    const el = container.querySelector(".dl-switch")!;
    const ground = groundOf(el.parentElement, "dark");
    const fill = onGround(ON.background, "dark", el, ground)!;
    expect(contrast(fill, ground)).toBeLessThan(NON_TEXT);
  });
});

describe.each(["light", "dark"] as const)(
  "design-language (%s) — both switch states have a visible edge",
  (theme) => {
    let el: Element;
    let ground: RGB;

    beforeEach(() => {
      const { container } = render(<DesignLanguageClient initialTheme={theme} />);
      el = container.querySelector(".dl-switch")!;
      // The switch's own track is translucent, so the ground is what is
      // behind IT, not what it composites to.
      ground = groundOf(el.parentElement, theme);
    });

    it.each(["off", "on"] as const)("%s clears the 3:1 non-text floor", (state) => {
      const fill = state === "on" ? ON.background : BASE.background;
      const edge =
        state === "on"
          ? (theme === "dark" ? ON_NIGHT["border-color"] : undefined) ?? ON["border-color"]
          : borderPaint(BASE.border);

      const ratios = [onGround(fill, theme, el, ground), onGround(edge, theme, el, ground)]
        .filter((c): c is RGB => c !== null)
        .map((c) => Number(contrast(c, ground).toFixed(2)));

      expect(ratios.length).toBeGreaterThan(0);
      // Either the track or its edge has to carry the control. One is enough
      // — a filled track needs no outline, an outlined track needs no fill.
      expect({ state, ratios, visible: Math.max(...ratios) >= NON_TEXT }).toEqual({
        state,
        ratios,
        visible: true,
      });
    });
  },
);

describe("design-language — the switch does not signal by colour alone", () => {
  it("moves the knob when it is checked, so the state survives a hue nobody can tell apart", () => {
    expect(KNOB.transform).toBeUndefined();
    expect(KNOB_ON.transform).toMatch(/translateX\(\s*1[0-9]px\s*\)/);
  });

  it("keeps the moved knob inside the track it slides in", () => {
    const track = Number(/(\d+)px/.exec(BASE.width)![1]);
    const left = Number(/(\d+)px/.exec(KNOB.left)![1]);
    const knob = Number(/(\d+)px/.exec(KNOB.width)![1]);
    const shift = Number(/translateX\(\s*(\d+)px/.exec(KNOB_ON.transform)![1]);
    expect(left + shift + knob).toBeLessThanOrEqual(track);
  });
});
