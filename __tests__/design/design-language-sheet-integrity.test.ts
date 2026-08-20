/**
 * Ripple V2 design-language page — the shipped stylesheet's STRUCTURAL contract.
 *
 * Every other guard on this sheet reads it as text: a regex finds a selector,
 * a token, a duration, and measures what it says. All of them keep passing on
 * a sheet a browser would throw half of away, because none of them ever parses
 * it. Three failures live in exactly that blind spot, and all three are silent:
 *
 *  1. STRUCTURE. The sheet is one JS template literal, hand-edited, ~260 lines
 *     of nested blocks and media queries. One unbalanced brace — an unclosed
 *     `@media`, a stray `}` pasted in — and a real browser discards everything
 *     from that point to the end of the sheet. The page still renders, still
 *     type-checks, and every text-matching guard above still finds its rule in
 *     the source. Only a parser sees it.
 *
 *  2. LEAKAGE. page.tsx states the contract in its own docblock: "fonts and
 *     CSS live on `.dl-root` only, nothing leaks into the product." Nothing
 *     enforces it. This sheet is injected with `dangerouslySetInnerHTML` into
 *     a page that sits inside the product's root layout, so it is a GLOBAL
 *     stylesheet — a `button { border-radius: 0 }` or `body { background }`
 *     added here restyles the whole app for as long as a reviewer has the
 *     harness tab open. Today every selector is anchored on a `.dl-` class;
 *     that is the property, so pin it.
 *
 *  3. UNRESOLVED TOKENS. `design-language-inline-tokens.test.tsx` checks that
 *     every `var(--dl-*)` written into an INLINE STYLE is declared. The sheet's
 *     own references — the large majority of them — are checked by nothing.
 *     Renaming a token and missing one use inside the sheet is not an error
 *     anywhere: CSS drops the declaration, the element paints from its parent,
 *     and the result is plausible-looking rather than obviously broken.
 */
import { describe, it, expect } from "vitest";
import postcss, { type Rule } from "postcss";

import { SRC, DAY, NIGHT } from "./dl-colour";

/** The sheet exactly as the component ships it — comments and all. */
function sheetSource(): string {
  const open = SRC.indexOf("const CSS = `");
  expect(open).toBeGreaterThan(-1);
  const start = open + "const CSS = `".length;
  const end = SRC.indexOf("`;", open);
  expect(end).toBeGreaterThan(start);
  return SRC.slice(start, end);
}

const CSS = sheetSource();

/**
 * Split a selector list on TOP-LEVEL commas only. `:is(a, button, input)` is
 * one selector, not four — splitting naively reports the insides of a
 * functional pseudo-class as unanchored global selectors and this whole file
 * becomes noise.
 */
function selectorList(sel: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let buf = "";
  for (const ch of sel) {
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    if (ch === "," && depth === 0) {
      out.push(buf.trim());
      buf = "";
    } else buf += ch;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

/** True when a compound selector is anchored on a `.dl-`-prefixed class. */
const anchored = (s: string) => /(^|[\s>+~(])\.dl-[a-z0-9-]/i.test(s);

describe("design-language stylesheet — it parses as CSS, not just as text", () => {
  it("extracted a sheet at all — a mis-parse here would make every check below vacuous", () => {
    expect(CSS.length).toBeGreaterThan(4000);
    expect(CSS).toContain(".dl-root {");
    expect(CSS).toContain(".dl-root.dark {");
  });

  it("parses without a syntax error, so no browser silently drops the tail", () => {
    expect(() => postcss.parse(CSS, { from: "DesignLanguageClient.tsx" })).not.toThrow();
  });

  it("closes every block it opens — one stray brace kills the rest of the sheet", () => {
    // postcss is forgiving about an unclosed final block in some positions;
    // counting is the second, independent read of the same property.
    const code = CSS.replace(/\/\*[\s\S]*?\*\//g, "");
    let depth = 0;
    let floor = 0;
    for (const ch of code) {
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        floor = Math.min(floor, depth);
      }
    }
    expect(depth).toBe(0); // nothing left open
    expect(floor).toBe(0); // nothing closed that was never opened
  });

  it("keeps the last rule inside the sheet — a truncated tail is a dropped rule", () => {
    const root = postcss.parse(CSS);
    const rules: Rule[] = [];
    root.walkRules((r) => {
      rules.push(r);
    });
    // Fail-closed floor: the sheet declares well over a hundred rules today.
    expect(rules.length).toBeGreaterThan(80);
    // The reduced-motion block is written last; if the sheet were truncated
    // anywhere above it, it would not survive the parse.
    const media = root.nodes.filter((n) => n.type === "atrule");
    expect(media.some((n) => "params" in n && String(n.params).includes("prefers-reduced-motion"))).toBe(true);
  });
});

describe("design-language stylesheet — it is global markup, so nothing may leak", () => {
  /**
   * Parsed inside each test, not at describe time: a syntax error in the sheet
   * must fail the parse test above with its own message, not blow up collection
   * of this file and take every check here down as "no tests".
   */
  function selectors(): string[] {
    const out: string[] = [];
    postcss.parse(CSS).walkRules((r) => {
      // Keyframe steps ("0%", "to") are not selectors and never match an element.
      if (r.parent?.type === "atrule" && "name" in r.parent && /keyframes$/.test(String(r.parent.name))) return;
      out.push(...selectorList(r.selector));
    });
    return out;
  }

  it("found selectors at all — an empty sweep would pass vacuously", () => {
    expect(selectors().length).toBeGreaterThan(80);
  });

  it("anchors every selector on a .dl- class, so no product element is restyled", () => {
    expect(selectors().filter((s) => !anchored(s)).sort()).toEqual([]);
  });

  it("names no bare element, id or universal selector anywhere in the sheet", () => {
    // The check above is about anchoring; this one names the specific shapes
    // that would reach the product — `body`, `*`, `#__next` — so a failure
    // reads as the defect it is rather than as "something is unanchored".
    const reaching = selectors().filter((s) => /(^|[\s>+~])(\*|body|html|#[A-Za-z_-])/.test(s));
    expect(reaching).toEqual([]);
  });
});

describe("design-language stylesheet — every token it reads back is a token it declares", () => {
  /**
   * `--dl-font-mono` is the one deliberate exception: next/font declares it on
   * the wrapper in page.tsx, not in this sheet. That binding has its own guard
   * (design-language-font-binding.test.tsx), so allowing it here does not
   * leave it unchecked.
   */
  const EXTERNAL = new Set(["--dl-font-mono"]);

  /** Every `var(--dl-*)` in the sheet, with whether it carries a fallback. */
  const refs = Array.from(
    CSS.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/var\(\s*(--dl-[a-z0-9-]+)\s*([,)])/gi),
  ).map((m) => ({ token: m[1], fallback: m[2] === "," }));

  it("finds token references at all — an empty sweep would pass vacuously", () => {
    expect(refs.length).toBeGreaterThan(40);
    expect(Object.keys(DAY).length).toBeGreaterThan(15);
  });

  it.each(["light", "dark"] as const)(
    "%s: resolves every fallback-less var() the sheet writes",
    (theme) => {
      const declared = theme === "light" ? DAY : NIGHT;
      const unresolved = refs
        .filter((r) => !r.fallback)
        .filter((r) => !EXTERNAL.has(r.token) && !(r.token in declared))
        .map((r) => r.token);
      expect([...new Set(unresolved)].sort()).toEqual([]);
    },
  );

});
