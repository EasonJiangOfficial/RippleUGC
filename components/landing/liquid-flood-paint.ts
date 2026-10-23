/**
 * The flood's LOOK. Turns a bag of particle positions into something that
 * reads as water somebody drew and painted, in Canvas2D.
 *
 * ── THE THRESHOLD, AND WHY THERE IS NO SHADER HERE ────────────────────────
 * A metaball body needs a density field thresholded to a hard edge, and the
 * two usual ways to do that in a browser both have a catch:
 *
 *   • `ctx.filter = "blur(8px) contrast(30)"` — the "gooey" trick everyone
 *     posts. It does not work on a transparent layer. CSS `contrast()` is a
 *     component transfer on R, G and B and DOES NOT TOUCH ALPHA, so a white
 *     blob at alpha 0.4 comes out a white blob at alpha 0.4. The demos all
 *     work because they sit on an OPAQUE background, which we cannot: the
 *     water has to composite over the white scene panel underneath it.
 *   • WebGL2 with a float density target — correct, and about three hundred
 *     more lines of FBO plumbing, extension probing and a fallback path.
 *
 * So the threshold is done with compositing instead, out of the two alpha
 * operations Canvas2D does have:
 *
 *   • `"lighter"` onto itself DOUBLES alpha, saturating at 1.
 *   • `"destination-in"` with itself SQUARES alpha.
 *
 * ⚠️ DOUBLING ALONE IS NOT A THRESHOLD, WHICH COST A WHOLE BUILD TO LEARN.
 * `min(1, k·d)` maps the field's entire outer falloff — every value from 0 up
 * to the threshold — onto 0..1. That is a RAMP, and it rendered as a sixty
 * pixel halo of half-transparent blue with the ink layer showing straight
 * through the body and tinting the whole thing a shade darker than the panel
 * it was supposed to have come from.
 *
 * Squaring is the missing half. Two squarings raise the field to the fourth
 * power, which drops everything below the threshold away far faster than it
 * drops the interior, and the doublings then lift the interior back to solid:
 * `min(1, T⁻⁴·d⁴)` is `(d/T)⁴` clipped, whose transition is a QUARTER as wide
 * as the ramp's in field units and, with the flat-topped sprite below, a
 * couple of pixels on screen. Sixteen `drawImage` calls at half resolution,
 * GPU-composited, no readback, no extension, same result in every browser.
 *
 * ── AND WHY THE HIGHLIGHTS ARE NOT SHADED FROM THE DENSITY GRADIENT ───────
 * Because the sim already knows where the surface is, exactly, and far more
 * cheaply: bucket the particles into columns and take the topmost. That gives
 * a polyline the painter can stroke — a lighter band under the waterline,
 * broken white dashes along it — which is how the reflection would be PAINTED
 * rather than how it would be traced. A gradient-derived specular is more
 * physically honest and reads, in a flat two-colour illustration, as noise.
 */

import { floorY, type Fluid } from "./liquid-flood-sim";

/** Blob sprite radius, as a multiple of the lattice pitch. Wide enough that
 *  the packed block has no visible lumps, tight enough that two separated
 *  droplets do not weld together across a gap. */
const SPRITE_R = 2.35;
/**
 * Sprite profile: FLAT to `1 - SPRITE_RIM` of the radius, then a smooth edge.
 *
 * ⚠️ NOT A GAUSSIAN-ISH BUMP, AND THAT IS THE OTHER HALF OF THE SHARP EDGE. A
 * peaked sprite makes a field whose gradient is gentlest exactly where the
 * threshold sits, so however steep the transfer function is, the isoline is
 * still smeared across the sprite's whole outer half. A flat top concentrates
 * the entire falloff into a narrow ring, which is where the threshold wants
 * it, and leaves the interior perfectly uniform.
 */
const SPRITE_RIM = 0.34;
/** Peak sprite alpha. MUST leave the summed interior below 1: the blob buffer
 *  is 8-bit alpha and clips, and a clipped interior has no gradient left for
 *  the threshold to bite on. ~5.9 sprite-areas per lattice cell at 0.144
 *  sums to ~0.85. */
const SPRITE_A = 0.069;
/** Squarings: 3 => d⁸. Two left the contour a fifteen-pixel smudge instead of
 *  a line, because the ink is two OFFSET copies of the body and offsetting a
 *  soft edge just widens it. */
const SQUARINGS = 3;
/**
 * Field value the body's edge sits at.
 *
 * ⚠️ SET SO THE ISOLINE RUNS THROUGH THE OUTERMOST PARTICLE ROW, NOT OUTSIDE
 * IT. Half the interior value is the field at a particle on a straight free
 * surface, so 0.47 puts the edge within a few pixels of those centres — half a
 * lattice pitch INSIDE the block's rectangle. Further out the isoline bulges
 * between columns and the packed block gets a scalloped edge, which at
 * progress 0.002 poked a row of blue scallops into the white panel: exactly
 * the *"why is there already a corner poking out"* class of defect. Inside is
 * free, because the panel's own rectangle is underneath.
 */
const T_BODY = 0.47;
/**
 * Blur applied to the density field before thresholding, as a fraction of the
 * lattice pitch.
 *
 * ⚠️ THIS IS WHAT REMOVES THE LATTICE, AND IT IS NOT COSMETIC. A metaball
 * surface over a regular packing ripples at exactly the packing's period, so
 * the collapsing face came out scalloped in even 26px bumps — a texture with
 * no physical cause, reading as a rendering artefact rather than as water.
 * Blurring by a third of a pitch is below the scale of anything real in the
 * field and above the scale of the ripple. Alpha DOES respond to
 * `filter: blur()` (unlike `contrast()`, see the header), so this is one
 * `drawImage`.
 */
const FIELD_BLUR = 0.28;
/** Steepest surface, in dy/dx, that still gets a painted reflection. A dash
 *  chasing a near-vertical face reads as a seam, not as a highlight. */
const REFLECT_MAX_SLOPE = 0.95;
/** The ink contour's weight, css px. Drawn as two offset copies of the body
 *  rather than as a second threshold chain: a contour whose weight is uneven
 *  around the shape is what a brush does, and it costs two `drawImage` calls
 *  instead of another sixteen. */
const INK_WEIGHT = 2.6;
/**
 * Morphological dilation of the body before anything is painted, css px.
 *
 * ⚠️ IT IS THERE TO CLOSE PINHOLES, NOT TO FATTEN THE SHAPE. Fluid that is
 * being stretched — the inside of the collapsing column, exactly where the eye
 * is — thins out enough for the density field to dip back under the threshold
 * in small patches. Each of those punched a hole in the body, and since the
 * ink contour is drawn UNDERNEATH, every hole came out as a dark wobbly ring
 * floating in the middle of the water. Dilating first fills them; the outline
 * is then taken from the dilated shape, so nothing shows through.
 */
const DILATE = 4.4;
/** Columns the surface polyline is sampled at, in css px — and never fewer
 *  than `SURFACE_MIN_COLS`, or a phone gets fourteen samples across the whole
 *  waterline and one flung droplet owns a fourteenth of the highlight. */
const SURFACE_COL_PX = 26;
const SURFACE_MIN_COLS = 26;
/**
 * A particle throws foam above this fraction of the solver's own speed
 * ceiling. Relative, not absolute: the ceiling is derived from the smoothing
 * length and therefore from the viewport, and a literal 1250px/s was ABOVE
 * what a 375px stage can even reach — so phones got no foam at all while the
 * desktop got the right amount. Below ~0.4 the lattice starts showing through
 * as a field of evenly spaced dots, which was the single cheapest-looking
 * thing in the first render: spray is the exception, not the texture.
 */
const FOAM_SPEED_FRACTION = 0.72;
/** The rigid rectangle has fully dissolved by this progress. */
const RIGID_END = 0.035;
/** The crossfade to flat `--landing-blue` runs across the last 3%. */
const FLAT_START = 0.97;

export type FloodPalette = {
  /** `--landing-blue` itself — the body, and the final full-bleed fill. */
  base: string;
  /** Deeper than base: the ink outline and the shadow at depth. */
  ink: string;
  /** Lighter than base: the band just under the waterline. */
  mid: string;
  /** Lighter still: the painted reflection dashes and foam. */
  light: string;
};

function clamp255(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function mix(rgb: [number, number, number], to: number, amount: number): string {
  return `rgb(${clamp255(rgb[0] + (to - rgb[0]) * amount)},${clamp255(
    rgb[1] + (to - rgb[1]) * amount,
  )},${clamp255(rgb[2] + (to - rgb[2]) * amount)})`;
}

/**
 * Read `--landing-blue` and derive the rest of the ramp from it.
 *
 * ⚠️ DERIVED, NOT LISTED. Three more hex literals next to the token would be
 * three more things to forget when the brand blue moves, and the palette guard
 * cannot see inside a canvas to catch them. One token in, four tones out.
 */
export function derivePalette(cssValue: string): FloodPalette {
  const hex = cssValue.trim().replace("#", "");
  const full =
    hex.length === 3
      ? hex
          .split("")
          .map((c) => c + c)
          .join("")
      : hex;
  const n = Number.parseInt(full || "002FA7", 16);
  const rgb: [number, number, number] = Number.isFinite(n) && full.length === 6
    ? [(n >> 16) & 255, (n >> 8) & 255, n & 255]
    : [0, 47, 167];
  return {
    base: `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`,
    ink: mix(rgb, 0, 0.46),
    mid: mix(rgb, 255, 0.24),
    light: mix(rgb, 255, 0.62),
  };
}

type Layer = { el: HTMLCanvasElement; ctx: CanvasRenderingContext2D };

function layer(w: number, h: number, scale: number): Layer {
  const el = document.createElement("canvas");
  el.width = Math.max(1, Math.round(w * scale));
  el.height = Math.max(1, Math.round(h * scale));
  const ctx = el.getContext("2d", { alpha: true })!;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  return { el, ctx };
}

function reset(l: Layer, scale: number): void {
  l.ctx.setTransform(1, 0, 0, 1, 0, 0);
  l.ctx.clearRect(0, 0, l.el.width, l.el.height);
  l.ctx.setTransform(scale, 0, 0, scale, 0, 0);
  l.ctx.globalCompositeOperation = "source-over";
  l.ctx.globalAlpha = 1;
}

/** The radial blob, baked once. `(1 - r²)²` — smooth at the rim, so the
 *  thresholded silhouette has no faceting where two blobs meet. */
function makeSprite(radiusPx: number, dpr: number): HTMLCanvasElement {
  const px = Math.max(4, Math.ceil(radiusPx * 2 * dpr));
  const el = document.createElement("canvas");
  el.width = px;
  el.height = px;
  const ctx = el.getContext("2d")!;
  const img = ctx.createImageData(px, px);
  const c = (px - 1) / 2;
  for (let y = 0; y < px; y++) {
    for (let x = 0; x < px; x++) {
      const dx = (x - c) / c;
      const dy = (y - c) / c;
      const r = Math.sqrt(dx * dx + dy * dy);
      const e = Math.max(0, Math.min(1, (1 - r) / SPRITE_RIM));
      const w = e * e * (3 - 2 * e);
      const i = (y * px + x) * 4;
      const a = Math.round(w * SPRITE_A * 255);
      // Premultiplied white: putImageData is straight alpha, so RGB = 255.
      img.data[i] = 255;
      img.data[i + 1] = 255;
      img.data[i + 2] = 255;
      img.data[i + 3] = a;
    }
  }
  ctx.putImageData(img, 0, 0);
  return el;
}

export type Painter = {
  draw: (fluid: Fluid, progress: number) => void;
  dispose: () => void;
};

export type PainterGeometry = {
  width: number;
  height: number;
  dpr: number;
  /** The blue rectangle's top-left, css px. */
  blockX: number;
  blockY: number;
};

/**
 * `1` while the block is still a rigid rectangle, `0` once it is water.
 *
 * ⛔ THIS IS WHAT MAKES `progress === 0` PIXEL-IDENTICAL TO THE PLAIN SPLIT,
 * and the section owner has already been bitten once by a renderer that got it
 * wrong (*"also why is there already a corner poking out"*). At 0 the canvas
 * is CLEARED and nothing is drawn at all, so it cannot differ from the panel
 * beneath it by even one pixel. Immediately after 0 the exact rectangle is
 * painted at full opacity and dissolved out over the first three and a half
 * per cent, under the metaball body, which at step 0 is that same rectangle
 * with a hair of rounding. The crossover is invisible because the two shapes
 * agree everywhere except at the corners.
 */
export function rigidAlpha(progress: number): number {
  if (progress <= 0) return 1;
  if (progress >= RIGID_END) return 0;
  return 1 - progress / RIGID_END;
}

/** `1` once the viewport must be flat, full-bleed `--landing-blue`. */
export function flatAlpha(progress: number): number {
  if (progress >= 1) return 1;
  if (progress <= FLAT_START) return 0;
  return (progress - FLAT_START) / (1 - FLAT_START);
}

export function createPainter(
  target: HTMLCanvasElement,
  geom: PainterGeometry,
  palette: FloodPalette,
): Painter {
  const { width, height, dpr } = geom;
  const ctx = target.getContext("2d", { alpha: true })!;
  target.width = Math.max(1, Math.round(width * dpr));
  target.height = Math.max(1, Math.round(height * dpr));
  target.style.width = `${width}px`;
  target.style.height = `${height}px`;

  /**
   * Device pixels per CSS pixel for every buffer that only feeds the
   * threshold.
   *
   * ⚠️ IT IS DELIBERATELY NOT TIED TO `dpr`. The silhouette is a step
   * function — sampling it finely buys a sharper staircase and nothing else —
   * and these buffers are the whole cost of the effect: the chain is about
   * thirty full-buffer composites a frame, so their area IS the frame budget.
   * At `dpr * 0.5` a Retina 1440 stage composites 1440x900 buffers thirty
   * times a frame; fixed at 0.7 it is 1008x630, three times cheaper, and the
   * difference on screen is a fraction of a CSS pixel on an edge that already
   * carries a hand-drawn ink contour.
   *
   * ⛔ AND DO NOT TUNE THIS AGAINST A HEADLESS FPS READING. Headless Chromium
   * on this machine caps `requestAnimationFrame` at 30Hz — a blank `about:blank`
   * page measures exactly 30fps — so the harness reads 30 whatever the effect
   * costs, and it read 30 identically at 1440x900 and at 375x812, which are an
   * order of magnitude apart in work. Launch with `--disable-frame-rate-limit
   * --disable-gpu-vsync` to measure anything real: unthrottled, the same build
   * runs 394fps at 1440x900 DPR2 and 433fps at 375x812 DPR2, i.e. about 2.5ms
   * a frame for the solver step AND the whole paint.
   */
  const half = 0.7;
  const blob = layer(width, height, half);
  const s0 = layer(width, height, half);
  const s1 = layer(width, height, half);
  const body = layer(width, height, half);
  const solid = layer(width, height, half);
  const ink = layer(width, height, half);
  const art = layer(width, height, dpr);

  let sprite: HTMLCanvasElement | null = null;
  let spriteR = 0;
  const surface: number[] = [];
  /** Three lowest y per column — see `buildSurface`. */
  let ranks = new Float64Array(0);

  // `(d/T)^(2^SQUARINGS)` clipped at 1, expressed as squarings + doublings +
  // one fractional trim, since `globalAlpha` can only scale DOWN.
  const power = 2 ** SQUARINGS;
  const gain = T_BODY ** -power;
  const doublings = Math.max(0, Math.ceil(Math.log2(gain)));
  const trim = gain / 2 ** doublings;

  /** Threshold the density field into `out`. */
  function threshold(out: Layer, blurPx: number): void {
    reset(s0, half);
    s0.ctx.filter = `blur(${blurPx}px)`;
    s0.ctx.drawImage(blob.el, 0, 0, width, height);
    s0.ctx.filter = "none";
    let src: Layer = s0;
    let dst: Layer = s1;
    for (let i = 0; i < SQUARINGS; i++) {
      reset(dst, half);
      dst.ctx.drawImage(src.el, 0, 0, width, height);
      dst.ctx.globalCompositeOperation = "destination-in";
      dst.ctx.drawImage(src.el, 0, 0, width, height);
      src = dst;
      dst = dst === s0 ? s1 : s0;
    }
    // The fractional part of the gain, applied while the values are still far
    // below 1 and nothing can clip.
    reset(dst, half);
    dst.ctx.globalAlpha = trim;
    dst.ctx.drawImage(src.el, 0, 0, width, height);
    src = dst;
    dst = dst === s0 ? s1 : s0;
    for (let i = 0; i < doublings; i++) {
      reset(dst, half);
      dst.ctx.globalCompositeOperation = "lighter";
      dst.ctx.drawImage(src.el, 0, 0, width, height);
      dst.ctx.drawImage(src.el, 0, 0, width, height);
      const swap = src;
      src = dst;
      dst = swap;
    }
    reset(out, half);
    out.ctx.drawImage(src.el, 0, 0, width, height);
  }

  /** Topmost particle per column, smoothed — the waterline the highlights are
   *  painted along. Falls back to the floor where a column holds no water. */
  function buildSurface(f: Fluid, fy: number): void {
    const cols = Math.max(
      SURFACE_MIN_COLS,
      Math.ceil(width / SURFACE_COL_PX),
    );
    surface.length = cols;
    surface.fill(fy);
    const cw = width / cols;
    // ⚠️ THE THIRD-LOWEST PARTICLE, NOT THE LOWEST. Spray is not the
    // waterline: one droplet thrown clear of a wave is still the topmost
    // particle in its column, and it dragged the highlight band hundreds of
    // pixels up into empty air, where the body mask then clipped the band away
    // — so the painted surface simply stopped existing along most of the
    // water. A speed test was the first attempt and is not enough on its own,
    // because "fast" is bounded by the solver's own ceiling and a droplet
    // coasting at the top of its arc is momentarily slow. A rank statistic
    // does not care why the outlier is there. Three is enough with ~30
    // particles a column, and the half-pitch puts the line back on the
    // surface rather than one row under it.
    if (ranks.length < cols * 3) ranks = new Float64Array(cols * 3);
    ranks.fill(fy, 0, cols * 3);
    for (let i = 0; i < f.n; i++) {
      const c = Math.min(cols - 1, Math.max(0, Math.floor(f.x[i] / cw)));
      const b = c * 3;
      const y = f.y[i];
      if (y < ranks[b]) {
        ranks[b + 2] = ranks[b + 1];
        ranks[b + 1] = ranks[b];
        ranks[b] = y;
      } else if (y < ranks[b + 1]) {
        ranks[b + 2] = ranks[b + 1];
        ranks[b + 1] = y;
      } else if (y < ranks[b + 2]) {
        ranks[b + 2] = y;
      }
    }
    for (let c = 0; c < cols; c++) {
      surface[c] = Math.min(fy, ranks[c * 3 + 2] - f.spacing * 0.5);
    }
    // ⚠️ A MEDIAN PASS BEFORE THE SMOOTHING, because a mean cannot remove a
    // spike, only spread it. One droplet thrown a hundred pixels clear of the
    // wave takes its whole column's waterline with it, and the highlight band
    // then leaps out of frame for that column — which rendered as the surface
    // paint breaking into three disconnected hammocks instead of one ribbon.
    for (let c = 1; c < cols - 1; c++) {
      const a = surface[c - 1];
      const b = surface[c];
      const d = surface[c + 1];
      surface[c] = Math.max(Math.min(a, b), Math.min(Math.max(a, b), d));
    }
    // Two smoothing passes: the raw per-column minimum is spiky where a single
    // droplet leads a column, and a spiky highlight reads as noise, not water.
    for (let pass = 0; pass < 2; pass++) {
      let prev = surface[0];
      for (let c = 1; c < cols - 1; c++) {
        const cur = surface[c];
        surface[c] = prev * 0.25 + cur * 0.5 + surface[c + 1] * 0.25;
        prev = cur;
      }
    }
  }

  /** Stroke the waterline, breaking wherever it turns too steep. */
  function strokeSurface(c2: CanvasRenderingContext2D, offset: number): void {
    const cols = surface.length;
    const cw = width / cols;
    let open = false;
    c2.beginPath();
    for (let c = 0; c < cols - 1; c++) {
      if (Math.abs(surface[c + 1] - surface[c]) / cw > REFLECT_MAX_SLOPE) {
        open = false;
        continue;
      }
      const x0 = (c + 0.5) * cw;
      const x1 = (c + 1.5) * cw;
      if (!open) {
        c2.moveTo(x0, surface[c] + offset);
        open = true;
      }
      c2.quadraticCurveTo(
        x0,
        surface[c] + offset,
        (x0 + x1) / 2,
        (surface[c] + surface[c + 1]) / 2 + offset,
      );
    }
    c2.stroke();
  }

  /**
   * The band just under the waterline, as ONE closed ribbon: forward along
   * `top`, back along `bottom`.
   *
   * ⚠️ NOT A CLIP-AND-FILL OF TWO HALF-PLANES, WHICH IS WHAT IT WAS. Filling
   * "everything above surface+40" means closing the path across the top of the
   * frame, and a wavy curve closed that way has regions whose winding number
   * comes out zero — so the band vanished in patches for reasons that had
   * nothing to do with the water. A ribbon has one consistent winding
   * everywhere and needs no clip.
   */
  function bandPath(
    c2: CanvasRenderingContext2D,
    top: number,
    bottom: number,
  ): void {
    const cols = surface.length;
    const cw = width / cols;
    c2.beginPath();
    c2.moveTo(0, surface[0] + top);
    for (let c = 0; c < cols; c++) c2.lineTo((c + 0.5) * cw, surface[c] + top);
    c2.lineTo(width, surface[cols - 1] + top);
    c2.lineTo(width, surface[cols - 1] + bottom);
    for (let c = cols - 1; c >= 0; c--) {
      c2.lineTo((c + 0.5) * cw, surface[c] + bottom);
    }
    c2.lineTo(0, surface[0] + bottom);
    c2.closePath();
  }

  function draw(f: Fluid, progress: number): void {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, target.width, target.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    if (progress <= 0) return;

    const flat = flatAlpha(progress);
    const rigid = rigidAlpha(progress);
    const fy = floorY(f.step, f.cfg, f.poolDepth);

    // ── The density field ────────────────────────────────────────────────
    const r = SPRITE_R * f.spacing;
    if (!sprite || Math.abs(r - spriteR) > 0.5) {
      sprite = makeSprite(r, half);
      spriteR = r;
    }
    reset(blob, half);
    blob.ctx.globalCompositeOperation = "lighter";
    const d = r * 2;
    const bc = blob.ctx;
    for (let i = 0; i < f.n; i++) {
      const x = f.x[i];
      const y = f.y[i];
      bc.drawImage(sprite, x - r, y - r, d, d);
      // ⚠️ MIRRORED GHOSTS AT THE WALLS AND THE FLOOR, AND THEY ARE NOT AN
      // EMBELLISHMENT. A metaball isoline sits roughly half a pitch inside the
      // outermost particles, and the solver keeps those a contact margin clear
      // of the boundary — so water resting against the left wall drew with a
      // three pixel WHITE sliver down the edge of the frame, and water resting
      // on the rising floor left a twenty-five pixel scalloped strip of white
      // between its underside and the solid fill below. Both are the same
      // defect: the field decays where there is no fluid to sample, and at a
      // wall the missing fluid is a reflection of the fluid that is there.
      // Mirroring restores it, so the isoline runs flush to the boundary.
      if (x < r) bc.drawImage(sprite, -x - r, y - r, d, d);
      else if (x > width - r) bc.drawImage(sprite, 2 * width - x - r, y - r, d, d);
      if (y > fy - r) bc.drawImage(sprite, x - r, 2 * fy - y - r, d, d);
    }

    threshold(body, FIELD_BLUR * f.spacing);
    reset(solid, half);
    for (const [ox, oy] of [
      [0, 0],
      [DILATE, 0],
      [-DILATE, 0],
      [0, DILATE],
      [0, -DILATE],
    ]) {
      solid.ctx.drawImage(body.el, ox, oy, width, height);
    }
    buildSurface(f, fy);

    // ── Everything below the floor is solid, and always was ──────────────
    // The sim carries one slab of water; the fill phase raises the floor under
    // it. There is nothing to simulate below the waterline, so it is a rect.
    if (fy < height) {
      ctx.fillStyle = palette.base;
      ctx.fillRect(0, fy - 1, width, height - fy + 1);
    }

    // ── The ink line ─────────────────────────────────────────────────────
    // Two offset copies of the body silhouette, UNDER it, so what survives is
    // a rim that is heavier below-right than above-left. An even contour reads
    // as vector art; an uneven one reads as a brush that had a direction.
    reset(ink, half);
    ink.ctx.drawImage(solid.el, 0, 0, width, height);
    ink.ctx.drawImage(solid.el, INK_WEIGHT * 0.55, INK_WEIGHT, width, height);
    ink.ctx.drawImage(
      solid.el,
      -INK_WEIGHT * 0.45,
      -INK_WEIGHT * 0.5,
      width,
      height,
    );
    ctx.globalAlpha = 0.92;
    drawTinted(ctx, ink, palette.ink);
    ctx.globalAlpha = 1;

    drawTinted(ctx, solid, palette.base);

    // ── The painted interior, clipped to the body ────────────────────────
    reset(art, dpr);
    const a = art.ctx;

    // Depth: the water darkens away from its surface.
    const grad = a.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, "rgba(0,0,0,0)");
    grad.addColorStop(1, "rgba(0,0,0,0.15)");
    a.fillStyle = grad;
    a.fillRect(0, 0, width, height);

    // The lighter band under the waterline — the single strongest cue that
    // this is a liquid surface and not a shape with a wavy top.
    bandPath(a, 9, 42);
    a.fillStyle = palette.mid;
    a.globalAlpha = 0.85;
    a.fill();
    a.globalAlpha = 1;

    // The reflection: broken dashes along the waterline, denser where the
    // surface is flat. Phase comes from x only, so it is scroll-deterministic.
    a.strokeStyle = palette.light;
    a.lineCap = "round";
    a.lineWidth = 3.5;
    a.globalAlpha = 0.9;
    a.setLineDash([26, 34, 9, 46]);
    a.lineDashOffset = 0;
    strokeSurface(a, 5.5);
    a.lineWidth = 2;
    a.globalAlpha = 0.55;
    a.setLineDash([52, 96, 14, 60]);
    a.lineDashOffset = 31;
    strokeSurface(a, 22);
    a.setLineDash([]);
    a.globalAlpha = 1;

    a.globalCompositeOperation = "destination-in";
    a.drawImage(solid.el, 0, 0, width, height);
    ctx.drawImage(art.el, 0, 0, width, height);

    // ── Foam ─────────────────────────────────────────────────────────────
    //
    // ⚠️ ONLY AT THE SURFACE, AND ONLY FAST. Foam keyed on speed alone put a
    // fleck on every particle in the surge — which, on a regular lattice, is a
    // GRID of identical circles marching through solid blue. That single
    // detail did more to make the effect look cheap than anything else in the
    // frame: real spray is thrown off the top of a wave, it is never a texture
    // inside the body, and it is never evenly spaced. So a particle qualifies
    // only if it is within a pitch and a half of its column's waterline, and
    // its size is hashed off its index so no two neighbours match.
    const cols = surface.length;
    const cw = width / cols;
    const foamSpeed = f.speedCap * FOAM_SPEED_FRACTION;
    ctx.fillStyle = palette.light;
    for (let i = 0; i < f.n; i++) {
      const sp = Math.hypot(f.vx[i], f.vy[i]);
      if (sp < foamSpeed) continue;
      const c = Math.min(cols - 1, Math.max(0, Math.floor(f.x[i] / cw)));
      if (f.y[i] > surface[c] + f.spacing * 1.5) continue;
      const k = Math.min(1, (sp - foamSpeed) / (f.speedCap - foamSpeed));
      const hash = ((i * 2654435761) >>> 8) / 16777216;
      ctx.globalAlpha = (0.16 + 0.46 * k) * (0.45 + 0.55 * hash);
      const rr = f.spacing * (0.06 + 0.13 * k) * (0.5 + 1.0 * hash);
      ctx.beginPath();
      ctx.arc(f.x[i], f.y[i], rr, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // ── The two crossfades that bookend the whole thing ──────────────────
    if (rigid > 0) {
      ctx.globalAlpha = rigid;
      ctx.fillStyle = palette.base;
      ctx.fillRect(
        geom.blockX,
        geom.blockY,
        width - geom.blockX,
        height - geom.blockY,
      );
      ctx.globalAlpha = 1;
    }
    if (flat > 0) {
      ctx.globalAlpha = flat;
      ctx.fillStyle = palette.base;
      ctx.fillRect(0, 0, width, height);
      ctx.globalAlpha = 1;
    }
  }

  /** Paint a silhouette layer in one flat colour. `source-in` on a scratch is
   *  avoided by reusing `s0`, which the threshold chain has finished with. */
  function drawTinted(
    dst: CanvasRenderingContext2D,
    src: Layer,
    colour: string,
  ): void {
    reset(s0, half);
    s0.ctx.drawImage(src.el, 0, 0, width, height);
    s0.ctx.globalCompositeOperation = "source-in";
    s0.ctx.fillStyle = colour;
    s0.ctx.fillRect(0, 0, width, height);
    dst.drawImage(s0.el, 0, 0, width, height);
  }

  return {
    draw,
    dispose: () => {
      for (const l of [blob, s0, s1, body, solid, ink, art]) {
        l.el.width = 0;
        l.el.height = 0;
      }
    },
  };
}
