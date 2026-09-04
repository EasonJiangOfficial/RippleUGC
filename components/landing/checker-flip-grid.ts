/**
 * CHECKER FLIP — the pure geometry, the mark, and the ripple timing behind the
 * blue → white transition.
 *
 * Owner, 2026-09-03 (the original brief): *"squares flip around in a checkered
 * pattern from the bottom left corner of the screen to the top right"*.
 *
 * Owner, 2026-09-04 (the brief this file now implements): *"On the square
 * section are you able to use my logo icon instead of these squares? And then
 * once everything flips over to the logo, it should look like waves. ... The
 * animation should stagger all the different blocks and stuff and make it look
 * like actual waves. I want it to look like a water effect throughout this
 * page. ... Ripple itself is named after water so this effect should trigger a
 * staggered effect to make it look like waves."*
 *
 * And the follow-up: *"Right now the squares are staggered but it doesn't look
 * wave-like. I don't think they're staggered diagonally. Maybe try that. Also
 * if you replace the solid square colors with the logo, you would need a way to
 * resolve that to white."*
 *
 * Everything here is a PURE function of scroll progress. The section is
 * scroll-driven and therefore has to be exactly reversible, and the only way to
 * be reversible for free is to hold no animation state at all: `CheckerFlip.tsx`
 * asks "what does this cell look like at progress p" once per cell per frame.
 *
 * Then two rulings in a row, and THE LAST ONE WINS. First, seeing a half-built
 * state: *"I still want it checkered for the first pass ... the other ripple
 * squares turn around until all of them are turned around. It then moves in
 * waves and resolves to white."* Then, seeing that live: *"I don't like the
 * checkered turnaround thing anymore. Revert it to what you had before. Like
 * the diagonal staggering stuff. I don't like how it's alternating now with the
 * wavy stuff."* So there is NO parity pass here any more — one front, every
 * cell, and the model that used to split the cells by `(row + col) % 2` is
 * gone rather than switched off.
 *
 * ═══ THE BEATS ═══════════════════════════════════════════════════════════
 *   A  0 → {@link PHASE_A_END}       ONE ripple from the bottom-left corner
 *                                    turns EVERY tile over to the MARK face,
 *                                    bottom-left → top-right on the diagonal —
 *                                    the water-like stagger;
 *      → {@link PHASE_B_START}       the finished wave field HOLDS so it reads;
 *   B  → {@link STILL_AT}            a second ripple CALMS the water: the wave
 *                                    lines flatten to straight, as one field;
 *      → 1                           the still water thins and fades — white.
 *
 * ═══ THE FRONT IS A RIPPLE, NOT A WIPE ═══════════════════════════════════
 * The first build ordered cells by their anti-diagonal index, which is a
 * straight edge moving corner to corner — the owner saw it and said it
 * *"doesn't look wave-like"*. {@link rippleDelay} is instead a RING: distance
 * from an origin just outside the bottom-left corner (so the front is an arc
 * travelling diagonally), plus a small sine along the ring so the arc undulates
 * like a real crest, plus a few percent of per-cell jitter so no two cells
 * share a frame exactly. See {@link RIPPLE} for the constants and the bounds
 * that keep the ring monotonic.
 *
 * ═══ THE MARK TILES INTO WAVES ═══════════════════════════════════════════
 * The logo is a square of stacked S-curve bands rising from lower-left to
 * upper-right. {@link markBands} restates it parametrically — {@link MARK_BANDS}
 * bands at pitch `1/n`, each one cubic — with the RISE OF EACH BAND EQUAL TO
 * THE PITCH. That one choice makes the tiling continuous: a band leaving the
 * right edge of a cell arrives exactly where the next band down enters its
 * neighbour, and the family is periodic in y with period 1 so rows join too.
 * Odd columns are mirrored ({@link cellMirrorX}); with zero slope at every cell
 * edge the joined lines are smooth, and the field reads as stacked ripples
 * running edge to edge rather than a grid of icons. The parameterisation is
 * also what makes the calming possible — the amplitude is an input, and at 0
 * the bands are straight horizontal lines.
 */

// ─── The track ──────────────────────────────────────────────────────────────

/**
 * Share of the SCROLL TRACK the choreography gets. The rest is a frozen tail.
 *
 * ⚠️ THE FLIP MUST NOT STILL BE RUNNING WHEN THE FRAME UNPINS, AND BEFORE THIS
 * CONSTANT IT WAS. Owner: *"why is the animation not finishing and then the
 * next section loads in it should be like the frame is frozen"*. The unpin
 * cannot be aligned with progress 1 (the offsets are measured from the section,
 * the pin from the sticky child a nav-height lower), so the animation ENDS
 * EARLY and the frame holds.
 *
 * ⚠️ THE TAIL IS SIZED AGAINST THE SECTION BELOW. `FeatureCards` derives its
 * 190svh overlap ceiling from `(1 - FLIP_SHARE) * (TRACK - 100)`, and pulls
 * itself up onto this frozen frame by that much. Move either number and keep
 * that tail ≥ 190svh plus a margin, or the cards drop in over water that is
 * still calming. 720svh × 0.665 → 412svh of choreography, 208svh of tail —
 * the SAME tail the cards were tuned against (their note says 207svh, and
 * *"the scroll after the checkered animation finishes to get to the next
 * section takes too long"* is why it must not grow). It was 760 × 0.685 while
 * the choreography carried the checkerboard pass the owner then took back.
 */
export const FLIP_SHARE = 0.665;

/** Track progress → choreography progress. Past {@link FLIP_SHARE} it is 1. */
export function flipProgress(trackProgress: number): number {
  if (trackProgress <= 0) return 0;
  if (trackProgress >= FLIP_SHARE) return 1;
  return trackProgress / FLIP_SHARE;
}

/**
 * Where every tile has turned to the mark and the wave field is complete. One
 * front over all cells — the owner's final ruling: *"Revert it to what you had
 * before. Like the diagonal staggering stuff."*
 */
export const PHASE_A_END = 0.5;

/**
 * Where the calming ripple starts. The gap after {@link PHASE_A_END} is the
 * hold — the owner asked to *"see if the pattern works out"*, and a pattern
 * that is calming the moment it completes cannot be seen at all.
 */
export const PHASE_B_START = 0.6;

// ─── The grid ───────────────────────────────────────────────────────────────

/** Cell size targets. Fewer, larger cells on a phone; the choreography is identical. */
export const COMPACT_MAX_WIDTH = 640;
const WIDE_MIN_WIDTH = 1025;

/**
 * How many columns cover a frame of this width. Chosen, not derived from a
 * pixel size, because the cells must divide the width EXACTLY — a ragged last
 * column is the one artefact the eye finds instantly.
 */
export function columnsForWidth(width: number): number {
  if (width <= COMPACT_MAX_WIDTH) return 8;
  if (width < WIDE_MIN_WIDTH) return 12;
  return 18;
}

/** Rows needed to cover `height` with square cells of side `cell`. */
export function rowsForFrame(height: number, cell: number): number {
  if (!(cell > 0)) return 1;
  return Math.max(1, Math.ceil(height / cell));
}

// ─── The mark ───────────────────────────────────────────────────────────────

/** Wave bands per cell. The logo shows four. */
export const MARK_BANDS = 4;

/** Band stroke width, in cell units. The logo's bands are about a tenth of its side. */
export const MARK_STROKE = 0.11;

/**
 * How far each band climbs across the cell, in PITCHES. The logo's bands climb
 * more than one pitch; the tiling stays continuous at any value because odd
 * columns are mirrored ({@link cellMirrorX}) — the neighbour's edge carries the
 * same heights — and the family is periodic in y regardless.
 */
export const MARK_RISE = 1.6;

/**
 * Every band that touches this cell: `k = -1 .. n`, so the half-bands the
 * neighbours share across the top and bottom edges are drawn on this side too.
 * Each is one cubic from `(0, y0)` to `(1, y1)`, flat at both ends. `amp` is
 * the wave amplitude — 1 is the mark, 0 is still water (straight lines).
 */
export function markBands(amp: number): { y0: number; y1: number }[] {
  const pitch = 1 / MARK_BANDS;
  const rise = amp * MARK_RISE * pitch;
  const out: { y0: number; y1: number }[] = [];
  // One extra band each side per pitch of rise, so the bands that lean in
  // over the top and bottom edges from the neighbouring rows are drawn too.
  const spill = Math.ceil((MARK_RISE + 1) / 2);
  for (let k = -spill; k < MARK_BANDS + spill; k++) {
    const centre = (k + 0.5) * pitch;
    out.push({ y0: centre + rise / 2, y1: centre - rise / 2 });
  }
  return out;
}

/**
 * The mark as an SVG path in a unit `viewBox="0 0 1 1"`, stroked at
 * {@link MARK_STROKE}. The traced glyph, and the asset the canvas draws.
 */
export function markPathD(amp = 1): string {
  return markBands(amp)
    .map(
      ({ y0, y1 }) =>
        `M 0 ${round(y0)} C 0.5 ${round(y0)} 0.5 ${round(y1)} 1 ${round(y1)}`,
    )
    .join(" ");
}

function round(v: number): number {
  return Math.round(v * 1e4) / 1e4;
}

/** The Ripple mark, as drawn. */
export const RIPPLE_MARK_D = markPathD(1);

/**
 * Odd columns show the mark mirrored left-to-right. A band leaves an even
 * cell's right edge at the same height its mirror image enters the odd cell,
 * so every line is continuous, and with the zero slope at each edge the join
 * is smooth: the field becomes stacked sinusoids two cells long.
 */
export function cellMirrorX(_row: number, col: number): boolean {
  return col % 2 === 1;
}

// ─── The ripple ─────────────────────────────────────────────────────────────

/**
 * The wave-front model.
 *
 *   undulation  amplitude of the sine along the ring, in radius units;
 *   crests      how many sine periods fit around the full circle — 6 gives one
 *               and a half crests across the quarter-ring the frame sees, so
 *               the arc rolls rather than scallops;
 *   travel      how fast the sine slides along the ring as the ring grows
 *               (radians per unit radius), so the crests move, not just the arc;
 *   jitter      per-cell offset bound, in radius units.
 *
 * ⚠️ `undulation * travel < 1` KEEPS THE RING MONOTONIC: the arrival time's
 * derivative in `r` is `1 + undulation * travel * cos(·)`, which stays positive
 * only under that bound. Break it and a cell further out can turn before a
 * cell nearer the origin, and the front shows holes.
 */
export const RIPPLE = {
  undulation: 0.08,
  crests: 6,
  travel: 5,
  jitter: 0.03,
} as const;

/** Distance from the ripple origin, 0 at the bottom-left cell, 1 at the top-right. */
export function cellRadius(row: number, col: number, rows: number, cols: number): number {
  // Origin half a cell outside the bottom-left corner: (-0.5, rows + 0.5).
  const dx = col + 0.5 + 0.5;
  const dy = rows + 0.5 - (row + 0.5);
  const max = Math.hypot(cols, rows) || 1;
  return Math.hypot(dx, dy) / max;
}

/** Bearing from the origin, 0 along the bottom edge, π/2 up the left edge. */
export function cellBearing(row: number, col: number, rows: number, cols: number): number {
  void cols;
  const dx = col + 1;
  const dy = rows - row;
  return Math.atan2(dy, dx);
}

/** Deterministic per-cell noise in [-1, 1]. The same cell always gets the same value. */
export function cellJitter(row: number, col: number): number {
  const s = Math.sin(row * 12.9898 + col * 78.233) * 43758.5453;
  return (s - Math.floor(s)) * 2 - 1;
}

/**
 * Arrival time of the ring at a point, in radius units, before jitter: the
 * radius plus the undulating crest. Monotonic in `r` for a fixed bearing.
 */
export function ringArrival(r: number, bearing: number): number {
  return (
    r +
    RIPPLE.undulation *
      Math.sin(RIPPLE.crests * bearing + RIPPLE.travel * r)
  );
}

/** The largest spread the model can produce, so the delay normalises to 0..1. */
const ARRIVAL_SLACK = RIPPLE.undulation + RIPPLE.jitter;

/**
 * When the ripple reaches a POINT of the frame, normalised so the earliest
 * possible arrival is 0 and the latest is 1. `x` and `y` are in cell units
 * from the top-left of the frame (a cell's centre is `col + 0.5, row + 0.5`),
 * and the field is CONTINUOUS — no per-cell jitter — so two cells that share
 * an edge read the identical value on it. That is what lets the calming be
 * sampled per band endpoint and stay unbroken across every seam (see
 * {@link amplitudeAt}).
 */
export function pointDelay(x: number, y: number, rows: number, cols: number): number {
  const row = y - 0.5;
  const col = x - 0.5;
  const raw = ringArrival(cellRadius(row, col, rows, cols), cellBearing(row, col, rows, cols));
  return (raw + ARRIVAL_SLACK) / (1 + 2 * ARRIVAL_SLACK);
}

/**
 * When the ripple reaches a CELL: the field at its centre plus its jitter.
 * Bottom-left cells are near 0, top-right near 1. This is the turn's clock —
 * a card turns as one piece, so a per-cell offset is harmless here and is what
 * keeps the crest from looking machined.
 */
export function rippleDelay(row: number, col: number, rows: number, cols: number): number {
  return (
    pointDelay(col + 0.5, row + 0.5, rows, cols) +
    (RIPPLE.jitter * cellJitter(row, col)) / (1 + 2 * ARRIVAL_SLACK)
  );
}

// ─── The windows ────────────────────────────────────────────────────────────

/**
 * Share of each phase the FRONT spends crossing the frame. Owner: *"ring speed
 * such that the front crosses the frame in ~60% of phase A"*.
 */
export const FRONT_SHARE_A = 0.6;
export const FRONT_SHARE_B = 0.55;

/**
 * Share of each phase ONE cell spends turning (or calming). ⚠️ THIS IS WHAT
 * MAKES THE FRONT A CREST AND NOT A SMEAR: the band of cells mid-turn at any
 * instant is `TURN_SHARE / FRONT_SHARE` of the frame's diagonal wide. The
 * first build let a cell's turn run for the whole remainder of the phase
 * (40%), so two thirds of the frame was mid-turn at once and the 1440 capture
 * read as a field of ragged vertical bars, not a wave. At 0.18 the crest is
 * under a third of the diagonal; the phase's last 22% is the settled field.
 */
export const TURN_SHARE_A = 0.18;
export const TURN_SHARE_B = 0.2;

/**
 * The choreography window in which a cell turns from blue to the mark: the
 * ripple runs ONCE over every cell, so a cell's window sits inside phase A at
 * its ripple delay.
 */
export function revealWindow(
  row: number,
  col: number,
  rows: number,
  cols: number,
): { start: number; end: number } {
  const length = PHASE_A_END;
  const start = rippleDelay(row, col, rows, cols) * FRONT_SHARE_A * length;
  return { start, end: start + TURN_SHARE_A * length };
}

/**
 * The choreography window in which the water at a point flattens. `row` and
 * `col` may be FRACTIONAL — the window is the continuous {@link pointDelay}
 * field's, with no jitter, so a band endpoint on a shared edge gets the same
 * window from both cells.
 */
export function calmWindow(
  row: number,
  col: number,
  rows: number,
  cols: number,
): { start: number; end: number } {
  return calmWindowAt(pointDelay(col + 0.5, row + 0.5, rows, cols));
}

/** {@link calmWindow} for a field delay already in hand. */
export function calmWindowAt(delay: number): { start: number; end: number } {
  const length = 1 - PHASE_B_START;
  const start = PHASE_B_START + delay * FRONT_SHARE_B * length;
  return { start, end: start + TURN_SHARE_B * length };
}

/**
 * Where the last point of the frame has gone flat — the whole field is still
 * water, straight lines edge to edge — and the thinning and fading begin.
 */
export const STILL_AT = PHASE_B_START + (FRONT_SHARE_B + TURN_SHARE_B) * (1 - PHASE_B_START);

/**
 * The turn's ease: a smoothstep — the card accelerates out of the field and
 * decelerates onto its back face — and DELIBERATELY WITHOUT THE OVERSHOOT the
 * first build had on the angle. A card that swings past flat and back shows
 * the ground at both its edges while it settles — on a seamless tiling that is
 * a pair of hairline slits opening and closing in every cell, measured on the
 * 1440 capture as thin vertical white lines across the finished field. The
 * liquid overshoot the brief asks for lives in the WATER instead: see
 * {@link cellSwell}, which heaves each tile's waves once as it lands.
 *
 * Not an ease-OUT cubic either: that spent the last 46% of every turn on the
 * final 10° of angle, so behind the crest a whole band of cards hung a pixel
 * short of flat, each showing a blue hairline slot at both edges — the thin
 * dark vertical lines on the 1440 capture. Smoothstep spends 20% there.
 */
export function turnEase(u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  return u * u * (3 - 2 * u);
}

/**
 * How far through its turn a cell is at `progress`: 0 blue, 1 the mark face.
 * Clamped hard at both ends.
 */
export function cellReveal(
  progress: number,
  row: number,
  col: number,
  rows: number,
  cols: number,
): number {
  const { start, end } = revealWindow(row, col, rows, cols);
  if (progress <= start) return 0;
  if (progress >= end) return 1;
  return turnEase((progress - start) / (end - start));
}

/** How far through its flattening a point is at `progress`: 0 waves, 1 flat. Linear; {@link amplitudeAt} shapes it. */
export function cellCalm(
  progress: number,
  row: number,
  col: number,
  rows: number,
  cols: number,
): number {
  const { start, end } = calmWindow(row, col, rows, cols);
  if (progress <= start) return 0;
  if (progress >= end) return 1;
  return (progress - start) / (end - start);
}

function smooth(u: number): number {
  const x = u <= 0 ? 0 : u >= 1 ? 1 : u;
  return x * x * (3 - 2 * x);
}

/**
 * "Water calms." Owner: *"you would need a way to resolve that to white"*, and
 * *"I want it to actually look wave-like"*.
 *
 * ⚠️ THE AMPLITUDE IS A FIELD, NOT A PER-CELL VALUE. The first build gave each
 * cell one amplitude from its own calm window and thinned and faded per cell
 * too, and the review capture at p=0.5 showed exactly what that is: a fully
 * flat tile hard against a full-amplitude tile with a step at the shared edge,
 * and blue smears where the clipped bands of unequal neighbours met. A step at
 * a seam is a grid, and a grid is not water.
 *
 * So the amplitude is now {@link amplitudeAt}, a function of the CONTINUOUS
 * {@link pointDelay} field, and the canvas samples it at each band's two
 * endpoints — on the cell's edges, at the band's own height. Two cells that
 * share an edge sample the identical point, so the band leaves one cell at
 * exactly the height it enters the next, at every instant of the calming. The
 * thinning and fading, which cannot vary along one stroke, wait until the
 * whole field is flat ({@link STILL_AT}) and then happen to the whole frame at
 * once: {@link stillWater}. Straight lines that thin together have no seams
 * to step at.
 *
 * `delay` is a {@link pointDelay}; the result is 1 (the mark) before the calm
 * reaches the point, the swell's heave just after the point has turned, and 0
 * (flat) once the calm has passed.
 */
export function amplitudeAt(progress: number, delay: number): number {
  const { start, end } = calmWindowAt(delay);
  const flatten = progress <= start ? 0 : progress >= end ? 1 : (progress - start) / (end - start);
  return (1 - smooth(flatten)) * swellAt(progress, delay);
}

/**
 * The still water's thinning and fading, for the whole frame: `width` 1 → 0
 * and `alpha` 1 → 0 across the last stretch of the track, both 1 before
 * {@link STILL_AT} and both 0 at 1 — so the tail is white.
 */
export function stillWater(progress: number): { width: number; alpha: number } {
  const span = 1 - STILL_AT;
  const u = (progress - STILL_AT) / span;
  return {
    width: 1 - smooth(u / 0.7),
    alpha: 1 - smooth((u - 0.4) / 0.6),
  };
}

/**
 * The liquid settle, and the second, fainter ring in one: as each tile lands
 * on its mark face its waves heave up by `amount` and subside over `width` of
 * progress. Because every tile lands on the ripple's schedule, the heave itself
 * travels the frame as a second crest a beat behind the turn. Pure and
 * bounded: 1 outside its window, so a settled tile is exactly the mark.
 */
export const SWELL = { lag: 0, width: 0.08, amount: 0.3 } as const;

export function cellSwell(
  progress: number,
  row: number,
  col: number,
  rows: number,
  cols: number,
): number {
  return swellFrom(progress, revealWindow(row, col, rows, cols).end);
}

/** The swell for a point of the field: it heaves as the front's turn passes it. */
export function swellAt(progress: number, delay: number): number {
  return swellFrom(progress, (delay * FRONT_SHARE_A + TURN_SHARE_A) * PHASE_A_END);
}

function swellFrom(progress: number, revealEnd: number): number {
  const u = (progress - revealEnd - SWELL.lag) / SWELL.width;
  if (u <= 0 || u >= 1) return 1;
  return 1 + SWELL.amount * Math.sin(Math.PI * u);
}

// ─── The settled field's edges ───────────────────────────────────────────────

/**
 * A cell edge, in whole DEVICE pixels.
 *
 * ⚠️ THIS IS THE WHOLE REASON THE SEAMS ARE GONE, AND IT IS ONE `Math.round`.
 * The settled cells are not painted one at a time any more; `CheckerFlip`
 * unions their rects into ONE clip region, fills it white once and strokes the
 * wave pattern across it once. That only works if the union has no interior
 * boundary — and it has none precisely because the right edge of cell `k` and
 * the left edge of cell `k + 1` are BOTH `snapEdge(k + 1, …)`, the identical
 * expression on the identical inputs, so they are the identical integer.
 *
 * Cell widths are routinely fractional (375 / 8 = 46.875 css, 93.75 device
 * pixels at DPR 2) and that is what defeated three earlier attempts: a rect
 * ending at x.75 and the next starting at x.75 are composited as two shapes,
 * and the antialiasing writes a lighter pixel between them however far they are
 * bled into one another. Snapped to integers they are one shape.
 *
 * `index` is the edge's column (or row) index, 0..cols; `cell` is the cell side
 * in CSS pixels; `dpr` is the canvas's device pixel ratio.
 */
export function snapEdge(index: number, cell: number, dpr: number): number {
  return Math.round(index * cell * dpr);
}
