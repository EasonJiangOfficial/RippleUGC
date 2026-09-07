/**
 * Geometry and content for `BrandRibbon` — the white winding band on Klein blue.
 *
 * WHY A SEPARATE FILE. Everything here is pure: the path string, the brand
 * list, the repeating item sequence and the wrap arithmetic. The component
 * around it is all refs, rAF and SVG measurement, none of which jsdom can run
 * (`SVGPathElement.getTotalLength` does not exist there). Keeping the decisions
 * that can actually be wrong — which logo file, how many repeats, what happens
 * at the seam — on this side of the line is what makes them testable at all.
 */

/**
 * THE RIBBON, IN VIEWBOX UNITS (`0 0 2600 900`, rendered `slice`).
 *
 * Four cubics, and each one is doing a job:
 *
 *   1. enters from x = -320, well left of the visible window, so the band is
 *      already crossing the left edge at scroll 0 — it never "starts" on screen.
 *   2. + 3. the two big S sweeps, up to y ≈ 230 and back down to y ≈ 730. This
 *      is the whole read of the reference: a band that crosses the frame
 *      diagonally twice, not a wave with a short period.
 *   4. ⚠️ THE DIVE, AND IT IS THE POINT OF THE SECTION. The tail leaves through
 *      the BOTTOM (y = 1750, far below the 900-unit box) rather than running out
 *      the right edge. The owner asked for a strip that "moves until it's off
 *      screen and onto the next section"; a band that exits sideways is still
 *      on screen at the handoff, a band that exits downward has visibly gone
 *      into whatever comes next. Shortening this curve is the one edit that
 *      quietly breaks the brief.
 */
export const RIBBON_PATH_D =
  "M -320 700 " +
  "C 140 700 260 230 720 230 " +
  "C 1180 230 1200 730 1660 730 " +
  "C 2120 730 2080 240 2500 300 " +
  "C 2920 360 2900 1250 3000 1750";

/**
 * ONE PATH, TWO FRAMES.
 *
 * ⚠️ THE VIEWBOX HEIGHT IS THE RESPONSIVE LEVER, and it is not obvious. The SVG
 * is drawn `preserveAspectRatio="xMidYMid slice"`, so the scale is
 * `max(vw / viewBox.width, vh / viewBox.height)` — and because the path is far
 * wider than it is tall, that max is ALWAYS the height term. A phone is 812
 * tall, so a 900-unit box scales to 0.90 and the frame shows four hundred of
 * the 2600 units: a sixteenth of the band, one logo at a time, with the label
 * wider than the screen. Stretching the BOX to 1600 units drops the scale to
 * 0.51 and doubles what is on screen; the stroke, the logos and the label are
 * then sized back up in path units so they land at the same PIXEL size a phone
 * wants. Every number in `COMPACT` follows from that one change.
 *
 * `travel` is where the ribbon group sits at scroll 0 and scroll 1, in path
 * units. They differ per frame because the two frames see different windows
 * onto the same path — see the note on the desktop values.
 */
export type RibbonFrame = {
  /**
   * `minY` shifts the window up or down over the path. The band's own sweeps
   * live between y 230 and 730, so a box that starts at 0 and runs 1600 tall
   * parks them in its top third and leaves the bottom half of a phone as empty
   * blue. A negative `minY` lifts the window until the band sits mid-frame.
   */
  readonly viewBox: {
    readonly minY: number;
    readonly width: number;
    readonly height: number;
  };
  /** Band thickness, in path units. */
  readonly stroke: number;
  /** Logo box, in path units. Marks are fitted inside it, never stretched. */
  readonly logo: { readonly width: number; readonly height: number };
  /** Label size, in path units. */
  readonly label: number;
  /** Ribbon translation at scroll 0 and scroll 1, in path units. */
  readonly travel: { readonly from: number; readonly to: number };
};

/**
 * At 1440×900 the fit is exactly 1:1, so these path units are also pixels: a
 * 190px band, 132px logos, 26px label. `from: 1200` puts the label clear of the
 * left edge at scroll 0; `to: -1900` leaves only the diving tail in frame.
 */
export const DESKTOP_FRAME: RibbonFrame = {
  viewBox: { minY: 0, width: 2600, height: 900 },
  stroke: 190,
  logo: { width: 132, height: 58 },
  label: 26,
  travel: { from: 1200, to: -1900 },
};

/** At 375×812 the scale is 0.51, so these land at ~132px band, ~117px logos. */
export const COMPACT_FRAME: RibbonFrame = {
  viewBox: { minY: -260, width: 2600, height: 1600 },
  stroke: 260,
  logo: { width: 230, height: 100 },
  label: 38,
  travel: { from: 1320, to: -1570 },
};

/** Viewport width at or below which `COMPACT_FRAME` applies. */
export const COMPACT_MAX_WIDTH = 639;

/**
 * ⚠️ WHY THE TRAIN DOES NOT START AT DISTANCE ZERO. Items are CENTRED on their
 * point, and distance 0 is the path's own end — its round cap. The label put
 * there hangs half its width off the front of the band, onto the blue, at
 * roughly 1.5:1 against it. This pushes the whole train past the cap.
 */
export const CONTENT_START = 300;

/**
 * Content is laid flat along the tangent — but only up to here.
 *
 * Past this angle the band is climbing or diving so steeply that a logo rotated
 * to match sticks out of the band on both sides, and the label turns on its
 * side and reads as a column. Clamping the rotation keeps everything upright
 * enough to read; `CONTENT_FADE` then removes what the clamp cannot save.
 */
export const MAX_CONTENT_TILT = 42;

/**
 * Where content fades out entirely: fully opaque up to `full` degrees of
 * tangent, gone by `none`.
 *
 * This is what keeps the DIVE clean. The tail of the path is near vertical, and
 * no rotation of a 500-unit label fits across a band seen end-on — so the last
 * stretch is bare white band plunging out of frame, which is exactly the read
 * the reference has at its own hand-off.
 */
export const CONTENT_FADE = { full: 44, none: 60 } as const;

/** Opacity for content sitting on a tangent of `angle` degrees. */
export function tiltOpacity(angle: number): number {
  const a = Math.abs(angle);
  if (a <= CONTENT_FADE.full) return 1;
  if (a >= CONTENT_FADE.none) return 0;
  return (CONTENT_FADE.none - a) / (CONTENT_FADE.none - CONTENT_FADE.full);
}

/** Tangent angle, clamped to what content can be laid on and still read. */
export function tiltAngle(angle: number): number {
  return Math.max(-MAX_CONTENT_TILT, Math.min(MAX_CONTENT_TILT, angle));
}

/**
 * Extra distance the CONTENT slides along the path, on top of the ribbon's own
 * translation. Positive = forward along the curve, i.e. against the leftward
 * drift, so logos keep feeding into the frame instead of all leaving together.
 */
export const CONTENT_TRAVEL = 1400;

/**
 * TARGET gap between consecutive items along the path, in path-length units.
 *
 * ⚠️ IT IS A FLOOR SET BY THE WIDEST ITEM, NOT A LOOK. The label measures 374
 * units at the desktop size and 547 at the phone size — so anything under that
 * does not "look tight", it OVERLAPS: the label is drawn straight through the
 * logo behind it. The first build used 340 and put "used by creators at:" over
 * the ape mark on a phone. The path is 4874 units, so this value produces one
 * run of eight items at ~609 apart, which clears the widest label by 60.
 *
 * It is a target and not the gap itself — see `spacingForLength`.
 */
export const ITEM_SPACING = 610;

/**
 * Spacing used when the visitor asked for no motion.
 *
 * ⚠️ WHY IT IS NOT `ITEM_SPACING`. Nothing moves in that mode, so the ONE frame
 * the visitor ever sees is scroll 0 — and at 609 units apart, a 1440-wide frame
 * holds the label and exactly one logo. The section would then say "used by
 * creators at: ape" and stop, permanently, for that visitor. Tightening the gap
 * to just clear the label brings three or four marks into the same frame.
 *
 * The wrap seam is uneven at this spacing, and that is fine here and ONLY here:
 * with no scroll-driven travel the seam sits ~3700 units along a path whose
 * visible window is the first 1500, so it is never on screen.
 */
export const REDUCED_SPACING = 430;

export type Brand = {
  /** `public/` URL of the mark. */
  readonly src: string;
  /** Read out by a screen reader in place of the image. */
  readonly label: string;
  /**
   * True for a square app icon that carries its OWN background.
   *
   * ⚠️ THE TWO KINDS CANNOT BE DRAWN THE SAME WAY. The seven original marks are
   * dark wordmarks on transparency, so they are simply fitted onto the white
   * band. Every logo the open UGC deals supply is a square app icon on a solid
   * or gradient ground — fitting one of those the same way paints a hard
   * rectangle of navy or purple across the band. They are drawn clipped to a
   * rounded square instead, which is the shape they were designed as.
   */
  readonly tile?: boolean;
};

/**
 * The brands, in the order they ride the band.
 *
 * ⚠️ TWO FILENAME TRAPS IN `public/slider`, both load-bearing:
 *
 *   • `jobright-logo .webp` and `Kalshi-logo.webp` have a SPACE before the
 *     extension on disk. The URL must carry `%20`; a plain space in an SVG
 *     `href` is dropped by the parser and the image silently never loads.
 *   • Several marks exist as BOTH `.png` and `.webp`. The `.webp` is 3–20×
 *     smaller for the same mark (ape: 29 kB → 8.6 kB, turbolearn: 63 kB →
 *     3.4 kB) and this section shows every one of them at once, so the png
 *     copies are never the right choice here.
 */
export const BRANDS: readonly Brand[] = [
  { src: "/slider/ape-logo.webp", label: "Ape" },
  { src: "/slider/Manus-logo.webp", label: "Manus" },
  { src: "/slider/jobright-logo%20.webp", label: "Jobright" },
  { src: "/slider/sideshift-logo.webp", label: "SideShift" },
  { src: "/slider/turbolearn-logo.webp", label: "Turbolearn" },
  { src: "/slider/methods-logo.webp", label: "Methods" },
  { src: "/slider/polymarket-logo.webp", label: "Polymarket" },

  /**
   * ═══ THE OPEN UGC DEALS, 2026-09-03 ═══════════════════════════════════
   * Owner: *"add more logos to make the ribbon not repeat logos, use the open
   * ugc deal logos"*. Every `Campaign` row with `isJoinable = true`, no
   * `archivedAt` and a `logo` — eleven of them, deduplicated by brand (the
   * table holds 50 rows with a logo, but most are repeat campaigns for the
   * same brand pointing at the same object key). Pulled from
   * `https://media.rippleugc.com/campaign-logos/<campaignId>/logo.jpg` — the
   * same CDN origin `lib/storage-url.ts` resolves — and converted to webp at
   * 256px, 1–15 kB each.
   *
   * ⚠️ THEY ARE ICONS, NOT WORDMARKS. See `Brand.tile`.
   */
  { src: "/slider/deal-baio.webp", label: "BAiO", tile: true },
  { src: "/slider/deal-halo-ai.webp", label: "Halo AI", tile: true },
  { src: "/slider/deal-invo.webp", label: "Invo", tile: true },
  { src: "/slider/deal-launchpoint.webp", label: "Launchpoint", tile: true },
  { src: "/slider/deal-medeo.webp", label: "Medeo", tile: true },
  { src: "/slider/deal-meshy.webp", label: "Meshy AI", tile: true },
  { src: "/slider/deal-motion.webp", label: "Motion", tile: true },
  { src: "/slider/deal-nook.webp", label: "Nook", tile: true },
  { src: "/slider/deal-replit.webp", label: "Replit", tile: true },
  { src: "/slider/deal-shogo.webp", label: "Shogo", tile: true },
  { src: "/slider/deal-voice-cursor.webp", label: "Voice Cursor", tile: true },
];

export type RibbonItem =
  | { readonly kind: "label"; readonly key: string }
  | { readonly kind: "brand"; readonly key: string; readonly brand: Brand };

/**
 * What the SVG FALLBACK puts on its band — the seven wordmarks only.
 *
 * ⚠️ NOT THE WHOLE ROSTER, AND THE REASON IS ARITHMETIC. The fallback's items
 * are spaced by dividing a 4874-unit path between them, so every brand added to
 * `BRANDS` makes that gap smaller: at eighteen it falls to 256 units against a
 * label 547 units wide, and the label is drawn straight through a logo. The
 * WebGL band has no such limit — its run length is set by the helix, not by a
 * fixed path — so the roster grew there and this list did not.
 *
 * The screen reader still gets every brand: the off-screen list reads `BRANDS`.
 */
export const FALLBACK_BRANDS: readonly Brand[] = BRANDS.filter((b) => !b.tile);

/** Items in one run: the "used by creators at:" label, then every brand. */
export const ITEMS_PER_RUN = FALLBACK_BRANDS.length + 1;

/**
 * `repeats` runs of [label, ...brands], concatenated.
 *
 * More than one run is what stops the band showing a gap: the items wrap around
 * the path, so with a single run the visitor would watch the last logo leave and
 * then stare at blank white until the first one came round again.
 */
export function ribbonItems(repeats: number): RibbonItem[] {
  const out: RibbonItem[] = [];
  for (let r = 0; r < repeats; r++) {
    out.push({ kind: "label", key: `label-${r}` });
    for (const brand of FALLBACK_BRANDS) {
      out.push({ kind: "brand", key: `${brand.label}-${r}`, brand });
    }
  }
  return out;
}

/**
 * How many runs it takes to fill a path of `pathLength` at `ITEM_SPACING`.
 *
 * ⚠️ THE FLOOR IS ONE, NOT TWO, and that is not a saving — it is the only way
 * the items get room. `spacingForLength` divides the path between however many
 * items exist, so a needless second run HALVES the gap and puts the label back
 * through a logo. One run already tiles the whole path with no seam, because
 * the wrap is modulo the path length and the spacing divides it exactly.
 */
export function repeatsForLength(pathLength: number): number {
  return Math.max(1, Math.round(pathLength / (ITEMS_PER_RUN * ITEM_SPACING)));
}

/**
 * ⚠️ THE GAP IS DERIVED FROM THE PATH, NOT THE OTHER WAY ROUND.
 *
 * Items wrap modulo the PATH LENGTH, so if their spacing did not divide that
 * length exactly there would be one short gap where the train meets its own
 * tail — a visible stutter that travels round the band once per traverse. So
 * `ITEM_SPACING` is a target: the real spacing is the path length divided by
 * the item count, which lands within a few percent of it and makes the seam
 * arithmetically impossible.
 */
export function spacingForLength(pathLength: number, itemCount: number): number {
  return itemCount > 0 ? pathLength / itemCount : 0;
}

/**
 * Where item `index` sits along the path at scroll `progress`, wrapped into
 * `[0, pathLength)`.
 *
 * A negative modulo result is folded back up — `%` in JS keeps the sign of the
 * dividend, and without the fold the first item jumps to the far end of the
 * band the moment `progress` goes below zero, which it does: macOS rubber-band
 * scrolling drives `scrollYProgress` slightly negative at the top of a track.
 */
export function itemDistance(
  index: number,
  progress: number,
  pathLength: number,
  spacing: number,
): number {
  if (pathLength <= 0) return 0;
  const raw = CONTENT_START + index * spacing + progress * CONTENT_TRAVEL;
  const wrapped = raw % pathLength;
  return wrapped < 0 ? wrapped + pathLength : wrapped;
}
