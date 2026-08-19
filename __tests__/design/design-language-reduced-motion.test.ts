/**
 * Ripple V2 design-language page — reduced motion stops EVERY moving part.
 *
 * The page makes this promise twice, in its own visible copy: section 09's
 * note ("reduced-motion stops everything dead") and the timings list, which
 * prints a literal `0ms — prefers-reduced-motion`. The stylesheet's own
 * comment repeats it: "everything decorative stops dead".
 *
 * The existing component test asserts only that the reduced-motion block
 * CONTAINS an `animation: none` and a `transition: none`. That is a smoke
 * test: it stays green while the block covers six of the eight rules that
 * actually animate. And that is not hypothetical — it is exactly the state
 * this page shipped in. `.dl-checkbox` and `.dl-switch` each declare a
 * `transition`, and neither appeared in the block's selector list, so a
 * reviewer with vestibular sensitivity still got a 120ms colour sweep on
 * every check and every toggle.
 *
 * The failure mode is structural, not typographic: the block is a hand-typed
 * selector list, and nothing links it to the rules it is supposed to cancel.
 * Every future component added to this sheet with a transition re-opens the
 * same hole, silently, in a media query no screenshot can see.
 *
 * So: derive the obligation instead of trusting the list. Read the sheet,
 * collect every rule that moves, and prove the reduced-motion block names
 * each one. Asserted against the REAL source file.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const CLIENT = readFileSync(
  join(__dirname, "..", "..", "app", "review", "harness", "design-language", "DesignLanguageClient.tsx"),
  "utf8",
);

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

const REDUCED = "@media (prefers-reduced-motion: reduce)";

/**
 * The sheet, split at the reduced-motion block: what moves, and what is
 * supposed to stop it. Brace-matched — the block is the only nested at-rule
 * in the sheet, and a "scan to the next \n}" would take the closing brace of
 * its FIRST inner rule and silently treat five of the six declarations as
 * ordinary CSS.
 */
function splitSheet(): { body: string; block: string } {
  const css = stripComments(CLIENT);
  const at = css.indexOf(REDUCED);
  if (at < 0) throw new Error("DesignLanguageClient: the reduced-motion block is gone");
  const open = css.indexOf("{", at);
  let depth = 0;
  let close = -1;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) {
      close = i;
      break;
    }
  }
  if (close < 0) throw new Error("DesignLanguageClient: the reduced-motion block is unterminated");
  return {
    body: css.slice(0, at) + css.slice(close + 1),
    block: css.slice(open + 1, close),
  };
}

const { body: BODY, block: BLOCK } = splitSheet();

/** Rules as (selector list, declarations), flat — neither half nests. */
function rules(css: string): Array<{ selectors: string[]; decls: string }> {
  const out: Array<{ selectors: string[]; decls: string }> = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const prelude = m[1].trim();
    if (prelude.startsWith("@")) continue; // @keyframes stops are handled with their rule
    out.push({ selectors: prelude.split(",").map((s) => s.replace(/\s+/g, " ").trim()), decls: m[2] });
  }
  return out;
}

/**
 * A selector reduced to the thing that actually moves.
 *
 * State pseudo-classes are dropped because the reduced-motion block cancels
 * on the ELEMENT, not on the state: `.dl-btn:hover .dl-echo` is stopped by
 * `.dl-root .dl-echo`, and requiring a literal string match would demand the
 * block re-type every trigger. `.dl-root ` is dropped from the block side for
 * the mirror-image reason — it is the scoping prefix, present on one side of
 * the comparison only.
 */
const normalise = (sel: string) =>
  sel
    .replace(/:(hover|active|focus|focus-visible|checked|disabled)\b/g, "")
    .replace(/^\.dl-root(\.dark)?\s+/, "")
    .replace(/\s+/g, " ")
    .trim();

/** Does a cancelling selector reach the element a moving selector targets? */
const covers = (cancel: string, moving: string) =>
  moving === cancel || moving.endsWith(" " + cancel);

/** Every rule outside the block that declares a transition or an animation. */
const MOVING = rules(BODY)
  .filter((r) => /(^|[\s;])(transition|animation)\s*:/.test(r.decls))
  .flatMap((r) => r.selectors.map(normalise));

/** Every selector inside the block that cancels one. */
const CANCELS = rules(BLOCK)
  .filter((r) => /(transition|animation)\s*:\s*none/.test(r.decls))
  .flatMap((r) => r.selectors.map(normalise));

describe("design-language — prefers-reduced-motion cancels every moving rule", () => {
  it("finds moving rules and cancelling rules at all — an empty sweep would pass vacuously", () => {
    // The sheet animates buttons, the echo, inputs, selects, the checkbox,
    // both halves of the switch, table rows and hover cards. If either list
    // collapses, the parser stopped matching and every check below is theatre.
    expect(MOVING.length).toBeGreaterThanOrEqual(8);
    expect(CANCELS.length).toBeGreaterThanOrEqual(2);
  });

  it("names every element that moves, so nothing keeps animating", () => {
    const uncovered = [...new Set(MOVING)].filter((m) => !CANCELS.some((c) => covers(c, m)));
    expect(uncovered, `these still animate under prefers-reduced-motion: ${uncovered.join(", ")}`).toEqual([]);
  });

  it("cancels with !important, so a later or heavier rule cannot re-start it", () => {
    // The block sits at the end of the sheet today, so plain declarations
    // happen to win. That is an accident of source order: one `.dl-root.dark`
    // override added below it (the sheet already has nine of those) outranks
    // an unweighted `.dl-root .dl-switch` and the motion comes back.
    const weak = rules(BLOCK)
      .filter((r) => /(transition|animation)\s*:\s*none/.test(r.decls))
      .filter((r) => !/(transition|animation)\s*:\s*none\s*!important/.test(r.decls))
      .flatMap((r) => r.selectors);
    expect(weak, `cancelled without !important: ${weak.join(", ")}`).toEqual([]);
  });

  it("keeps the 0ms the timings list prints — the copy is a promise, not a label", () => {
    // Section 09 renders "0ms — prefers-reduced-motion" as a specimen row. If
    // the block were ever deleted outright the copy would still render, and a
    // screenshot review would still show the page keeping its word.
    expect(CLIENT).toMatch(/0ms<\/span>\s*<span className="dl-muted-t">— prefers-reduced-motion/);
    expect(CLIENT).toContain(REDUCED);
  });
});
