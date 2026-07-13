/**
 * Brand theme CSS generation — PURE module (no React, no "use client").
 *
 * Single source of truth for turning a brand/community's stored
 * `User.brandColors` JSON (`{ primary, secondary, background }`) into the CSS
 * override block that re-skins the app (design-system CSS variables +
 * hardcoded Tailwind `blue-*` utilities). Extracted from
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

/**
 * Build CSS variable overrides for a custom page background that keep text and
 * surfaces readable. Picks light text + translucent-white cards on dark
 * backgrounds, dark text + light cards on light backgrounds.
 */
function backgroundCss(bg: string): string {
  const dark = luminance(bg) < 0.45;
  const fg = dark ? "#f4f4f5" : "#111111";
  const textMuted = dark ? "#a1a1aa" : "#52525b";
  const textDim = dark ? "#8a8a93" : "#71717a";
  const surface = dark ? "rgba(255,255,255,0.07)" : "rgba(255,255,255,0.85)";
  const surfaceSolid = dark ? "#18181b" : "#ffffff";
  const surfaceSecondary = dark
    ? "rgba(255,255,255,0.04)"
    : "rgba(255,255,255,0.6)";
  const surfaceHover = dark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.05)";
  const border = dark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.1)";
  const glassBg = dark ? "rgba(255,255,255,0.05)" : "rgba(255,255,255,0.7)";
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
  return blocks.length > 0 ? blocks.join("\n") : null;
}
