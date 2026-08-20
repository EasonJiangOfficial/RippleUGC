/**
 * Ripple V2 design-language page — the sheet's GLOBAL identifiers.
 *
 * page.tsx states the isolation contract in its own docblock: "fonts and CSS
 * live on `.dl-root` only, nothing leaks into the product."
 * `design-language-sheet-integrity.test.ts` pins one half of it — every
 * SELECTOR is anchored on a `.dl-` class, so no product element is restyled.
 *
 * The other half is unguarded, and it is the half a selector cannot protect.
 * This sheet is injected with `dangerouslySetInnerHTML` into a page that sits
 * inside the product's root layout, so it is a global stylesheet — and CSS
 * has two kinds of name that are global no matter which selector declares
 * them:
 *
 *  1. `@keyframes` NAMES. An at-rule has no selector to anchor. The product
 *     ships `scroll`, `shimmer`, `conic-spin`, `skeleton-sweep` and
 *     `spotlight-pulse` in app/globals.css, plus the `rl-*` family in
 *     components/shadcn/ripple-loader.tsx — the very loader THIS page mounts
 *     four times. Adding `@keyframes shimmer` here re-times every skeleton in
 *     the app for as long as a reviewer keeps the harness tab open. Nothing
 *     in the suite reads an `@keyframes` name at all; the reduced-motion and
 *     timings guards read durations, and the selector guard skips at-rules
 *     because a keyframe step (`0%`, `100%`) is not a selector it can anchor.
 *
 *  2. CUSTOM PROPERTY NAMES. These do respect the cascade, so they cannot
 *     leak OUT of `.dl-root` — but they retheme inward. `--color-primary` is
 *     exactly that, on purpose: it re-points the product's RippleLoader at
 *     Klein (see design-language-typography.test.ts). It is a documented,
 *     single, deliberate re-point. A second one added by hand — `--surface`,
 *     `--radius`, `--border` — silently restyles every product component
 *     dropped into the harness, and every other guard here reads only the
 *     `--dl-*` namespace, so it would see nothing.
 *
 * The reverse direction matters too: an `animation:` in this sheet that names
 * a keyframe the sheet does NOT declare is not a broken animation. It quietly
 * resolves against a product keyframe of that name and plays something else.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postcss, { type AtRule } from "postcss";

import { SRC } from "./dl-colour";

const ROOT = join(__dirname, "..", "..");

/** The sheet exactly as the component ships it. */
function sheetSource(): string {
  const open = SRC.indexOf("const CSS = `");
  expect(open).toBeGreaterThan(-1);
  const start = SRC.indexOf("`", open) + 1;
  const end = SRC.indexOf("`", start);
  expect(end).toBeGreaterThan(start);
  return SRC.slice(start, end);
}

const ROOTED = postcss.parse(sheetSource());

/** `@keyframes <name>` declared by the design-language sheet. */
const declared: string[] = [];
ROOTED.walkAtRules(/^(-\w+-)?keyframes$/, (at: AtRule) => {
  declared.push(at.params.trim());
});

/** Custom properties the sheet DECLARES (not the ones it reads). */
const customProps = new Set<string>();
ROOTED.walkDecls((d) => {
  if (d.prop.startsWith("--")) customProps.add(d.prop);
});

/** Keyframe names an `animation` / `animation-name` in the sheet reserves. */
const referenced = new Set<string>();
ROOTED.walkDecls(/^animation(-name)?$/, (d) => {
  for (const part of d.value.split(",")) {
    for (const word of part.trim().split(/\s+/)) {
      // Skip durations, delays, counts, and the timing/fill keywords — a
      // keyframe name is the token that is none of those.
      if (/^[\d.]/.test(word)) continue;
      if (/^(none|normal|reverse|alternate|alternate-reverse|infinite|paused|running|forwards|backwards|both|linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end)$/.test(word)) continue;
      if (/^(cubic-bezier|steps|linear)\(/.test(word)) continue;
      referenced.add(word);
    }
  }
});

/**
 * Every `@keyframes` name the PRODUCT ships globally. Read from the files, so
 * a product animation added tomorrow is compared against too.
 */
function productKeyframes(): Map<string, string> {
  const out = new Map<string, string>();
  for (const rel of ["app/globals.css", "components/shadcn/ripple-loader.tsx"]) {
    const text = readFileSync(join(ROOT, rel), "utf8");
    for (const m of text.matchAll(/@(?:-\w+-)?keyframes\s+([A-Za-z_][\w-]*)/g)) {
      out.set(m[1], rel);
    }
  }
  return out;
}

const PRODUCT = productKeyframes();

/**
 * The one product token this sheet is allowed to re-point inside `.dl-root`,
 * and why. Adding to this list is a deliberate act; arriving here by accident
 * is the defect.
 */
const SANCTIONED_PRODUCT_TOKENS = new Set(["--color-primary"]);

describe("design-language sheet — @keyframes are global names, so they are namespaced", () => {
  it("declares keyframes at all, and the product declares some too — otherwise every check below is vacuous", () => {
    expect(declared.length).toBeGreaterThan(0);
    expect(PRODUCT.size).toBeGreaterThan(5);
  });

  it("prefixes every keyframe it declares, the way it prefixes every class", () => {
    expect(declared.filter((n) => !n.startsWith("dl-"))).toEqual([]);
  });

  it("collides with no animation the product already ships globally", () => {
    const clashes = declared
      .filter((n) => PRODUCT.has(n))
      .map((n) => `@keyframes ${n} — already declared by ${PRODUCT.get(n)}`);
    expect(clashes).toEqual([]);
  });

  it("animates only keyframes it declares itself, never one borrowed from the product", () => {
    expect(referenced.size).toBeGreaterThan(0);
    const borrowed = [...referenced]
      .filter((n) => !declared.includes(n))
      .map((n) => `animation: ${n} — not declared in this sheet (${PRODUCT.get(n) ?? "declared nowhere"})`);
    expect(borrowed).toEqual([]);
  });
});

describe("design-language sheet — custom properties retheme inward, so they are listed", () => {
  it("declares custom properties at all — an empty sweep would pass vacuously", () => {
    expect(customProps.size).toBeGreaterThan(15);
  });

  it("names every one in the dl- namespace, bar the product tokens it deliberately re-points", () => {
    const foreign = [...customProps]
      .filter((p) => !p.startsWith("--dl-"))
      .filter((p) => !SANCTIONED_PRODUCT_TOKENS.has(p));
    expect(foreign.sort()).toEqual([]);
  });

  it("still re-points every sanctioned one — a dropped token silently un-themes a product component", () => {
    for (const token of SANCTIONED_PRODUCT_TOKENS) {
      expect(customProps.has(token)).toBe(true);
    }
  });
});
