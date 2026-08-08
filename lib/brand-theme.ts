/**
 * Brand theme CSS generation — PURE module (no React, no "use client").
 *
 * Single source of truth for turning a brand/community's stored
 * `User.brandColors` JSON (`{ primary, secondary, background }`) into the CSS
 * override block that re-skins the app (design-system CSS variables, the V2.1
 * ACCENT TOKENS the redesign rebound every accent surface onto — see the
 * "V2.1 ACCENT TOKENS" section below — and hardcoded Tailwind `blue-*`
 * utilities). Extracted from
 * `components/brand/BrandThemeInjector.tsx` so the SAME theme can be applied:
 *
 *  - on brand/community LOGIN surfaces (session-driven `BrandThemeInjector`,
 *    which ALSO pairs with the sidebar's brand-logo swap), and
 *  - on CREATOR-FACING brand surfaces (prop-driven `BrandThemeStyle` on the
 *    brand-sponsored campaign page + community member view), where the theme
 *    applies but the Ripple logo is deliberately KEPT.
 *
 * The logo swap lives in `components/layout/Sidebar.tsx` (brand sessions
 * only) and is intentionally NOT part of this module — theme and logo are
 * decoupled by construction.
 */

export interface BrandThemeColors {
  primary?: string;
  secondary?: string;
  /** Optional custom page background. null/undefined = default theme bg. */
  background?: string | null;
}

function parseHex(hex: string): [number, number, number] | null {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim());
  if (!m) return null;
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

export function isValidHex(hex: string | null | undefined): hex is string {
  return typeof hex === "string" && parseHex(hex) !== null;
}

/** WCAG relative luminance (0 = black … 1 = white). */
function luminance(hex: string): number {
  const rgb = parseHex(hex);
  if (!rgb) return 1;
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Readable foreground (text/icon) color for content sitting ON TOP OF a
 * given hex background. Dark ink on light backgrounds, white on dark ones —
 * WCAG ~0.6 luminance is the cream/white threshold (same rule `primaryColorCss`
 * below uses for `--color-primary-foreground`; that call site now delegates
 * here so there is ONE source of truth). Every raw-hex `style={{}}` site in
 * the app (invite cards, campaign accents, sidebar tiles) should call this
 * instead of re-deriving the threshold.
 *
 * Invalid/unparseable hex → "#ffffff", matching the historical default at
 * every call site this replaces (white text when no brand color is set).
 */
export function readableForeground(hex: string): string {
  if (!isValidHex(hex)) return "#ffffff";
  return luminance(hex) > 0.6 ? "#1a1a1a" : "#ffffff";
}

/**
 * Readable foreground for content sitting on a two-stop CSS gradient (e.g.
 * `linear-gradient(135deg, primary, secondary)`, as in BrandSidebar's
 * gradient tile). Uses the AVERAGE luminance of the two stops against the
 * same 0.6 threshold. Falls back to "#ffffff" only if BOTH stops are
 * unparseable (matches `readableForeground`'s invalid-input default).
 */
export function readableForegroundForGradient(
  hexA: string,
  hexB: string,
): string {
  if (!isValidHex(hexA) && !isValidHex(hexB)) return "#ffffff";
  const avg = (luminance(hexA) + luminance(hexB)) / 2;
  return avg > 0.6 ? "#1a1a1a" : "#ffffff";
}

function rgbString(hex: string): string {
  const rgb = parseHex(hex);
  return rgb ? `${rgb[0]} ${rgb[1]} ${rgb[2]}` : "59 130 246";
}

function darken(hex: string, factor = 0.88): string {
  const rgb = parseHex(hex);
  if (!rgb) return hex;
  const hx = (n: number) => Math.round(n * factor).toString(16).padStart(2, "0");
  return `#${hx(rgb[0])}${hx(rgb[1])}${hx(rgb[2])}`;
}

function lighten(hex: string, factor = 1.15): string {
  const rgb = parseHex(hex);
  if (!rgb) return hex;
  const hx = (n: number) =>
    Math.min(255, Math.round(n * factor)).toString(16).padStart(2, "0");
  return `#${hx(rgb[0])}${hx(rgb[1])}${hx(rgb[2])}`;
}

/* ── V2.1 ACCENT TOKENS ────────────────────────────────────────────────────
   The V2 redesign moved every accent surface off `--color-primary` and onto a
   small token set (`--link`, `--focus`, `--sel`, `--accent-fill`,
   `--accent-fill-label`, `--accent-fill-border`) declared in app/globals.css.
   This module used to override `--color-primary` ONLY, so a themed org kept
   the app's Klein blue everywhere those tokens are bound — owner report: "if
   you go onto a community everything is still trying to be blue when it should
   be the community or brand's set colors". The page ground went warm (this
   module reaches `--background`) while the title word and the active toggle
   stayed Klein.

   THE HARD PART IS CONTRAST, NOT PLUMBING. An org may pick a near-white cream
   (#FDF0D5 in the reported case). Assigning it straight to `--link` puts cream
   text on light paper. So the tokens split by ROLE:

     --link / --focus / --sel  sit ON THE PAGE GROUND. They carry the org's
       pigment only if it is legible there; otherwise the pigment's HSL
       LIGHTNESS is walked (hue and saturation held) to the NEAREST value that
       clears 4.5:1 against that ground. Nearest, so a legible pigment is
       returned byte-identical and an illegible one is moved the minimum
       distance that still reads as the org's colour.

     --accent-fill is A SOLID FILL. It keeps the org's pigment EXACTLY — "the
       pigment does not change in the dark" is the shipped rule, and an org
       that picked cream must get a cream button. `--accent-fill-label` is then
       measured AGAINST THAT FILL rather than assumed white, and
       `--accent-fill-border` draws the button's edge whenever the fill itself
       is under 3:1 on the ground (exactly what Night does for true Klein).

   NIGHT STILL LIFTS. globals.css lifts the Day link #002FA7 to #7C96FF at
   night because the ground goes near-black. That behaviour is not special-
   cased here, it FALLS OUT: the derivation is driven by the ground, and the
   night ground is dark, so a dark org pigment is lifted for exactly the same
   reason. A custom `--background` applies to BOTH schemes (see backgroundCss),
   so when one is set both blocks derive against it.

   DEFAULT UNTOUCHED. Nothing here is emitted for an org with no custom colour
   — `buildBrandThemeCss` still returns null — so the shipped Klein palette in
   globals.css is what renders. Pinned in lib/__tests__/brand-theme-accent.test.ts.

   BRAND == COMMUNITY. Both portals mount the same `BrandThemeInjector`
   (app/brand/layout.tsx / app/community/layout.tsx) over this same pure
   module, so the two sides cannot diverge by construction. */

/** WCAG AA floor for anything that may carry text. */
const TEXT_CONTRAST_FLOOR = 4.5;
/** WCAG non-text (graphic) floor — what a button's edge must clear. */
const GRAPHIC_CONTRAST_FLOOR = 3;
/** Lightness search granularity: one step per 8-bit level. */
const LIGHTNESS_STEPS = 256;
/** `--sel` alphas, keyed off the GROUND (not the scheme name) — these are the
 *  two values globals.css ships (0.08 on the Day ground, 0.14 on the
 *  near-black Night one), so the rule reproduces the default by derivation. */
const SEL_ALPHA_ON_DARK = 0.14;
const SEL_ALPHA_ON_LIGHT = 0.08;
/** Same "is this ground dark?" threshold `backgroundCss` uses below. */
const DARK_GROUND_LUMINANCE = 0.45;

/* ── The alpha plates a custom ground is dressed with ──────────────────────
   `backgroundCss` below paints --surface / --glass-bg as translucent white
   over the org's ground, and --surface-solid / --elevated as the OPAQUE
   plates the same lift resolves to. The alphas live here as named constants
   because `resolveSurfaces` has to composite the SAME numbers to know what a
   link will actually land on: two copies of 0.07 is how a derivation starts
   measuring against a surface that is not the one rendering. */
const SURFACE_ALPHA_ON_DARK = 0.07;
const SURFACE_ALPHA_ON_LIGHT = 0.85;
const GLASS_ALPHA_ON_DARK = 0.05;
const GLASS_ALPHA_ON_LIGHT = 0.7;
/** The modal/popover plate: one step further from a dark ground than --surface. */
const ELEVATED_ALPHA_ON_DARK = 0.14;

/**
 * The grounds and accent pigment app/globals.css ships. Duplicating literals
 * across files is how palettes drift, so the accent guard re-reads globals.css
 * and fails if these three stop matching `--background` (Day), `--background`
 * (Night) and `--accent-fill`.
 */
export const DEFAULT_DAY_GROUND = "#FAFAFA";
export const DEFAULT_NIGHT_GROUND = "#0B0905";
export const DEFAULT_ACCENT_PIGMENT = "#002FA7";

/* ── EVERY SURFACE A LINK CAN LAND ON ──────────────────────────────────────
   `--link` / `--focus` are not spent on the page ground alone: the same text
   sits inside `.surface-card` (--surface), `.glass-panel` (--glass-bg),
   opaque plates (--surface-solid) and, in Night, modals and popovers
   (--elevated). Those are DIFFERENT colours from --background, so a link
   derived to clear AA on the ground only is not AA on a card. Worked example
   that shipped: pigment #FDF0D5 on a custom ground #6F6F6F derived #FDF2DB —
   4.52:1 on the ground, 3.92:1 on the resulting --surface, i.e. sub-AA on
   every card.

   So the derivation takes a LIST, ground FIRST, and these two maps are what
   globals.css ships for the untouched palette. The accent guard re-reads
   globals.css and fails if any entry stops matching the token it names.

   --elevated is Night-only ON PURPOSE, and this is not a shortcut: all three
   consumers write `bg-[var(--surface)] dark:bg-[var(--elevated)]`
   (PostPlannerTable, Sidebar, WorkspaceSidebar), so Day's --elevated is
   dormant — and Day's value is literally the same ink as --foreground, which
   no light-ground link could ever clear 4.5:1 against. Same reasoning as
   __tests__/design/palette-contrast.test.ts's Night-only --elevated pairing. */
export const DEFAULT_DAY_SURFACES: Readonly<Record<string, string>> = {
  "--background": DEFAULT_DAY_GROUND,
  "--surface": "#FFFFFF",
  "--surface-solid": "#FFFFFF",
  "--glass-bg": "#FFFFFF",
};
export const DEFAULT_NIGHT_SURFACES: Readonly<Record<string, string>> = {
  "--background": DEFAULT_NIGHT_GROUND,
  "--surface": "#16120A",
  "--surface-solid": "#16120A",
  "--glass-bg": "#16120A",
  "--elevated": "#342918",
};

/** WCAG 2.x contrast ratio between two hex colors (symmetric). */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** hex → [hue 0-360, saturation 0-1, lightness 0-1]; null on unparseable hex. */
function hexToHsl(hex: string): [number, number, number] | null {
  const parsed = parseHex(hex);
  if (!parsed) return null;
  const [r, g, b] = parsed.map((c) => c / 255) as [number, number, number];
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  const d = mx - mn;
  if (d === 0) return [0, 0, l]; // achromatic — also dodges the /0 below
  const s = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (mx === r) h = ((g - b) / d) % 6;
  else if (mx === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}

/** [hue, saturation, lightness] → hex. Inverse of `hexToHsl` (± rounding). */
function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let rgb: [number, number, number];
  if (h < 60) rgb = [c, x, 0];
  else if (h < 120) rgb = [x, c, 0];
  else if (h < 180) rgb = [0, c, x];
  else if (h < 240) rgb = [0, x, c];
  else if (h < 300) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  const hx = (n: number) =>
    Math.round((n + m) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${hx(rgb[0])}${hx(rgb[1])}${hx(rgb[2])}`;
}

/** `white` at `alpha` composited over `bg`, as an opaque hex — what a
 *  translucent plate in `backgroundCss` ACTUALLY renders as. */
function whitePlate(alpha: number, bg: string): string {
  const rgb = parseHex(bg);
  if (!rgb) return bg;
  const hx = (n: number) =>
    Math.round(255 * alpha + n * (1 - alpha))
      .toString(16)
      .padStart(2, "0");
  return `#${hx(rgb[0])}${hx(rgb[1])}${hx(rgb[2])}`;
}

/**
 * Every surface a link can land on, GROUND FIRST, for one scheme.
 *
 * With no custom background these are the shipped globals.css values. With
 * one, they are what `backgroundCss` below actually paints — resolved to
 * OPAQUE colours, because a translucent --surface renders as itself
 * composited over the org's ground, not as the value in the declaration.
 */
export function resolveSurfaces(
  scheme: "day" | "night",
  background?: string | null,
): string[] {
  if (!isValidHex(background)) {
    const shipped =
      scheme === "night" ? DEFAULT_NIGHT_SURFACES : DEFAULT_DAY_SURFACES;
    return Object.values(shipped);
  }
  const dark = luminance(background) < DARK_GROUND_LUMINANCE;
  const surface = whitePlate(
    dark ? SURFACE_ALPHA_ON_DARK : SURFACE_ALPHA_ON_LIGHT,
    background,
  );
  const glass = whitePlate(
    dark ? GLASS_ALPHA_ON_DARK : GLASS_ALPHA_ON_LIGHT,
    background,
  );
  const surfaces = [background, surface, surface, glass];
  if (scheme === "night") {
    surfaces.push(
      dark ? whitePlate(ELEVATED_ALPHA_ON_DARK, background) : "#ffffff",
    );
  }
  return surfaces;
}

/**
 * The org's `pigment`, made legible on EVERY surface in `surfaces` — the
 * derivation behind `--link` / `--focus` / `--sel` / `--accent-fill-border`.
 * `surfaces[0]` is the page ground and is the one non-negotiable constraint.
 *
 * Returns the pigment UNCHANGED when it already clears `floor` everywhere (a
 * community whose cream sits on its own dark-brown background keeps the exact
 * cream it chose). Otherwise it walks HSL LIGHTNESS — hue and saturation held,
 * so the result is still recognisably the org's colour — to the NEAREST
 * lightness in either direction that clears the floor on ALL of them, and
 * prefers the smaller (darker-first) move.
 *
 * Why lightness rather than a mix toward white/black: mixing desaturates, and
 * the shipped Night lift is itself a pure lightness move (Klein #002FA7 and
 * #7C96FF are both HSL S=1.00 at h≈223°/228°, L 0.33 → 0.74).
 *
 * ── WHEN THE SET IS UNSATISFIABLE ─────────────────────────────────────────
 * A colour clears `floor` against every surface iff it is darker than all of
 * them or lighter than all of them, so a solution exists IFF
 *   min(luminance) >= floor*0.05 - 0.05   (a dark link works), OR
 *   max(luminance) <= 1.05/floor - 0.05   (a light link works).
 * A near-white or near-black ground satisfies one of those comfortably. A
 * MID-LUMINANCE ground does not: on #6F6F6F (luminance 0.159) the ground
 * itself wants a light link (white 5.02:1, black only 4.18:1) while the
 * --surface it resolves to, #797979, wants a dark one (black 4.96:1, white
 * 4.24:1). No colour is AA on both — and --foreground is already sub-AA on
 * that card at 3.82:1, i.e. such a ground is under-specified for text
 * generally, not just for links.
 *
 * In that case this keeps the ground guarantee (the surface most pixels are)
 * and MAXIMISES THE WORST remaining ratio, tie-broken toward the org's own
 * lightness. That is a strictly better answer than the ground-only walk,
 * never a worse one, and the guard asserts the AA-everywhere result whenever
 * the set is satisfiable — the satisfiability predicate above is recomputed
 * there from the surfaces, so it cannot rubber-stamp a case it should catch.
 *
 * Termination: L=0 and L=1 are always tested (the walk clamps), and
 * `max(contrast(black, g), contrast(white, g)) >= 4.58` for EVERY sRGB ground
 * (the minimax is at ground luminance ≈0.179), so `surfaces[0]` is always
 * satisfiable and the final fallback is dead code kept only to make this a
 * total function.
 */
export function readableOnSurfaces(
  pigment: string,
  surfaces: readonly string[],
  floor: number = TEXT_CONTRAST_FLOOR,
): string {
  if (!isValidHex(pigment) || surfaces.length === 0) return pigment;
  if (!surfaces.every((s) => isValidHex(s))) return pigment;
  const clearsAll = (c: string) =>
    surfaces.every((s) => contrastRatio(c, s) >= floor);
  if (clearsAll(pigment)) return pigment;
  const hsl = hexToHsl(pigment);
  if (!hsl) return pigment;
  const [h, s, l] = hsl;
  const at = (level: number) => hslToHex(h, s, Math.min(1, Math.max(0, level)));

  // Nearest lightness — darker first on a tie — that clears the floor on ALL.
  for (let i = 1; i <= LIGHTNESS_STEPS; i++) {
    const darker = at(l - i / LIGHTNESS_STEPS);
    if (clearsAll(darker)) return darker;
    const lighter = at(l + i / LIGHTNESS_STEPS);
    if (clearsAll(lighter)) return lighter;
  }

  // Unsatisfiable: hold the ground, then maximise the worst other surface.
  const ground = surfaces[0];
  let best: string | null = null;
  let bestWorst = Number.NEGATIVE_INFINITY;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let i = 0; i <= LIGHTNESS_STEPS; i++) {
    const level = i / LIGHTNESS_STEPS;
    const candidate = at(level);
    if (contrastRatio(candidate, ground) < floor) continue;
    const worst = surfaces.reduce(
      (acc, surface) => Math.min(acc, contrastRatio(candidate, surface)),
      Number.POSITIVE_INFINITY,
    );
    const distance = Math.abs(level - l);
    if (worst > bestWorst || (worst === bestWorst && distance < bestDistance)) {
      best = candidate;
      bestWorst = worst;
      bestDistance = distance;
    }
  }
  if (best) return best;
  const black = hslToHex(h, s, 0);
  const white = hslToHex(h, s, 1);
  return contrastRatio(black, ground) >= contrastRatio(white, ground)
    ? black
    : white;
}

/**
 * Single-surface form of `readableOnSurfaces`. Kept as its own export because
 * some pairings genuinely have exactly one surface (Night's lift of a dark org
 * pigment against the night ground).
 */
export function readableOnGround(
  pigment: string,
  ground: string,
  floor: number = TEXT_CONTRAST_FLOOR,
): string {
  if (!isValidHex(ground)) return pigment;
  return readableOnSurfaces(pigment, [ground], floor);
}

/**
 * Readable label for text sitting ON the solid `--accent-fill`.
 *
 * `readableForeground`'s 0.6-luminance switch is the house rule and is tried
 * FIRST, so there is still one source of truth for "dark ink or white". But
 * that switch is a THRESHOLD, not a measurement: a saturated mid-tone fill
 * (#E1306C, luminance 0.19) gets white at only 4.34:1. So the choice is
 * VERIFIED against the actual fill and escalates to pure #ffffff/#000000 when
 * the house answer misses AA. Verified exhaustively over all 16,777,216 sRGB
 * fills: this always lands at or above 4.5:1 (worst case ≈4.50).
 */
export function accentFillLabel(fill: string): string {
  if (!isValidHex(fill)) return "#ffffff";
  const house = readableForeground(fill);
  if (contrastRatio(house, fill) >= TEXT_CONTRAST_FLOOR) return house;
  const extremes = ["#ffffff", "#000000"];
  for (const candidate of extremes) {
    if (contrastRatio(candidate, fill) >= TEXT_CONTRAST_FLOOR) return candidate;
  }
  return extremes.reduce((best, candidate) =>
    contrastRatio(candidate, fill) > contrastRatio(best, fill) ? candidate : best,
  );
}

/** `rgba(r, g, b, a)` from a hex — matches globals.css's own tint syntax. */
function rgbaString(hex: string, alpha: number): string {
  const rgb = parseHex(hex);
  const [r, g, b] = rgb ?? [0, 47, 167];
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** One scheme's worth of V2.1 accent tokens, derived against every surface
 *  the scheme can render them on (`surfaces[0]` is the page ground). */
function accentBlock(
  selector: string,
  pigment: string,
  surfaces: readonly string[],
): string {
  const ground = surfaces[0];
  const link = readableOnSurfaces(pigment, surfaces, TEXT_CONTRAST_FLOOR);
  const selAlpha =
    luminance(ground) < DARK_GROUND_LUMINANCE
      ? SEL_ALPHA_ON_DARK
      : SEL_ALPHA_ON_LIGHT;
  // The fill KEEPS the org's pigment; its edge is what makes it visible when
  // the pigment is close to the surface under it (cream on paper, Klein on
  // near-black). Measured on EVERY surface, not just the ground: a fill that
  // is only visible on the page but vanishes inside a card has no shape there.
  const fillBorder = surfaces.every(
    (surface) => contrastRatio(pigment, surface) >= GRAPHIC_CONTRAST_FLOOR,
  )
    ? "transparent"
    : link;

  return `
    ${selector} {
      --link: ${link};
      --focus: ${link};
      --sel: ${rgbaString(link, selAlpha)};
      --accent-fill: ${pigment};
      --accent-fill-label: ${accentFillLabel(pigment)};
      --accent-fill-border: ${fillBorder};
    }
  `;
}

/**
 * Both schemes' accent tokens. The `.dark` block MUST come after the
 * `:root, .light` one: this CSS is injected UNLAYERED (so it outranks
 * globals.css's `@layer base`), and `:root` matches the same <html> element
 * that carries the `dark` class at equal specificity — source order is the
 * only tiebreak. Emitting a partial `.dark` block would leave globals.css's
 * layered night values losing to our own `:root` day values.
 */
function accentTokensCss(pigment: string, background?: string | null): string {
  return [
    accentBlock(":root, .light", pigment, resolveSurfaces("day", background)),
    accentBlock(".dark", pigment, resolveSurfaces("night", background)),
  ].join("\n");
}

/**
 * Build CSS variable overrides for a custom page background that keep text and
 * surfaces readable. Picks light text + translucent-white cards on dark
 * backgrounds, dark text + light cards on light backgrounds.
 *
 * --surface-solid and --elevated are RESOLVED FROM THE ORG'S GROUND rather
 * than pinned to a fixed zinc, and `resolveSurfaces` above composites the
 * exact same alphas so the accent derivation measures the surfaces that
 * actually render:
 *   - globals.css ships --surface-solid IDENTICAL to --surface in both themes
 *     (Day #FFFFFF/#FFFFFF, Night #16120A/#16120A) — it is the opaque twin of
 *     --surface, not a separate colour. The old fixed `#18181b` broke that
 *     invariant, putting a neutral zinc plate next to a ground-tinted card.
 *   - --elevated was not overridden AT ALL, so a themed org kept Night's warm
 *     brown #342918 for modals and popovers. On a LIGHT org ground that block
 *     also gets --foreground #111111, i.e. dark ink on a dark brown plate at
 *     1.41:1, and no link colour can be AA on both a light ground and a dark
 *     modal. It now follows the ground like every other surface here.
 */
function backgroundCss(bg: string): string {
  const dark = luminance(bg) < DARK_GROUND_LUMINANCE;
  const fg = dark ? "#f4f4f5" : "#111111";
  const textMuted = dark ? "#a1a1aa" : "#52525b";
  const textDim = dark ? "#8a8a93" : "#71717a";
  const surfaceAlpha = dark ? SURFACE_ALPHA_ON_DARK : SURFACE_ALPHA_ON_LIGHT;
  const surface = `rgba(255,255,255,${surfaceAlpha})`;
  const surfaceSolid = whitePlate(surfaceAlpha, bg);
  const elevated = dark ? whitePlate(ELEVATED_ALPHA_ON_DARK, bg) : "#ffffff";
  const surfaceSecondary = dark
    ? "rgba(255,255,255,0.04)"
    : "rgba(255,255,255,0.6)";
  const surfaceHover = dark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.05)";
  const border = dark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.1)";
  const glassBg = `rgba(255,255,255,${
    dark ? GLASS_ALPHA_ON_DARK : GLASS_ALPHA_ON_LIGHT
  })`;
  const glassHover = dark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.04)";
  const inputBg = dark ? "rgba(255,255,255,0.06)" : "rgba(255,255,255,0.9)";
  const inputBorder = dark ? "rgba(255,255,255,0.14)" : "rgba(0,0,0,0.12)";
  const inputText = dark ? "#f4f4f5" : "#111111";
  const inputPlaceholder = dark ? "#71717a" : "#9ca3af";

  return `
    :root, .light, .dark {
      --background: ${bg};
      --foreground: ${fg};
      --surface: ${surface};
      --surface-secondary: ${surfaceSecondary};
      --surface-hover: ${surfaceHover};
      --surface-solid: ${surfaceSolid};
      --elevated: ${elevated};
      --glass-bg: ${glassBg};
      --glass-border: ${border};
      --glass-hover: ${glassHover};
      --glass-text: ${fg};
      --glass-text-muted: ${textMuted};
      --glass-text-dim: ${textDim};
      --input-bg: ${inputBg};
      --input-border: ${inputBorder};
      --input-text: ${inputText};
      --input-placeholder: ${inputPlaceholder};
    }
    body { background-color: ${bg}; color: ${fg}; }
    /* The Ripple logo follows the THEMED background, not the light/dark mode
       toggle: a dark brand background in light mode must show the light
       wordmark (and vice versa) — Tailwind's dark: variant can't see brand
       themes (owner report: black "Ripple" wordmark on a dark community
       background). */
    img[data-logo-variant="dark"] { display: ${dark ? "none" : "block"} !important; }
    img[data-logo-variant="light"] { display: ${dark ? "block" : "none"} !important; }
  `;
}

/** CSS overrides remapping the design system's blue accents to the brand color. */
function primaryColorCss(primary: string): string {
  const primaryHover = darken(primary, 0.88);
  const primaryLight = lighten(primary, 1.15); // used for dark:text-blue-400 equivalent
  const rgb = rgbString(primary); // space-separated RGB for opacity modifiers
  // Readable text ON the primary color: dark ink on light brand colors (e.g. a
  // cream/beige primary), white on dark ones. Buttons that fill with
  // --color-primary use this instead of hardcoded white (which is unreadable
  // on a light brand color). See `readableForeground` for the shared rule.
  const primaryFg = readableForeground(primary);

  return `
    /* Override design-system CSS variables */
    :root, .dark:root, .dark {
      --color-primary: ${primary};
      --color-primary-hover: ${primaryHover};
      --color-primary-foreground: ${primaryFg};
    }

    /* Override Tailwind blue utilities — themed surfaces only */
    .text-blue-300, .text-blue-400, .text-blue-500,
    .text-blue-600, .text-blue-700 {
      color: ${primary} !important;
    }
    .dark .dark\\:text-blue-300,
    .dark .dark\\:text-blue-400,
    .dark .dark\\:text-blue-500 {
      color: ${primaryLight} !important;
    }
    .hover\\:text-blue-500:hover, .hover\\:text-blue-400:hover,
    .hover\\:text-blue-600:hover, .hover\\:text-blue-300:hover {
      color: ${primaryLight} !important;
    }

    .bg-blue-500, .bg-blue-600, .bg-blue-700 {
      background-color: ${primary} !important;
    }
    .hover\\:bg-blue-500:hover, .hover\\:bg-blue-600:hover,
    .hover\\:bg-blue-700:hover {
      background-color: ${primaryHover} !important;
    }
    /* Opacity variants — Tailwind compiles these with space-separated RGB */
    .bg-blue-500\\/5, .bg-blue-600\\/5 {
      background-color: rgb(${rgb} / 0.05) !important;
    }
    .bg-blue-500\\/10, .bg-blue-600\\/10, .bg-blue-400\\/10 {
      background-color: rgb(${rgb} / 0.1) !important;
    }
    .bg-blue-500\\/20, .bg-blue-600\\/20 {
      background-color: rgb(${rgb} / 0.2) !important;
    }
    .bg-blue-500\\/30, .bg-blue-600\\/30 {
      background-color: rgb(${rgb} / 0.3) !important;
    }
    .hover\\:bg-blue-500\\/10:hover, .hover\\:bg-blue-600\\/10:hover {
      background-color: rgb(${rgb} / 0.15) !important;
    }

    .border-blue-400, .border-blue-500, .border-blue-600 {
      border-color: ${primary} !important;
    }
    .border-blue-500\\/10, .border-blue-500\\/20, .border-blue-500\\/30,
    .border-blue-600\\/20, .border-blue-600\\/30 {
      border-color: rgb(${rgb} / 0.3) !important;
    }

    .ring-blue-500, .ring-blue-600, .focus\\:ring-blue-500:focus {
      --tw-ring-color: ${primary} !important;
    }
    .focus\\:ring-blue-500\\/20:focus {
      --tw-ring-color: rgb(${rgb} / 0.2) !important;
    }

    /* Gradient overrides (from-blue-* / to-blue-*) used on some brand buttons */
    .from-blue-500, .from-blue-600 {
      --tw-gradient-from: ${primary} var(--tw-gradient-from-position) !important;
      --tw-gradient-to: rgb(${rgb} / 0) var(--tw-gradient-to-position) !important;
      --tw-gradient-stops: var(--tw-gradient-from), var(--tw-gradient-to) !important;
    }
    .to-blue-500, .to-blue-600 {
      --tw-gradient-to: ${primary} var(--tw-gradient-to-position) !important;
    }
  `;
}

/**
 * Validate a raw `User.brandColors` JSON value (untrusted DB JSON crossing an
 * API boundary) into a usable theme, or null when there is nothing to apply.
 *
 * Only valid 6-digit hex colors survive — a malformed primary/background is
 * DROPPED rather than half-applied, so a bad value can never inject garbage
 * CSS or a broken page (spec: "no crash, no half-applied vars").
 */
export function parseBrandThemeColors(value: unknown): BrandThemeColors | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const primary =
    typeof raw.primary === "string" && isValidHex(raw.primary)
      ? raw.primary
      : undefined;
  const background =
    typeof raw.background === "string" && isValidHex(raw.background)
      ? raw.background
      : undefined;
  if (!primary && !background) return null;
  return { primary, background };
}

/**
 * Combined CSS override block for a brand theme, or null when the colors
 * contain nothing valid to inject (no-theme brands render the default app).
 *
 * Dark/light parity: the generated selectors target `:root`, `.light` AND
 * `.dark` exactly as the brand-side login theming always has — both color
 * schemes get the same brand re-skin.
 */
export function buildBrandThemeCss(colors: BrandThemeColors): string | null {
  const blocks: string[] = [];
  if (isValidHex(colors.primary)) {
    blocks.push(primaryColorCss(colors.primary));
  }
  if (isValidHex(colors.background)) {
    blocks.push(backgroundCss(colors.background));
  }
  if (blocks.length === 0) return null;
  /* The V2.1 accent tokens, LAST so their `.dark` block is the final word.
     A background-only theme still gets them: leaving the default Klein
     `--link` on a custom near-black ground is 1.86:1, the same unreadable
     result the primary-only case had — the pigment simply defaults to the
     one globals.css ships. */
  blocks.push(
    accentTokensCss(
      isValidHex(colors.primary) ? colors.primary : DEFAULT_ACCENT_PIGMENT,
      isValidHex(colors.background) ? colors.background : null,
    ),
  );
  return blocks.join("\n");
}
