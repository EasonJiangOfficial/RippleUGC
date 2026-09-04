/**
 * THE TESTIMONIAL BAND'S MATHS: the liquid edges and the two moving rows.
 *
 * Owner, 2026-09-04: *"the top and bottom of this section should be liquidy
 * and fluid bouncy like exactly like how it is on the website and as you
 * scroll past the 2 rows scroll faster."*
 *
 * ═══ THE FOUR RULINGS OF 2026-09-04 THAT REWROTE THE EDGE ═════════════════
 * Owner, walking down the built band: *"scrolling down should make the border
 * between these 2 sections flow not just scrolling up"*, *"the defualt state
 * of the border of this section needs to be more wavy and not flat"*, *"same
 * with the bottom border"*.
 *
 * So the map that used to run velocity to a SIGNED displacement now runs the
 * MAGNITUDE of the velocity to a SWELL: `edgeSwell` is even, so a flick either
 * way grows the same wave, and only the phase walk keeps the sign, as the
 * direction the crests travel. And the resting curve is no longer one fixed
 * two crest shape: it is three low frequency terms whose phases walk at
 * different rates, so the edge breathes for as long as the page is open and
 * never settles into a rule.
 *
 * ⚠️ SAME REASON AS `word-stack-motion.ts`: none of this is observable from a
 * jsdom render. `scrollY` never moves, `requestAnimationFrame` never ticks and
 * an SVG path has no measurable shape without a layout engine, so a component
 * test can only prove the band mounted. Pulled out here it is arithmetic, and
 * `components/landing/__tests__/testimonials-liquid.test.ts` pins the two maps
 * the brief names: velocity -> edge amplitude (monotone, bounded, zero at
 * rest) and scroll -> row translate (pure, wrapped, reversible).
 *
 * ⛔ TRANSFORM, OPACITY AND ONE `d` ATTRIBUTE. The rows are `translateX` on a
 * track; the edges are a path on a 1000-unit-wide viewBox. Nothing here drives
 * a width, a height or a colour.
 */

/* ═══ THE EDGES ══════════════════════════════════════════════════════════ */

/**
 * Half the height of an edge strip, in px, and therefore how far the band
 * overlaps each neighbour. The section carries `margin-block: -EDGE_STRIP`
 * against `padding-block: EDGE_STRIP`, so its painted box grows into the white
 * above and the pricing stage below without moving a single pixel of either
 * one's layout. The curve oscillates about the strip's midline, which is
 * exactly the band's natural edge.
 */
export const EDGE_STRIP = 80;

/**
 * THE RESTING WAVE'S OWN AMPLITUDE, in px, before any scroll touches it.
 *
 * ⚠️ THE OLD 22 MEASURED CORRECTLY AND SHOWED 5px. That is the whole of the
 * owner's *"the defualt state of the border of this section needs to be more
 * wavy and not flat"*, and the cause was not this number: the ground plate was
 * inset by ONE strip, so it painted flat navy across every part of the curve
 * that dipped BELOW the midline and left only the crests above it visible. The
 * resting curve ran +4.9px to -17.5px and a capture of the top edge measured a
 * 5px span, because the 17.5px half was filled in behind it. The plate is now
 * inset by the FULL strip height, so both halves of the wave are the boundary
 * and the number below is the amplitude a visitor actually gets.
 *
 * Measured at 24 columns across the width, over a whole phase cycle, the
 * resting crest to trough never falls below 18.2px and reaches 35.6px. The
 * floors it has to clear are 12px at 1440 and 8px at 390, and the curve is the
 * same in both because the strip is 160px tall at every width against a
 * 160 unit viewBox: one vertical unit is one pixel everywhere.
 */
export const EDGE_REST_AMP = 22;

/**
 * The furthest the SCROLL can add to that amplitude, in px. A full swell puts
 * the wave at (22 + 34) / 22 = 2.5x its resting height, which measures as a
 * crest to trough of at least 59px against a resting 18.2px at its worst
 * phase, so the swell is never ambiguous in a capture.
 *
 * The number that has to fit the strip is not this one on its own: it is the
 * whole curve at full swell, ripple included, which peaks 56.5px off the
 * midline of the 80 available. The guard walks it and proves no crest is ever
 * clipped square.
 */
export const EDGE_AMP = 34;

/**
 * THE RESTING WAVE. Three low frequency terms, tapered to nothing at both
 * corners, and NORMALISED so `|restWave| <= 1` (the weights sum to 1).
 *
 * ⚠️ IT TAKES A PHASE NOW, AND THAT IS A RULING, NOT A REGRESSION. The first
 * build made a point of the resting shape being fixed, so that *"only react
 * when scrolling"* was true by construction. The owner then asked for the
 * opposite: a default state that is *"more wavy"* and alive. The three terms
 * walk at 1, -0.55 and 0.30 times the phase rate, so they slide across each
 * other instead of translating as one rigid shape, and the crest count stays
 * between 3 and 5 at every phase.
 *
 * At the resting phase rate the fastest any point of the curve moves is about
 * 5px per second, which is a breath, not an animation.
 */
function restWave(t: number, phase: number): number {
  const taper = Math.sin(Math.PI * t);
  return (
    (Math.sin(2 * Math.PI * (1.9 * t + phase)) * 0.46 +
      Math.sin(2 * Math.PI * (3.1 * t - phase * 0.55 + 0.31)) * 0.34 +
      Math.sin(2 * Math.PI * (4.6 * t + phase * 0.3 + 0.66)) * 0.2) *
    taper
  );
}

/**
 * The scroll speed, in px/s, at which the swell reaches `tanh(1)` (76%) of
 * `EDGE_AMP`. A comfortable wheel scroll is around 600 px/s and adds about
 * 10px to the amplitude; a trackpad flick at 3000 px/s takes it to about 32px.
 */
export const EDGE_VEL_REF = 2000;

/** Spring stiffness, rad/s. */
export const EDGE_OMEGA = 14;

/**
 * Damping ratio. Under 1 on purpose: the owner asked for *"bouncy"*, and a
 * critically damped edge slides home without ever passing the line, which
 * reads as a stiff mask rather than as water. At 0.5 the overshoot is one
 * visible bounce and the 2% settling time is 4/(zeta*omega) = 571ms, inside
 * the roughly one second the ruling allows for the return to rest.
 *
 * ⚠️ THE UNDERSHOOT IS WHY THE SWELL MAY GO SLIGHTLY NEGATIVE. Releasing from
 * the cap the spring dips about 16% of the step below zero, i.e. to about
 * -5.4px, which shrinks the resting wave for a moment and never inverts it
 * (that would need -22). The guard pins the bound rather than clamping the
 * value, because the dip is the rebound and it is worth seeing.
 */
export const EDGE_ZETA = 0.5;

/**
 * The swell a scroll velocity asks for, in px of extra amplitude.
 *
 * ⚠️ EVEN, NOT ODD, AND THAT IS OWNER RULING 1: *"scrolling down should make
 * the border between these 2 sections flow not just scrolling up"*. The old
 * map was `tanh(v / ref)`, signed, so a downward scroll pushed the whole curve
 * one way and an upward scroll the other, and against the ground plate only
 * one of the two directions uncovered anything. Taking the MAGNITUDE means
 * both directions grow the same wave; the sign survives in `stepPhase`, which
 * is where it belongs, as the direction the crests travel.
 *
 * `tanh` keeps the three properties the guard tests: monotone in |velocity|,
 * bounded by `EDGE_AMP`, and exactly 0 at rest, so a parked page carries the
 * resting wave and nothing added to it.
 */
export function edgeSwell(velocity: number): number {
  return EDGE_AMP * Math.tanh(Math.abs(velocity) / EDGE_VEL_REF);
}

/**
 * The most swell the spring can actually reach, overshoot included. The spring
 * is under-damped by design, so it passes `EDGE_AMP` once on the way up by
 * about 16% of the step, and the strip has to be sized for THAT number rather
 * than for the target. At full swell plus the overshoot the curve peaks 62.6px
 * off the midline of the 80 available.
 */
export const EDGE_SWELL_MAX = EDGE_AMP * 1.2;

/** A spring's state. Position in px, velocity in px/s. */
export interface SpringState {
  readonly value: number;
  readonly velocity: number;
}

export const EDGE_SPRING_REST: SpringState = { value: 0, velocity: 0 };

/** The integrator's fixed inner step, in seconds. Stable at this omega. */
const SPRING_STEP = 1 / 120;

/** The most simulated time one frame may advance, in seconds. */
export const SPRING_MAX_DT = 0.25;

/**
 * Advance a damped harmonic oscillator toward `target` by `dt` of REAL time,
 * in fixed sub-steps of 1/120s. Each sub-step is semi-implicit Euler (velocity
 * updated first, then position from the NEW velocity) because explicit Euler
 * gains energy, and a spring that gains energy on a page nobody is scrolling
 * is an edge that grows without being asked to.
 *
 * ⚠️ IT SUB-STEPS BECAUSE IT USED TO CLAMP `dt` TO 1/30 AND TAKE ONE STEP, AND
 * THAT MADE THE SETTLE FRAME-RATE DEPENDENT. Measured in headless Chromium on
 * this page, where software GL gives the loop bursts of frames separated by
 * stalls: a wheel at 1818 px/s moved the swell 6px in 300ms, because one frame
 * arriving 300ms late advanced the spring by 33ms, not by 300ms. A phone at
 * 30fps has the same problem in a milder form, and "eases back over roughly a
 * second" is a promise about the CLOCK, not about the frame budget. Fixed
 * sub-steps make the response the same at 15fps as at 120fps.
 *
 * `dt` is still capped, at `SPRING_MAX_DT`: a background tab or a debugger
 * pause hands back a delta of seconds, and simulating all of it would be
 * thirty seconds of arithmetic for one frame nobody watched.
 */
export function stepSpring(
  state: SpringState,
  target: number,
  dt: number,
  omega: number = EDGE_OMEGA,
  zeta: number = EDGE_ZETA,
): SpringState {
  let remaining = Math.max(0, Math.min(dt, SPRING_MAX_DT));
  let { value, velocity } = state;
  while (remaining > 0) {
    const h = Math.min(SPRING_STEP, remaining);
    remaining -= h;
    velocity += h * (-2 * zeta * omega * velocity - omega * omega * (value - target));
    value += velocity * h;
  }
  return { value, velocity };
}

/** Cycles per second the resting phase walks. See `restWave`: about 5px/s. */
export const EDGE_PHASE_REST = 0.05;

/** Cycles per second the phase walk gains at a saturating scroll velocity. */
export const EDGE_PHASE_SCROLL = 0.3;

/**
 * Advance the phase by one frame. THE ONLY PLACE THE SCROLL'S SIGN IS READ:
 * scrolling down walks the crests one way and scrolling up the other, which is
 * what keeps a two way swell from looking identical in both directions. The
 * rest rate is never zero, because ruling 2 asks for a default state that is
 * alive rather than a still picture.
 *
 * `dt` is capped at `SPRING_MAX_DT`, like the spring's, for the same
 * backgrounded tab reason and so that the two stay in step at any frame rate.
 */
export function stepPhase(phase: number, dt: number, velocity: number): number {
  const h = Math.max(0, Math.min(dt, SPRING_MAX_DT));
  return (
    phase +
    h * (EDGE_PHASE_REST + EDGE_PHASE_SCROLL * Math.tanh(velocity / EDGE_VEL_REF))
  );
}

/** The edge path's viewBox width. The strip stretches to the band's width. */
export const EDGE_VIEW_W = 1000;

/** The edge path's viewBox height: the full strip, both halves. */
export const EDGE_VIEW_H = EDGE_STRIP * 2;

/**
 * The y of the liquid edge at `t` (0 at the start side, 1 at the end side), in
 * the strip's own units, for a non negative `swell` and a walking `phase`.
 *
 * The swell SCALES the resting wave rather than displacing it, and adds a
 * faster ripple on top of it, so what a scroll does is make the same water
 * bigger. Three things are true of this curve and all three are tested:
 *
 *   · at `swell === 0` it is the resting wave, which is never flat and never
 *     still;
 *   · at t = 0 and t = 1 it is ALWAYS the midline, whatever the swell or the
 *     phase, so the liquid meets the viewport's two sides square and the band
 *     cannot show a notch in either corner;
 *   · a swell only ever grows the crest to trough, in either scroll direction.
 */
export function edgeY(t: number, swell: number, phase: number): number {
  const taper = Math.sin(Math.PI * t); // 0 at both ends, 1 in the middle
  const ripple =
    Math.sin(2 * Math.PI * (5.3 * t + phase * 1.8)) * 0.26 +
    Math.sin(2 * Math.PI * (7.1 * t - phase * 1.3 + 0.5)) * 0.14;
  return (
    EDGE_STRIP -
    ((EDGE_REST_AMP + swell) * restWave(t, phase) + swell * ripple * taper)
  );
}

function edgePoints(swell: number, phase: number, samples: number): string {
  const pts: string[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    pts.push(
      `${((t * EDGE_VIEW_W)).toFixed(1)},${edgeY(t, swell, phase).toFixed(2)}`,
    );
  }
  return pts.join(" L");
}

/**
 * The TOP strip: the band's own colour fills everything BELOW the curve, and
 * everything above it is transparent, so the white of the Hall of Fame shows
 * through wherever the liquid has pulled away. That is why there is no seam to
 * hide: the neighbour is not painted over, it is simply not covered.
 *
 * ⚠️ THE GROUND PLATE MUST BE INSET BY `EDGE_VIEW_H`, NOT BY `EDGE_STRIP`.
 * Inset by one half strip it paints flat navy across every trough of this
 * curve and the band shows only the crests, which is the 5px "almost straight
 * line" the owner rejected. `Testimonials.tsx` carries that inset and this
 * comment is the reason it looks over generous.
 */
export function topEdgePath(swell: number, phase: number, samples = 96): string {
  return `M0,${edgeY(0, swell, phase).toFixed(2)} L${edgePoints(swell, phase, samples)} L${EDGE_VIEW_W},${EDGE_VIEW_H} L0,${EDGE_VIEW_H} Z`;
}

/** The BOTTOM strip: the band's colour fills everything ABOVE the curve. */
export function bottomEdgePath(swell: number, phase: number, samples = 96): string {
  return `M0,${edgeY(0, swell, phase).toFixed(2)} L${edgePoints(swell, phase, samples)} L${EDGE_VIEW_W},0 L0,0 Z`;
}

/* ═══ THE ROWS ═══════════════════════════════════════════════════════════ */

/**
 * Track travel per pixel of scroll. The brief's window is 0.6 to 1.0; 0.82
 * sits high in it, which is what makes the rows read as clearly FASTER than
 * the page rather than as a parallax layer trailing it.
 */
export const ROW_GAIN = 0.82;

/**
 * Ambient drift, px/s, so a parked page still has water moving through it.
 * Small enough that a card crosses a 1440 viewport in about a minute and a
 * half: present, never distracting, and never mistaken for the scroll map.
 *
 * ⚠️ THIS IS A DECISION, NOT AN OVERSIGHT, AND IT IS RECORDED HERE BECAUSE A
 * VERIFIER HAD TO ASK. *"only react when scrolling"* is a ruling about the
 * EDGES: the owner wrote it about *"the top and bottom of the fluid of the
 * section"*, and about the rows he wrote the opposite, *"as you scroll past
 * the 2 rows scroll faster"*, which is a statement about speed and not about
 * standing still. A row that parks dead the instant the page stops reads as a
 * carousel someone paused. Measured at 13.69 px/s against the 14 asked for.
 * Reduced motion drops it to nothing along with the rest of the loop.
 */
export const ROW_DRIFT = 14;

/** Row 1 runs toward the start side as the page goes down; row 2 the other way. */
export type RowDirection = 1 | -1;

/**
 * The unwrapped travel of a row, in px. A pure function of scroll and elapsed
 * time and nothing else, so scrolling back up runs it exactly backwards.
 */
export function rowRaw(
  scroll: number,
  seconds: number,
  direction: RowDirection,
): number {
  return direction * (scroll * ROW_GAIN + seconds * ROW_DRIFT);
}

/**
 * Fold the travel into one copy of the track, so a track rendered twice wraps
 * seamlessly however far the page has scrolled. Always in `[0, width)`, and 0
 * for an unmeasured track (before the ResizeObserver has reported, `width` is
 * 0 and the row must simply sit still rather than divide by it).
 */
export function wrapOffset(raw: number, width: number): number {
  if (!(width > 0) || !Number.isFinite(raw)) return 0;
  return ((raw % width) + width) % width;
}

/** The `translateX` a row's track wants, in px. Always <= 0, never < -width. */
export function rowTranslate(
  scroll: number,
  seconds: number,
  direction: RowDirection,
  width: number,
): number {
  const offset = wrapOffset(rowRaw(scroll, seconds, direction), width);
  // `-0` is a real value in JS and `Object.is(-0, 0)` is false, which makes a
  // "the row is parked" assertion fail for no reason a visitor could see.
  return offset === 0 ? 0 : -offset;
}
