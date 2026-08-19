// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — absolutely-positioned parts stay inside
 * the box they are drawn for.
 *
 * Nine things on this page are `position: absolute`: both SignalWave traces,
 * the two corner readouts on the masthead figure, the button echo, the
 * visually-hidden checkbox input, the switch knob, the modal scrim and the
 * modal itself. Each one is placed by `inset` / `top` / `bottom` against a
 * containing block it does not name — it just assumes the nearest ancestor
 * is positioned.
 *
 * Drop `position: relative` from `.dl-scope` (or from `.dl-btn`, or from the
 * masthead figure's inline style) and nothing errors, nothing fails type
 * checking, and no existing test moves: the trace simply re-anchors to the
 * next positioned ancestor — the viewport, in practice — and paints a Klein
 * wave across the whole page, or vanishes above the fold. It is only visible
 * in a screenshot, which is the one check that does not run in CI.
 *
 * The rule asserted here is the CSS rule itself: an absolutely-positioned
 * element must have a positioned ancestor INSIDE .dl-root.
 *
 * ponytail: resolves `position` by inline style, then by last matching rule
 * in source order. Specificity is not modelled — this stylesheet declares
 * `position` nine times, never twice for the same element.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

/** The page's own sheet. RippleLoader injects its own `rl-` one alongside. */
function mount() {
  const { container } = render(<DesignLanguageClient initialTheme="light" />);
  const root = container.querySelector<HTMLElement>(".dl-root")!;
  const css = Array.from(container.querySelectorAll("style"))
    .map((s) => s.textContent ?? "")
    .filter((t) => t.includes(".dl-root {"));
  expect(css).toHaveLength(1);
  return { root, css: css[0].replace(/\/\*[\s\S]*?\*\//g, "") };
}

const OFFSETS = /(?:^|;)\s*(inset|top|right|bottom|left)\s*:/;

/** Every `selector { ... position: X ... }` in the sheet, in source order. */
function positionRules(css: string): Array<{ selector: string; position: string; offset: boolean }> {
  const out: Array<{ selector: string; position: string; offset: boolean }> = [];
  for (const [, prelude, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const pos = /(?:^|;)\s*position:\s*([a-z-]+)/.exec(body);
    if (!pos) continue;
    const selector = prelude.trim();
    if (selector.startsWith("@") || !selector) continue;
    for (const s of selector.split(",")) {
      out.push({ selector: s.trim(), position: pos[1], offset: OFFSETS.test(body) });
    }
  }
  return out;
}

/**
 * An absolutely-positioned element with NO offset stays at its static
 * position whatever the containing block is, so only the ones that place
 * themselves against an edge are load-bearing here.
 */
function placesItself(el: Element, rules: ReturnType<typeof positionRules>): boolean {
  const st = (el as HTMLElement).style;
  if (st && (st.inset || st.top || st.right || st.bottom || st.left)) return true;
  return rules.some((r) => {
    if (!r.offset || r.selector.includes("::")) return false;
    try {
      return el.matches(r.selector);
    } catch {
      return false;
    }
  });
}

/** Inline first, then the last rule in the sheet that matches. */
function positionOf(el: Element, rules: ReturnType<typeof positionRules>): string {
  const inline = (el as HTMLElement).style?.position;
  if (inline) return inline;
  let found = "static";
  for (const r of rules) {
    if (r.selector.includes("::")) continue; // pseudo-elements are not elements
    try {
      if (el.matches(r.selector)) found = r.position;
    } catch {
      /* a selector jsdom cannot parse cannot match either */
    }
  }
  return found;
}

describe("design-language — absolutely-positioned parts have a containing block", () => {
  const { root, css } = mount();
  const rules = positionRules(css);

  it("parsed the sheet's position rules at all — an empty parse would pass vacuously", () => {
    expect(rules.filter((r) => r.position === "absolute").length).toBeGreaterThanOrEqual(3);
    expect(rules.filter((r) => r.position === "relative").length).toBeGreaterThanOrEqual(3);
  });

  it("finds the absolutely-positioned elements at all", () => {
    const abs = Array.from(root.querySelectorAll("*")).filter(
      (el) => positionOf(el, rules) === "absolute" && placesItself(el, rules),
    );
    // Both traces, both corner readouts, three echoes, the scrim, the modal.
    expect(abs.length).toBeGreaterThanOrEqual(9);
  });

  it("gives every absolute element a positioned ancestor inside .dl-root", () => {
    const escaped: string[] = [];
    for (const el of Array.from(root.querySelectorAll("*"))) {
      if (positionOf(el, rules) !== "absolute") continue;
      if (!placesItself(el, rules)) continue; // no offsets: static position applies
      let anchored = false;
      for (let p = el.parentElement; p && root.contains(p); p = p.parentElement) {
        const pos = positionOf(p, rules);
        if (pos === "relative" || pos === "absolute" || pos === "fixed" || pos === "sticky") {
          anchored = true;
          break;
        }
        if (p === root) break;
      }
      if (!anchored) escaped.push(`${el.tagName.toLowerCase()}.${el.getAttribute("class") || "(no class)"}`);
    }
    expect(escaped).toEqual([]);
  });

  it("positions the owner of every ::after that is absolute", () => {
    // A pseudo-element cannot be queried, so its containing block is checked
    // through the element that generates it — the switch knob's whole travel
    // is `top/left` against `.dl-switch`.
    const owners = rules
      .filter((r) => r.position === "absolute" && r.selector.includes("::"))
      .map((r) => r.selector.split("::")[0].trim());
    expect(owners.length).toBeGreaterThan(0);
    for (const owner of owners) {
      const el = root.querySelector(owner);
      if (!el) throw new Error(`no element matches ${owner} — the rule is dead`);
      expect(`${owner}=${positionOf(el, rules)}`).toBe(`${owner}=relative`);
    }
  });
});
