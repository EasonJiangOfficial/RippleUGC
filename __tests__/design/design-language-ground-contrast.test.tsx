// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — every paint read against the ground that
 * is REALLY under it, resolved from the rendered tree rather than assumed.
 *
 * The suite already measures three narrow slices of this: the palette panels
 * (their own inline grounds), the status pills (the table surface), and the
 * `.dl-scope` subtree (which the loud-surface guard covers by forbidding the
 * Day ink family outright). What none of them do is walk the page and ask,
 * for an arbitrary element, "what colour is actually behind this?" — which is
 * the only question that catches the three defects below.
 *
 *  1. THE FOCUS RING ON THE DISPLAY PANEL. `--dl-focus` is Klein #002FA7 in
 *     Day, and the section-08 empty state puts the page's single most
 *     important CTA on a near-black panel (--dl-loud #0C1428). The ring is
 *     1.71:1 there — invisible. It is the same ground problem the loud-surface
 *     guard already found for the button's BORDER, and the border was fixed
 *     (inline `borderColor`) while the ring beside it was not: `outline-offset:
 *     2px` puts the ring outside the button entirely, on the panel, so the
 *     button's own fix cannot help it. Keyboard users on the Day theme lose
 *     the focus indicator on the one control the panel exists for.
 *
 *  2. CLASS-DRIVEN INK. Every existing contrast guard reads INLINE paints
 *     (`style.color`, hard-coded pairs) or a hand-listed pairing. The ink
 *     that arrives through a stylesheet class — `.dl-muted-t` on a card,
 *     `.dl-label` on the page ground, `.dl-error-msg` beside the invalid
 *     input, `.dl-table th`, `.dl-btn-ghost` inside the dark modal (where the
 *     surface is --dl-elevated, not --dl-raised) — is measured by nothing.
 *     Darken --dl-faint by two steps and the whole caption voice drops under
 *     AA with every test still green.
 *
 *  3. SELECTED TEXT. `::selection` repaints the ground under any text a
 *     reviewer drags across, at 0.85 / 0.35 alpha. It is the one pairing on
 *     the page that no element wears, so no DOM sweep can ever reach it.
 *
 * Grounds are composited, not guessed: `.dl-row-sel` is --dl-sel at 8%/14%
 * over the table surface, `.dl-switch` is a hairline over the page — a paint
 * with alpha is layered onto whatever the walk finds beneath it.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

const SRC = readFileSync(
  join(__dirname, "..", "..", "app", "review", "harness", "design-language", "DesignLanguageClient.tsx"),
  "utf8",
);
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

const AA = 4.5; // WCAG 1.4.3 — normal-size text
const NON_TEXT = 3; // WCAG 1.4.11 — UI components and graphical objects

/* ---------------- colour ------------------------------------------ */

type RGB = readonly [number, number, number];
type Paint = { rgb: RGB; a: number };

function parseHex(hex: string): RGB | null {
  const m = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim());
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}

function parseRgba(v: string): Paint | null {
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[,/]\s*([\d.]+)\s*)?\)$/i.exec(v.trim());
  if (!m) return null;
  return { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], a: m[4] === undefined ? 1 : Number(m[4]) };
}

function over(fg: RGB, a: number, bg: RGB): RGB {
  return [0, 1, 2].map((i) => Math.round(a * fg[i] + (1 - a) * bg[i])) as unknown as RGB;
}

function luminance([r, g, b]: RGB): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(a: RGB, b: RGB): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/* ---------------- the shipped stylesheet --------------------------- */

/** Custom properties declared by one rule of the scoped stylesheet. */
function tokensOf(selector: string): Record<string, string> {
  const src = stripComments(SRC);
  const i = src.indexOf(`\n${selector} {`);
  if (i < 0) throw new Error(`DesignLanguageClient: no CSS rule for "${selector}"`);
  const end = src.indexOf("\n}", i);
  if (end < 0) throw new Error(`DesignLanguageClient: unterminated rule "${selector}"`);
  const out: Record<string, string> = {};
  for (const m of src.slice(i, end).matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

const DAY = tokensOf(".dl-root");
// `.dl-root.dark` only overrides; the rest still cascades from `.dl-root` on
// the same element. Resolve it the way the browser does.
const NIGHT = { ...DAY, ...tokensOf(".dl-root.dark") };
const TOKENS = { light: DAY, dark: NIGHT } as const;

type Theme = keyof typeof TOKENS;

/**
 * Resolve a CSS value — hex, rgb/rgba, or a `var(--x, fallback)` chain — to a
 * paint. `transparent` and anything unrecognised come back null so callers
 * keep walking rather than inventing a colour.
 */
function resolve(value: string, theme: Theme, from?: Element | null, depth = 0): Paint | null {
  const v = value.trim();
  if (!v || v === "transparent" || v === "none" || v === "inherit" || v === "currentcolor") return null;
  if (depth > 6) return null;

  const varMatch = /^var\(\s*(--[a-z0-9-]+)\s*(?:,([\s\S]+))?\)$/i.exec(v);
  if (varMatch) {
    const declared = customProp(varMatch[1], theme, from);
    if (declared !== undefined) return resolve(declared, theme, from, depth + 1);
    return varMatch[2] ? resolve(varMatch[2], theme, from, depth + 1) : null;
  }
  const hex = parseHex(v);
  if (hex) return { rgb: hex, a: 1 };
  return parseRgba(v);
}

/**
 * A custom property resolved the way the cascade resolves it: the nearest
 * ancestor that re-points it wins, inline over stylesheet. This is not
 * pedantry — the palette panels re-point --dl-faint INLINE so each specimen
 * shows its own theme's captions, and `.dl-scope` re-points properties for
 * the display surface. Reading the page-level token there would measure a
 * colour that is never painted.
 */
function customProp(name: string, theme: Theme, from?: Element | null): string | undefined {
  for (let n: Element | null = from ?? null; n; n = n.parentElement) {
    const inline = (n as HTMLElement).style?.getPropertyValue(name);
    if (inline) return inline;
    let fromSheet: string | undefined;
    for (const r of AT_REST) {
      const v = r.vars[name];
      if (v !== undefined && n.matches(r.selector)) fromSheet = v;
    }
    if (fromSheet !== undefined) return fromSheet;
  }
  return TOKENS[theme][name];
}

/**
 * Every rule in the sheet, in source order, as a jsdom-queryable selector and
 * the `color` / `background` it declares. Media-query and keyframe bodies are
 * dropped: nothing here evaluates a viewport or an animation frame.
 */
type Rule = { selector: string; color?: string; background?: string; vars: Record<string, string> };

function rules(): Rule[] {
  const css = stripComments(SRC);
  const start = css.indexOf("const CSS = `");
  if (start < 0) throw new Error("DesignLanguageClient: the CSS literal is gone");
  const sheet = css.slice(start + "const CSS = `".length, css.indexOf("\n`;", start));
  // Drop @media / @keyframes blocks whole — their bodies are nested braces
  // and none of them repaint a colour that applies at rest.
  const flat = sheet.replace(/@[a-z-]+[^{]*\{(?:[^{}]*\{[^{}]*\}\s*)*\}/gi, "");

  const out: Rule[] = [];
  for (const m of flat.matchAll(/(^|\n)([^{}\n][^{}]*)\{([^{}]*)\}/g)) {
    const selector = m[2].trim();
    if (!selector.startsWith(".dl-")) continue;
    if (selector.includes("::")) continue; // pseudo-elements: handled by hand
    const body = m[3];
    const color = /(?:^|;)\s*color\s*:\s*([^;]+)/.exec(body)?.[1]?.trim();
    const background = /(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/.exec(body)?.[1]?.trim();
    const vars: Record<string, string> = {};
    for (const v of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+)/g)) vars[v[1]] = v[2].trim();
    if (color || background || Object.keys(vars).length) out.push({ selector, color, background, vars });
  }
  return out;
}

const RULES = rules();

/** Selectors carrying a state jsdom cannot resolve at rest (hover, active…). */
const STATEFUL = /:(hover|active|focus|focus-visible|checked|disabled)\b/;
const AT_REST = RULES.filter((r) => !STATEFUL.test(r.selector));

/**
 * The last rule in source order whose selector matches — a deliberate
 * approximation of the cascade. This sheet is written so overrides come
 * later (`.dl-root.dark .dl-modal .dl-muted-t` after `.dl-muted-t`), which
 * is the same order a browser would land on for equal specificity and the
 * correct one where the override is heavier.
 */
function ruleValue(el: Element, prop: "color" | "background"): string | undefined {
  let found: string | undefined;
  for (const r of AT_REST) {
    if (r[prop] === undefined) continue;
    if (el.matches(r.selector)) found = r[prop];
  }
  return found;
}

/** What this one element paints behind itself, inline style winning. */
function paintOf(el: Element, theme: Theme): Paint | null {
  const inline = (el as HTMLElement).style;
  const declared = inline.background || inline.backgroundColor || ruleValue(el, "background");
  return declared ? resolve(declared, theme, el) : null;
}

/**
 * The opaque colour really behind `el`, compositing every translucent layer
 * between it and the first opaque one (`.dl-row-sel` at 8% over the table
 * surface, `.dl-switch` as a hairline over the page ground).
 */
function groundOf(el: Element | null, theme: Theme): RGB {
  const layers: Paint[] = [];
  for (let n: Element | null = el; n; n = n.parentElement) {
    const paint = paintOf(n, theme);
    if (!paint || paint.a === 0) continue;
    layers.push(paint);
    if (paint.a >= 1) break;
  }
  const base = layers[layers.length - 1];
  if (!base || base.a < 1) {
    throw new Error(`no opaque ground under <${el?.tagName.toLowerCase()} class="${el?.className}">`);
  }
  let c = base.rgb;
  for (let i = layers.length - 2; i >= 0; i--) c = over(layers[i].rgb, layers[i].a, c);
  return c;
}

/** The ink an element ends up with, and whether it came from an inline style. */
function inkOf(el: Element, theme: Theme): { paint: Paint; inline: boolean } | null {
  for (let n: Element | null = el; n; n = n.parentElement) {
    const own = (n as HTMLElement).style.color;
    if (own) {
      const p = resolve(own, theme, n);
      return p ? { paint: p, inline: true } : null;
    }
    const fromSheet = ruleValue(n, "color");
    if (fromSheet) {
      const p = resolve(fromSheet, theme, n);
      return p ? { paint: p, inline: false } : null;
    }
  }
  return null;
}

const describeEl = (el: Element) =>
  `<${el.tagName.toLowerCase()}${el.className ? ` class="${el.className}"` : ""}>`;

/* ------------------------------------------------------------------ */

describe("design-language — the parse behind every sweep below", () => {
  it("read the sheet's rules, so a broken parse cannot pass everything vacuously", () => {
    expect(AT_REST.length).toBeGreaterThan(20);
    // Spot-check both halves of what the sweeps depend on.
    expect(AT_REST.some((r) => r.selector === ".dl-muted-t" && r.color?.includes("--dl-muted"))).toBe(true);
    expect(AT_REST.some((r) => r.selector === ".dl-card" && r.background?.includes("--dl-raised"))).toBe(true);
    expect(AT_REST.some((r) => r.selector === ".dl-scope" && r.background?.includes("--dl-loud"))).toBe(true);
  });

  it("never mistakes a hover or checked rule for a rule that applies at rest", () => {
    // `.dl-btn-ghost:hover` repaints to --dl-text on --dl-hover-row; scoring
    // it as the resting paint would measure a state nobody is in.
    expect(RULES.some((r) => STATEFUL.test(r.selector))).toBe(true);
    expect(AT_REST.some((r) => STATEFUL.test(r.selector))).toBe(false);
  });

  it("resolves a var chain, an alpha paint and a fallback the way a browser would", () => {
    expect(resolve("var(--dl-accent)", "light")).toEqual({ rgb: [0, 47, 167], a: 1 });
    expect(resolve("var(--dl-accent)", "dark")).toEqual({ rgb: [0, 47, 167], a: 1 });
    expect(resolve("var(--dl-link)", "dark")).toEqual({ rgb: [124, 150, 255], a: 1 });
    // --dl-danger-fill is declared nowhere; .dl-btn-danger leans on the
    // fallback arm, so a broken fallback would silently unpaint the button.
    expect(TOKENS.light["--dl-danger-fill"]).toBeUndefined();
    expect(resolve("var(--dl-danger-fill, var(--dl-danger))", "light")).toEqual({ rgb: [190, 18, 60], a: 1 });
    expect(resolve("transparent", "light")).toBeNull();
  });
});

describe.each(["light", "dark"] as const)(
  "design-language (%s) — the focus ring is visible on every ground it lands on",
  (theme) => {
    // Rendered per test: testing-library unmounts between tests, so a
    // describe-level container is empty by the time the second one runs.
    const mount = () => render(<DesignLanguageClient initialTheme={theme} />).container;

    // `.dl-root :is(a, button, input, select, [tabindex]):focus-visible` —
    // read the ring's own paint back off the sheet rather than assuming it.
    const RING = (() => {
      const src = stripComments(SRC);
      const m = /:focus-visible\s*\{([^}]*)\}/.exec(src);
      const outline = m ? /outline\s*:\s*[^;]*?(var\([^)]*\)|#[0-9a-f]{3,8})/i.exec(m[1]) : null;
      return outline ? outline[1] : null;
    })();

    const focusablesIn = (root: Element) =>
      Array.from(
        root.querySelectorAll<HTMLElement>(".dl-root :is(a, button, input, select, [tabindex])"),
      ).filter((el) => !el.hasAttribute("disabled"));

    it("found the ring rule and something to focus — an empty sweep would pass vacuously", () => {
      const container = mount();
      expect(RING).not.toBeNull();
      expect(resolve(RING!, theme, container.querySelector(".dl-root"))).not.toBeNull();
      expect(focusablesIn(container).length).toBeGreaterThan(5);
      // The specimen that makes this guard worth having: a focusable sitting
      // on the near-black display panel, whose ground is NOT the page ground.
      expect(container.querySelectorAll(".dl-scope :is(a, button, input, select)").length).toBeGreaterThan(0);
    });

    it("clears the 3:1 non-text floor against the surface behind each control", () => {
      const failures: string[] = [];
      for (const el of focusablesIn(mount())) {
        // Resolved AT the control: a surface may re-point --dl-focus for its
        // own ground, which is the whole remedy for the display panel.
        const ring = resolve(RING!, theme, el)!;
        // `outline-offset: 2px` draws the ring OUTSIDE the control, so it is
        // read against the parent's ground — the control's own fill, and any
        // inline border fix on it, cannot rescue it.
        const ground = groundOf(el.parentElement, theme);
        const painted = ring.a >= 1 ? ring.rgb : over(ring.rgb, ring.a, ground);
        const ratio = contrast(painted, ground);
        if (ratio < NON_TEXT) failures.push(`${describeEl(el)} — ring ${ratio.toFixed(2)}:1`);
      }
      expect(failures).toEqual([]);
    });
  },
);

describe.each(["light", "dark"] as const)(
  "design-language (%s) — ink that arrives through a class clears AA",
  (theme) => {
    const mount = () => render(<DesignLanguageClient initialTheme={theme} />).container;

    // Leaf text only: an element whose own text nodes are what a reader sees.
    // Inline-painted ink is deliberately out of scope — the palette-panel,
    // status and hard-coded-pair guards already own it, and re-measuring it
    // here would just duplicate them.
    const leavesIn = (root: Element) =>
      Array.from(root.querySelectorAll<HTMLElement>(".dl-root *")).filter(
        (el) =>
          Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? "").trim().length > 0) &&
          inkOf(el, theme)?.inline === false,
      );

    it("found class-painted text at all — an empty sweep would pass vacuously", () => {
      expect(leavesIn(mount()).length).toBeGreaterThan(20);
    });

    it("reads every one of them against the surface really beneath it", () => {
      const failures: string[] = [];
      for (const el of leavesIn(mount())) {
        const ink = inkOf(el, theme)!;
        const ground = groundOf(el, theme);
        const painted = ink.paint.a >= 1 ? ink.paint.rgb : over(ink.paint.rgb, ink.paint.a, ground);
        const ratio = contrast(painted, ground);
        if (ratio < AA) {
          failures.push(`${describeEl(el)} "${(el.textContent ?? "").trim().slice(0, 40)}" — ${ratio.toFixed(2)}:1`);
        }
      }
      expect(failures).toEqual([]);
    });

    it("measures the modal on the surface it actually sits on, not the page's", () => {
      // In Night the modal is --dl-elevated (#1B2A4A), a THIRD surface: ink
      // measured against --dl-raised there would be measuring the wrong wall.
      const modal = mount().querySelector(".dl-modal");
      expect(modal).not.toBeNull();
      const expected = theme === "dark" ? TOKENS.dark["--dl-elevated"] : TOKENS.light["--dl-raised"];
      expect(groundOf(modal, theme)).toEqual(resolve(expected, theme)!.rgb);
    });
  },
);

describe.each(["light", "dark"] as const)(
  "design-language (%s) — selected text survives being selected",
  (theme) => {
    const mount = () => render(<DesignLanguageClient initialTheme={theme} />).container;

    const selection = (() => {
      const src = stripComments(SRC);
      const sel = theme === "dark" ? ".dl-root.dark ::selection" : ".dl-root ::selection";
      const m = new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`).exec(src);
      if (!m) return null;
      const bg = /background\s*:\s*([^;]+)/.exec(m[1])?.[1]?.trim();
      const fg = /color\s*:\s*([^;]+)/.exec(m[1])?.[1]?.trim();
      return bg && fg ? { bg: resolve(bg, theme), fg: resolve(fg, theme) } : null;
    })();

    it("declares both halves of the selection paint — one missing is the defect", () => {
      expect(selection?.bg).not.toBeNull();
      expect(selection?.fg).not.toBeNull();
      expect(selection!.fg!.a).toBe(1);
    });

    it("clears AA on every opaque ground the page paints text on", () => {
      // ::selection repaints the ground under the dragged text, so the pair
      // that matters is the selection's own colour on the selection's own
      // background composited over whatever surface the text was sitting on.
      // No element wears this rule, so no DOM sweep can ever reach it.
      // The page's own SURFACES only. The palette specimens paint literal
      // hexes (a white chip, a #077453 chip) to show what the colours look
      // like; text dragged across one of those is reading a specimen, not a
      // surface the language ever ships. Taking the surface set from the
      // declared tokens but INTERSECTING it with what the DOM really paints
      // keeps the sweep honest — drop the modal and the count falls.
      const surfaceTokens = ["--dl-bg", "--dl-raised", "--dl-loud", "--dl-elevated"] as const;
      const surfaces = new Set(
        surfaceTokens.map((t) => resolve(TOKENS[theme][t], theme)!.rgb.join(",")),
      );
      const grounds = new Map<string, RGB>();
      for (const el of Array.from(mount().querySelectorAll<HTMLElement>(".dl-root *"))) {
        const hasText = Array.from(el.childNodes).some(
          (n) => n.nodeType === 3 && (n.textContent ?? "").trim().length > 0,
        );
        if (!hasText) continue;
        const g = groundOf(el, theme);
        if (surfaces.has(g.join(","))) grounds.set(g.join(","), g);
      }
      expect(grounds.size).toBeGreaterThan(2);

      const failures: string[] = [];
      for (const g of grounds.values()) {
        const bg = selection!.bg!;
        const painted = bg.a >= 1 ? bg.rgb : over(bg.rgb, bg.a, g);
        const ratio = contrast(selection!.fg!.rgb, painted);
        if (ratio < AA) failures.push(`selection over rgb(${g.join(",")}) — ${ratio.toFixed(2)}:1`);
      }
      expect(failures).toEqual([]);
    });
  },
);
