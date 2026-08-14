/**
 * Is the captured page ACTUALLY painting the theme it claims to?
 *
 * Extracted from `e2e/visual/capture.ts` because the check lives there but
 * could never be tested there: `e2e/**` is excluded from the vitest config, so
 * every version of this predicate shipped unproven. Three separate defects came
 * out of that in one sitting:
 *
 *   1. It compared the body background to a PINNED literal (`rgb(11, 9, 5)`),
 *      so every palette retune silently broke every dark capture — twice.
 *   2. Rewritten as a luminance band, the helper was declared inside
 *      `page.evaluate()`, where esbuild's `__name` wrapper does not exist, and
 *      it threw on every surface.
 *   3. The luminance band then ACCEPTED a fully transparent body:
 *      `getComputedStyle` reports an unpainted body as `rgba(0, 0, 0, 0)`,
 *      which parses to three zero channels, measures luminance 0, and passes
 *      the "is it dark?" test — while the page paints no ground at all and the
 *      screenshot shows whatever is behind it.
 *
 * (3) is the reason opacity is checked FIRST and separately. "Black" and
 * "nothing" are the same three numbers; only the alpha tells them apart, and a
 * capture of an unpainted ground is not evidence of a dark theme.
 *
 * The band itself is deliberately loose because it must survive hue and shade
 * retunes — pinning exact colours is defect (1). It is not lenient about the
 * failure it exists for: theming here is CLASS-based (`.dark` on <html>), so
 * Playwright's `colorScheme` is a no-op and a "dark" capture can render light
 * with the filename still saying `--dark`. The two real grounds measure 0.0028
 * and 0.9560, which sit either side of the bound with enormous margin.
 */

/** Below this WCAG relative luminance a ground counts as dark. */
export const DARK_GROUND_MAX_LUMINANCE = 0.2;

export type PaintedGround =
  | { ok: true; luminance: number; isDark: boolean }
  | { ok: false; reason: string };

function channelLuminance(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/**
 * @param backgroundColor a computed `background-color`, e.g. "rgb(7, 9, 16)".
 *   Anything not a fully opaque rgb()/rgba() is REFUSED rather than guessed at
 *   — including `transparent`, which is how an unpainted body reports.
 */
export function readPaintedGround(backgroundColor: string): PaintedGround {
  const raw = backgroundColor.trim();

  if (raw === "" || raw.toLowerCase() === "transparent") {
    return { ok: false, reason: `"${raw || "(empty)"}" paints no ground` };
  }

  // ⚠️ DO NOT go back to scraping numbers with /-?\d+(\.\d+)?/g. That cannot
  // tell WHICH number it found, and it split scientific notation: the alpha in
  // `rgba(0, 0, 0, 1e-7)` became the two tokens "1" and "7", so the 4th number
  // read as exactly 1 and a fully transparent ground was banked as opaque.
  // It also happily read `color(srgb 1 1 1)` — white — as three 0-255 channels
  // near zero, i.e. as DARK, which is precisely the mix-up this gate exists to
  // catch. Parse the two forms we actually accept, and REFUSE anything else
  // rather than guess: "cannot verify" must never degrade into "looks dark".
  const fn = raw.match(/^rgba?\((.*)\)$/i);
  if (!fn) {
    return {
      ok: false,
      reason: `"${raw}" is not an rgb()/rgba() colour — this gate refuses colour syntaxes it cannot parse exactly rather than guess at them`,
    };
  }

  const body = fn[1].trim();
  // Legacy `rgb(r, g, b, a)` and modern `rgb(r g b / a)` both occur.
  const [channelPart, ...alphaParts] = body.split("/");
  if (alphaParts.length > 1) {
    return { ok: false, reason: `"${raw}" has more than one alpha component` };
  }
  const channelTokens = channelPart.trim().split(/[\s,]+/).filter(Boolean);
  const alphaToken =
    alphaParts.length === 1
      ? alphaParts[0].trim()
      : channelTokens.length === 4
        ? channelTokens.pop()!
        : null;

  if (channelTokens.length !== 3) {
    return {
      ok: false,
      reason: `"${raw}" does not have exactly three colour channels`,
    };
  }

  // One token -> one number. A token that is not wholly numeric (or a
  // percentage) is refused, so notation this parser does not understand can
  // never be silently truncated into a plausible value.
  const readNumber = (token: string, scale: number): number | null => {
    const pct = token.endsWith("%");
    const numeric = pct ? token.slice(0, -1) : token;
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(numeric)) return null;
    const value = Number(numeric);
    if (!Number.isFinite(value)) return null;
    return pct ? (value / 100) * scale : value;
  };

  const channels = channelTokens.map((t) => readNumber(t, 255));
  if (channels.some((c) => c === null)) {
    return { ok: false, reason: `"${raw}" has a channel this parser cannot read` };
  }
  const [r, g, b] = channels as number[];

  // Absent alpha means opaque; present must be exactly 1. Anything partly
  // transparent lets the surface behind it through, so the pixel in the
  // screenshot is not the token's colour.
  let alpha = 1;
  if (alphaToken !== null) {
    const parsed = readNumber(alphaToken, 1);
    if (parsed === null) {
      return { ok: false, reason: `"${raw}" has an alpha this parser cannot read` };
    }
    alpha = parsed;
  }
  if (alpha !== 1) {
    return {
      ok: false,
      reason: `"${raw}" is not fully opaque (alpha ${alpha}) — the ground is see-through, so the captured pixels are not this colour`,
    };
  }
  if (![r, g, b].every((c) => c >= 0 && c <= 255)) {
    return { ok: false, reason: `"${raw}" has out-of-range channels` };
  }

  const luminance =
    0.2126 * channelLuminance(r) +
    0.7152 * channelLuminance(g) +
    0.0722 * channelLuminance(b);

  return { ok: true, luminance, isDark: luminance < DARK_GROUND_MAX_LUMINANCE };
}
