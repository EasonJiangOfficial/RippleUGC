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

import {
  parseHex,
  isValidHex,
  clampContrast,
  rgbToHsl,
  hslToRgb,
  toHex,
  type RGB,
} from "@/lib/color";

export { isValidHex };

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

/* ──────────────────────────────────────────────────────────────────────────
   THE SURFACE LADDER, PER THEME.

   What this replaces, and why it had to change:

   The previous `backgroundCss` emitted ONE block at `:root, .light, .dark`
   and built the ladder out of translucent white overlays —
   `--surface: rgba(255,255,255,0.07)` over `--surface-secondary:
   rgba(255,255,255,0.04)`. Through the aliases in app/globals.css
   (`--surface-1: var(--surface)`, `--surface-2: var(--surface-secondary)`)
   that produced two defects at once on every branded org:

     1. Rung 2 was DARKER than rung 1, so one nested panel read raised at
        one level and sunken at the next, and no rung was opaque — white was
        no longer the top of the ladder.
     2. One block for `.light` AND `.dark` meant the theme toggle changed
        nothing: a branded page returned byte-identical values in both.

   The fix is structural rather than a re-tuning. A brand background now
   contributes HUE, not the ladder's shape:

     · the org's stored background is clamped into a per-theme LIGHTNESS
       BAND — light [0.90, 0.945], dark [0.02, 0.14] — so a value that
       already suits a theme is kept as-is and only the counterpart theme is
       derived. Jomar's #231b16 stays #231b16 in dark and becomes a pale tint
       of the same brown in light;
     · every rung is an OPAQUE hex a fixed lightness step above the one
       below it. Because the canvas band caps at 0.945 and the step is 0.027,
       rung 2 lands at most at 0.999 — the ladder is monotonic and opaque BY
       CONSTRUCTION, not by tuning, and no brand colour can invert it;
     · saturation is left ALONE. The lightness band already does that job —
       at l <= 0.14 or l >= 0.90 even a fully saturated hue reads as a dark
       maroon or a pale pink, not a shout — and capping it altered dark navy
       page backgrounds that orgs had legitimately chosen.

   Guarded by __tests__/design/brand-ladder-monotonic.test.ts.
   The org's stored value is NEVER rewritten — this is render time only,
   the same rule lib/campaign-edge-color.ts follows.
   ────────────────────────────────────────────────────────────────────────── */

export type ThemeMode = "light" | "dark";

/** Canvas lightness bands. The light cap leaves headroom for two rungs. */
const CANVAS_BAND: Record<ThemeMode, readonly [number, number]> = {
  light: [0.9, 0.945],
  dark: [0.02, 0.14],
};

/** One rung = this much HSL lightness. Matches globals.css (~6-7/255). */
const RUNG_STEP = 0.027;

/**
 * WCAG 2.1 non-text contrast. The brand action colour must clear this
 * against the surface it sits on, per theme. Same floor as the campaign
 * card edge (lib/campaign-edge-color.ts).
 *
 * 3:1 is the FILL floor and it stays the fill floor — raising it would
 * restyle every org's buttons. Text gets its OWN clamp instead; see
 * PRIMARY_TEXT_CONTRAST_FLOOR below.
 */
export const ACTION_CONTRAST_FLOOR = 3;

/**
 * WCAG 2.1 AA for normal-size text. `--color-primary` does not only fill
 * buttons: 257 call sites paint SMALL TEXT with `text-[var(--color-primary)]`
 * and another 121 with a `text-blue-*` class this module remaps onto the same
 * token. At the 3:1 fill floor those are all under AA, and for one real org it
 * is not marginal — a stored cream #FDF0D5 clamps to #c08409, a dark ochre,
 * which lands at 3.05:1 as text on the light card and 2.71:1 on its own 12%
 * tint plate. That is the "dark brown, barely visible" class of defect the
 * owner reported, and it is unreadable rather than merely low-contrast.
 *
 * So a SECOND rendering of the same stored colour is emitted:
 * `--color-primary-text`, clamped to 4.5:1 instead of 3:1, used ONLY where the
 * token paints ink. Fills keep `--color-primary` and keep their exact current
 * appearance. Same rule as lib/campaign-edge-color.ts — lightness only, hue
 * and saturation untouched, stored value never rewritten.
 *
 * Guarded by __tests__/design/brand-primary-text-contrast.test.ts.
 */
export const PRIMARY_TEXT_CONTRAST_FLOOR = 4.5;

/**
 * The app's own ladder — `--background` / `--surface` / `--surface-secondary`
 * from app/globals.css — used as the clamp surface when an org sets a primary
 * colour but no custom background.
 *
 * ⚠️ MIRRORED, NOT IMPORTED, AND PINNED BY A TEST. This module runs on the
 * server to emit a <style> block; it cannot read app/globals.css at run time
 * (Tailwind owns that file and the bundler does not hand it over as data), so
 * the values are restated here. Restating is exactly how the light rungs drifted
 * once already: they still said the retired tan `#f4f2ef → #faf9f7` long after
 * the owner rejected it, so every org primary-colour contrast ratio was measured
 * against a canvas the app does not have — invisible, because nothing paints
 * these, but wrong in the one place whose job is to be right about contrast.
 *
 * `__tests__/design/default-rungs-match-globals.test.ts` re-derives both ladders
 * from app/globals.css at run time and fails if they disagree, so a third drift
 * is a red test rather than a silent one.
 */
export const DEFAULT_RUNGS: Record<ThemeMode, readonly [string, string, string]> = {
  light: ["#f7f7f5", "#fbfbfa", "#ffffff"],
  dark: ["#08090a", "#0f1011", "#161718"],
};

interface Ladder {
  /** rung 0 — the page canvas. */
  canvas: string;
  /** rung 1 — cards. */
  rung1: string;
  /** rung 2 — the OPAQUE top rung (elevated panels, popovers). */
  rung2: string;
}

/** Opaque, strictly ascending ladder derived from an org's background. */
function ladderFor(bg: string, mode: ThemeMode): Ladder {
  const rgb = parseHex(bg);
  if (!rgb) {
    const [canvas, rung1, rung2] = DEFAULT_RUNGS[mode];
    return { canvas, rung1, rung2 };
  }
  const [band0, band1] = CANVAS_BAND[mode];
  const [h, s, l0] = rgbToHsl(rgb);
  const l = Math.min(band1, Math.max(band0, l0));
  const at = (step: number) =>
    toHex(hslToRgb(h, s, Math.min(1, l + step * RUNG_STEP)));
  return { canvas: at(0), rung1: at(1), rung2: at(2) };
}

/** The ladder in play for a theme: the org's, or the app's own. */
function rungsFor(bg: string | null | undefined, mode: ThemeMode): Ladder {
  if (!isValidHex(bg)) {
    const [canvas, rung1, rung2] = DEFAULT_RUNGS[mode];
    return { canvas, rung1, rung2 };
  }
  return ladderFor(bg, mode);
}

/**
 * The brand action colour as RENDERED in one theme: the stored value when it
 * already clears the contrast floor against that theme's card surface,
 * otherwise nudged in lightness until it does. Hue and saturation survive, so
 * the colour still reads as the org's.
 *
 * This is what stops a cream #FDF0D5 primary from rendering at ~1.06:1 — an
 * action colour that is, in practice, not there at all.
 */
function renderedPrimary(primary: string, surface: string): string {
  const rgb = parseHex(primary);
  const surf = parseHex(surface);
  if (!rgb || !surf) return primary;
  return toHex(clampContrast(rgb, surf, ACTION_CONTRAST_FLOOR));
}

/**
 * The same stored colour rendered for INK rather than fill: clamped to the AA
 * text floor against the theme's card surface. See
 * PRIMARY_TEXT_CONTRAST_FLOOR for why this is a second value and not a raised
 * ACTION_CONTRAST_FLOOR.
 */
function renderedPrimaryText(primary: string, surface: string): string {
  const rgb = parseHex(primary);
  const surf = parseHex(surface);
  if (!rgb || !surf) return primary;

  // The clamp target is NOT the card. 106 call sites render this ink on a
  // 12% plate OF ITSELF (`color-mix(in srgb, var(--color-primary) 12%,
  // transparent)` pills, tabs, active nav). That plate sits BETWEEN the ink
  // and the card, so it pulls the ground toward the ink and is strictly
  // harder to clear than the card — the same worst case
  // __tests__/design/palette-contrast.test.ts uses for the status trio.
  //
  // The plate moves when the ink does, so this is a fixed point, not one
  // clamp: re-clamp against the plate the current candidate would produce
  // until it holds. It converges in a handful of passes because each pass
  // only ever moves lightness further from the card, and it is bounded.
  let ink: RGB = rgb;
  for (let pass = 0; pass < 8; pass++) {
    const next = clampContrast(ink, plateOf(ink, surf), PRIMARY_TEXT_CONTRAST_FLOOR);
    if (toHex(next) === toHex(ink)) break;
    ink = next;
  }
  return toHex(ink);
}

/** `--color-primary` at 12% composited over an opaque surface. */
function plateOf(ink: RGB, surface: RGB): RGB {
  return [0, 1, 2].map(
    (i) => Math.round(ink[i] * 0.12 + surface[i] * 0.88),
  ) as unknown as RGB;
}

/** Selector for a theme's variable block. `:root.dark` outranks `:root`, so
 *  the dark block wins under `<html class="dark">` regardless of order. */
const SELECTOR: Record<ThemeMode, string> = {
  light: ":root",
  dark: ":root.dark, .dark",
};

/**
 * One theme's variable block for a custom brand background.
 *
 * Text, borders and glass all follow the THEME, not the stored colour's own
 * darkness — that single shared `dark` boolean is what made the toggle inert.
 */
function backgroundCssFor(bg: string, mode: ThemeMode): string {
  const { canvas, rung1, rung2 } = ladderFor(bg, mode);
  const dark = mode === "dark";
  const fg = dark ? "#f4f4f5" : "#111111";
  const textMuted = dark ? "#a1a1aa" : "#52525b";
  const textDim = dark ? "#8a8a93" : "#71717a";
  const hover = dark ? "rgba(255,255,255,0.08)" : "rgba(9,9,11,0.05)";
  const border = dark ? "rgba(255,255,255,0.12)" : "rgba(9,9,11,0.10)";
  const borderStrong = dark ? "rgba(255,255,255,0.20)" : "rgba(9,9,11,0.16)";
  const inputPlaceholder = dark ? "#71717a" : "#9ca3af";

  return `
    ${SELECTOR[mode]} {
      --background: ${canvas};
      --foreground: ${fg};
      /* Opaque rungs — see the ladder note above. rung2 is the top. */
      --surface: ${rung1};
      --surface-secondary: ${rung2};
      --surface-solid: ${rung2};
      --surface-hover: ${hover};
      --surface-0: ${canvas};
      --surface-1: ${rung1};
      --surface-2: ${rung2};
      --surface-3: ${hover};
      --glass-bg: ${rung1};
      --glass-border: ${border};
      --border-hairline: ${border};
      --hairline: ${border};
      --border-strong: ${borderStrong};
      --glass-hover: ${hover};
      --glass-text: ${fg};
      --glass-text-muted: ${textMuted};
      --glass-text-dim: ${textDim};
      --input-bg: ${rung1};
      --input-border: ${border};
      --input-text: ${fg};
      --input-placeholder: ${inputPlaceholder};
    }
    ${SELECTOR[mode]} body { background-color: ${canvas}; color: ${fg}; }
    /* The Ripple wordmark follows the theme's canvas, which is now guaranteed
       light in light mode and dark in dark mode — so the variant that shows is
       simply the one readable on it. */
    ${SELECTOR[mode]} img[data-logo-variant="dark"] { display: ${dark ? "none" : "block"}; }
    ${SELECTOR[mode]} img[data-logo-variant="light"] { display: ${dark ? "block" : "none"}; }
  `;
}

/** One theme's brand action-colour tokens, clamped to that theme's surface. */
function primaryCssFor(
  primary: string,
  bg: string | null | undefined,
  mode: ThemeMode,
): string {
  const { rung1 } = rungsFor(bg, mode);
  const value = renderedPrimary(primary, rung1);
  // Hover moves AWAY from the surface in both themes: darker on light,
  // lighter on dark. That only ever increases contrast, so the clamped
  // value stays above the floor.
  const hover = mode === "dark" ? lighten(value, 1.15) : darken(value, 0.88);
  return `
    ${SELECTOR[mode]} {
      --color-primary: ${value};
      --color-primary-hover: ${hover};
      --color-primary-foreground: ${readableForeground(value)};
      --color-primary-text: ${renderedPrimaryText(primary, rung1)};
    }
  `;
}

/**
 * The legacy remap of raw Tailwind `blue-*` utilities onto the brand colour.
 *
 * These exist because ~348 call sites across ~70 files paint with raw palette
 * classes (`bg-blue-600`) instead of the token. The dependency now points the
 * RIGHT WAY: this layer reads `--color-primary`, which the per-theme blocks
 * above set. So it is emitted ONCE, is hex-free, and is automatically correct
 * in both themes — where it previously interpolated a single hex and had to be
 * duplicated per theme to be right in either.
 *
 * The `!important` is inherited, not new: it can only be removed by moving
 * those call sites onto the token, which is a separate sweep. Nothing here
 * ADDS one.
 *
 * Alpha variants use color-mix, NOT Tailwind's slash syntax — Tailwind 3.4
 * compiles an arbitrary-value class with a slash opacity to zero CSS.
 */
function blueUtilityRemapCss(): string {
  return `
    /* INK, so these read --color-primary-text (AA 4.5:1), not
       --color-primary (the 3:1 fill value). The fallback keeps the rule
       correct if the text token is ever absent. */
    .text-blue-300, .text-blue-400, .text-blue-500,
    .text-blue-600, .text-blue-700 {
      color: var(--color-primary-text, var(--color-primary)) !important;
    }
    .dark .dark\\:text-blue-300,
    .dark .dark\\:text-blue-400,
    .dark .dark\\:text-blue-500 {
      color: var(--color-primary-text, var(--color-primary)) !important;
    }
    /* The 257 call sites that paint ink with the token directly. Tailwind
       emits this arbitrary value as a literal class name, so the escaped
       selector matches it exactly — one rule instead of a 125-file sweep. */
    .text-\\[var\\(--color-primary\\)\\] {
      color: var(--color-primary-text, var(--color-primary)) !important;
    }
    .hover\\:text-blue-500:hover, .hover\\:text-blue-400:hover,
    .hover\\:text-blue-600:hover, .hover\\:text-blue-300:hover {
      color: var(--color-primary-hover) !important;
    }

    .bg-blue-500, .bg-blue-600, .bg-blue-700 {
      background-color: var(--color-primary) !important;
    }
    .hover\\:bg-blue-500:hover, .hover\\:bg-blue-600:hover,
    .hover\\:bg-blue-700:hover {
      background-color: var(--color-primary-hover) !important;
    }
    .bg-blue-500\\/5, .bg-blue-600\\/5 {
      background-color: color-mix(in srgb, var(--color-primary) 5%, transparent) !important;
    }
    .bg-blue-500\\/10, .bg-blue-600\\/10, .bg-blue-400\\/10 {
      background-color: color-mix(in srgb, var(--color-primary) 10%, transparent) !important;
    }
    .bg-blue-500\\/20, .bg-blue-600\\/20 {
      background-color: color-mix(in srgb, var(--color-primary) 20%, transparent) !important;
    }
    .bg-blue-500\\/30, .bg-blue-600\\/30 {
      background-color: color-mix(in srgb, var(--color-primary) 30%, transparent) !important;
    }
    .hover\\:bg-blue-500\\/10:hover, .hover\\:bg-blue-600\\/10:hover {
      background-color: color-mix(in srgb, var(--color-primary) 15%, transparent) !important;
    }

    .border-blue-400, .border-blue-500, .border-blue-600 {
      border-color: var(--color-primary) !important;
    }
    .border-blue-500\\/10, .border-blue-500\\/20, .border-blue-500\\/30,
    .border-blue-600\\/20, .border-blue-600\\/30 {
      border-color: color-mix(in srgb, var(--color-primary) 30%, transparent) !important;
    }

    .ring-blue-500, .ring-blue-600, .focus\\:ring-blue-500:focus {
      --tw-ring-color: var(--color-primary) !important;
    }
    .focus\\:ring-blue-500\\/20:focus {
      --tw-ring-color: color-mix(in srgb, var(--color-primary) 20%, transparent) !important;
    }

    .from-blue-500, .from-blue-600 {
      --tw-gradient-from: var(--color-primary) var(--tw-gradient-from-position) !important;
      --tw-gradient-to: color-mix(in srgb, var(--color-primary) 0%, transparent) var(--tw-gradient-to-position) !important;
      --tw-gradient-stops: var(--tw-gradient-from), var(--tw-gradient-to) !important;
    }
    .to-blue-500, .to-blue-600 {
      --tw-gradient-to: var(--color-primary) var(--tw-gradient-to-position) !important;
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
 * Emits TWO variable blocks — one per theme — plus, when a primary colour is
 * set, the single token-driven `blue-*` remap. That split is the whole point:
 * a branded org used to get one block serving `:root, .light, .dark`, so the
 * theme toggle produced byte-identical values and dark mode did not exist for
 * them. Light and dark are now genuinely different renderings of the same
 * brand.
 */
export function buildBrandThemeCss(colors: BrandThemeColors): string | null {
  const hasPrimary = isValidHex(colors.primary);
  const hasBackground = isValidHex(colors.background);
  if (!hasPrimary && !hasBackground) return null;

  const blocks: string[] = [];
  const modes: ThemeMode[] = ["light", "dark"];

  for (const mode of modes) {
    if (hasBackground) blocks.push(backgroundCssFor(colors.background!, mode));
    if (hasPrimary) {
      blocks.push(primaryCssFor(colors.primary!, colors.background, mode));
    }
  }
  if (hasPrimary) blocks.push(blueUtilityRemapCss());

  return blocks.join("\n");
}

/**
 * The rendered ladder + action colour for one theme — the same values
 * `buildBrandThemeCss` writes, as data rather than CSS text.
 *
 * Exists so __tests__/design/brand-ladder-monotonic.test.ts can assert the
 * ladder's SHAPE (opaque, strictly ascending, action colour above its
 * contrast floor) without parsing CSS. Round 1 caught an inverted ladder
 * once and it returned through this module; a guard that reads the numbers
 * directly is what stops a third return.
 */
export function brandThemeRungs(
  colors: BrandThemeColors,
  mode: ThemeMode,
): {
  canvas: string;
  rung1: string;
  rung2: string;
  primary: string;
  primaryText: string;
} {
  const { canvas, rung1, rung2 } = rungsFor(colors.background, mode);
  const primary = isValidHex(colors.primary)
    ? renderedPrimary(colors.primary, rung1)
    : rung1;
  const primaryText = isValidHex(colors.primary)
    ? renderedPrimaryText(colors.primary, rung1)
    : primary;
  return { canvas, rung1, rung2, primary, primaryText };
}
