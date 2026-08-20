/**
 * The design-language page's colour cascade, emulated well enough to measure.
 *
 * jsdom has no cascade and no layout: `getComputedStyle` returns the inline
 * style and nothing else, so no contrast guard on this page can ask the DOM
 * "what colour is really behind this?". This module answers it from the two
 * things that ARE available — the shipped `<style>` literal and the rendered
 * tree — by resolving `var()` chains against the nearest ancestor that
 * re-points the token, and compositing every translucent layer down to the
 * first opaque one.
 *
 * Extracted verbatim from design-language-ground-contrast.test.tsx so the
 * inline-ink guard beside it measures grounds the SAME way. Two copies of a
 * cascade emulator drift, and the copy that drifts quietly is the one that
 * stops finding defects.
 *
 * Its own parse and var-resolution are floored by the three preconditions at
 * the top of design-language-ground-contrast.test.tsx, which fail loudly if a
 * sheet change breaks the emulator rather than the page.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const SRC = readFileSync(
  join(__dirname, "..", "..", "app", "review", "harness", "design-language", "DesignLanguageClient.tsx"),
  "utf8",
);
export const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

export const AA = 4.5; // WCAG 1.4.3 — normal-size text
export const AA_LARGE = 3; // WCAG 1.4.3 — >= 24px, or >= 18.66px bold
export const NON_TEXT = 3; // WCAG 1.4.11 — UI components and graphical objects

/* ---------------- colour ------------------------------------------ */

export type RGB = readonly [number, number, number];
export type Paint = { rgb: RGB; a: number };

export function parseHex(hex: string): RGB | null {
  const m = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim());
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}

export function parseRgba(v: string): Paint | null {
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[,/]\s*([\d.]+)\s*)?\)$/i.exec(v.trim());
  if (!m) return null;
  return { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], a: m[4] === undefined ? 1 : Number(m[4]) };
}

export function over(fg: RGB, a: number, bg: RGB): RGB {
  return [0, 1, 2].map((i) => Math.round(a * fg[i] + (1 - a) * bg[i])) as unknown as RGB;
}

export function luminance([r, g, b]: RGB): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function contrast(a: RGB, b: RGB): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/* ---------------- the shipped stylesheet --------------------------- */

/** Custom properties declared by one rule of the scoped stylesheet. */
export function tokensOf(selector: string): Record<string, string> {
  const src = stripComments(SRC);
  const i = src.indexOf(`\n${selector} {`);
  if (i < 0) throw new Error(`DesignLanguageClient: no CSS rule for "${selector}"`);
  const end = src.indexOf("\n}", i);
  if (end < 0) throw new Error(`DesignLanguageClient: unterminated rule "${selector}"`);
  const out: Record<string, string> = {};
  for (const m of src.slice(i, end).matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

export const DAY = tokensOf(".dl-root");
// `.dl-root.dark` only overrides; the rest still cascades from `.dl-root` on
// the same element. Resolve it the way the browser does.
export const NIGHT = { ...DAY, ...tokensOf(".dl-root.dark") };
export const TOKENS = { light: DAY, dark: NIGHT } as const;

export type Theme = keyof typeof TOKENS;

/**
 * Resolve a CSS value — hex, rgb/rgba, or a `var(--x, fallback)` chain — to a
 * paint. `transparent` and anything unrecognised come back null so callers
 * keep walking rather than inventing a colour.
 */
export function resolve(value: string, theme: Theme, from?: Element | null, depth = 0): Paint | null {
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
export function customProp(name: string, theme: Theme, from?: Element | null): string | undefined {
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
export type Rule = { selector: string; color?: string; background?: string; vars: Record<string, string> };

export function rules(): Rule[] {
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

export const RULES = rules();

/** Selectors carrying a state jsdom cannot resolve at rest (hover, active…). */
export const STATEFUL = /:(hover|active|focus|focus-visible|checked|disabled)\b/;
export const AT_REST = RULES.filter((r) => !STATEFUL.test(r.selector));

/**
 * The last rule in source order whose selector matches — a deliberate
 * approximation of the cascade. This sheet is written so overrides come
 * later (`.dl-root.dark .dl-modal .dl-muted-t` after `.dl-muted-t`), which
 * is the same order a browser would land on for equal specificity and the
 * correct one where the override is heavier.
 */
export function ruleValue(el: Element, prop: "color" | "background"): string | undefined {
  let found: string | undefined;
  for (const r of AT_REST) {
    if (r[prop] === undefined) continue;
    if (el.matches(r.selector)) found = r[prop];
  }
  return found;
}

/** What this one element paints behind itself, inline style winning. */
export function paintOf(el: Element, theme: Theme): Paint | null {
  const inline = (el as HTMLElement).style;
  const declared = inline.background || inline.backgroundColor || ruleValue(el, "background");
  return declared ? resolve(declared, theme, el) : null;
}

/**
 * The opaque colour really behind `el`, compositing every translucent layer
 * between it and the first opaque one (`.dl-row-sel` at 8% over the table
 * surface, `.dl-switch` as a hairline over the page ground).
 */
export function groundOf(el: Element | null, theme: Theme): RGB {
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
export function inkOf(el: Element, theme: Theme): { paint: Paint; inline: boolean } | null {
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

export const describeEl = (el: Element) =>
  `<${el.tagName.toLowerCase()}${el.className ? ` class="${el.className}"` : ""}>`;
