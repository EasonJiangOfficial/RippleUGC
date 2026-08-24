/**
 * The focus halo appears the INSTANT focus lands — it never fades in.
 *
 * app/globals.css draws the halo with `box-shadow` (deliberately: it follows
 * border-radius and a component's `outline: none` cannot half-remove it). 119
 * call sites carry Tailwind's `transition-all`, whose property list is `all`,
 * so the halo animated over 200ms on every one of them. The in-flight state is
 * indistinguishable from a control with NO focus indicator — reading computed
 * style immediately after focus returns `box-shadow: rgba(0,0,0,0) 0 0 0 0`,
 * which two separate verification agents reported as a broken focus ring.
 *
 * The fix is one unlayered rule that narrows `transition-property` while an
 * element is focus-visible. Two things about it are load-bearing:
 *   1. box-shadow is ABSENT from the list. That is the whole point.
 *   2. It is OUTSIDE `@layer base`. `.transition-all` is a Tailwind utility;
 *      inside a layer this rule loses the specificity tie on source order.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { fileURLToPath } from "node:url";

const css = readFileSync(
  fileURLToPath(new URL("../../app/globals.css", import.meta.url)),
  "utf8",
);

/** The last `:focus-visible { … }` block in the file — the override. */
const block = (() => {
  const start = css.lastIndexOf(":focus-visible {");
  expect(start).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf("}", start) + 1);
})();

describe("focus ring is instant", () => {
  it("narrows transition-property while focus-visible", () => {
    expect(block).toMatch(/transition-property:/);
  });

  it("does NOT list box-shadow — a focus ring must never animate", () => {
    expect(block).not.toMatch(/box-shadow/);
  });

  it("keeps the transitions that were doing real work", () => {
    for (const prop of ["color", "background-color", "opacity", "transform"]) {
      expect(block).toContain(prop);
    }
  });

  it("sits OUTSIDE @layer, or a Tailwind utility outranks it", () => {
    // No `@layer` opens after this rule starts, and the rule is not nested in
    // one: the override is the last thing in the file.
    const after = css.slice(css.lastIndexOf(":focus-visible {"));
    expect(after).not.toMatch(/@layer/);
    expect(after.trim().endsWith("}")).toBe(true);
    // One closing brace only — a layered rule would need two.
    expect(after.trim().split("}").length).toBe(2);
  });
});
