/**
 * THE TESTIMONIAL BAND'S MATHS: the liquid edges and the two moving rows.
 *
 * Owner, 2026-09-04: *"the top and bottom of this section should be liquidy
 * and fluid bouncy like exactly like how it is on the website and as you
 * scroll past the 2 rows scroll faster, and the top and bottom of the fluid of
 * the section only react when scrolling just like the website."*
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
 * exactly the band's natural edge, and can never leave the strip: the deepest
 * a crest reaches is `EDGE_BASE + EDGE_AMP * 1.34` = 73 of the 80 available,
 * which is also the furthest the band can ever paint into a neighbour.
 */
export const EDGE_STRIP = 80;

/**
 * The furthest the SCROLL can push the edge, in px. Deliberately well under
 * `EDGE_STRIP`, because the number that must fit the strip is not this one: it
 * is `EDGE_BASE + EDGE_AMP * 1.34`, the resting wave plus the bulge plus the
 * ripple riding on top of it. At 22 + 38 * 1.34 that is 73 of the 80 available,
 * and the guard walks the whole curve to prove no crest is ever clipped square.
 */
export const EDGE_AMP = 38;

/**
 * THE EDGE IS NOT A STRAIGHT LINE AT REST, AND THAT IS THE DIFFERENCE BETWEEN
 * A LIQUID BAND AND A SECTION BOUNDARY.
 *
 * The first build had `bulge = 0` render a dead-flat edge, exactly as the map
 * says, and the capture at rest showed a hard horizontal rule between the
 * white above and the navy: correct, and cheap. So the band carries a FIXED
 * 22px wave (`restWave`) that the scroll then rides on top of.
 *
 * ⚠️ IT IS FIXED, NOT ANIMATED, AND IT CARRIES NO RIPPLE TERM. The ripple is
 * multiplied by `bulge` alone, so at rest the phase cannot move the curve by a
 * pixel however long the page is left alone. "Only reacts when scrolling" is
 * still true by construction: a resting shape is not a resting wobble.
 */
export const EDGE_BASE = 22;

/**
 * The resting wave itself: two crests, tapered to nothing at both corners, and
 * NORMALISED so `|restWave| <= 1` (the two lobes' weights sum to 1).
 *
 * ⚠️ IT TAKES NO PHASE, AND THAT IS THE WHOLE POINT. It is a shape, not an
 * animation: the same t gives the same y for the life of the page, so a
 * visitor who never scrolls never sees this move.
 *
 * ⬅️ IT USED TO BE ONE LONG DOME and the capture killed it: a single swell 10px
 * deep across 1440px measures correctly and reads as a straight rule, which is
 * a section boundary and not water. Two crests at 22px read as a wave at the
 * same glance, because what the eye finds is the CURVATURE, not the depth.
 */
function restWave(t: number): number {
  const taper = Math.sin(Math.PI * t);
  return (
    (Math.sin(2 * Math.PI * (1.15 * t + 0.07)) * 0.62 +
      Math.sin(2 * Math.PI * (2.05 * t + 0.33)) * 0.38) *
    taper
  );
}

/**
 * The scroll speed, in px/s, at which the bulge reaches `tanh(1)` (76%) of
 * `EDGE_AMP`. A comfortable wheel scroll is around 600 px/s and lifts the edge
 * about 12px; a trackpad flick at 3000 px/s takes it to about 36px. Below the
 * reference the response is close to linear, above it the edge saturates, so
 * a violent flick cannot turn the band inside out.
 */
export const EDGE_VEL_REF = 2000;

/** Spring stiffness, rad/s. */
export const EDGE_OMEGA = 14;

/**
 * Damping ratio. Under 1 on purpose: the owner asked for *"bouncy"*, and a
 * strictly critically-damped edge (zeta = 1) slides home without ever passing
 * the line, which reads as a stiff mask rather than as water. At 0.55 the
 * overshoot is exp(-pi*z/sqrt(1-z^2)) = 16% of the step, i.e. ONE
 * bounce past its resting curve, and the 2% settling time is 4/(zeta*omega) =
 * 571ms, inside the ~600ms the brief allows.
 *
 * ⚠️ MEASURED, ON THE PAGE, AND WORTH KNOWING: the step response above is what
 * the guard proves, but a visitor never gives this spring a step. Lenis is
 * already easing the scroll (lerp 0.09, a ~185ms time constant), so the
 * velocity this reads decays smoothly rather than stopping dead, and a spring
 * 2.6x faster than that input tracks it: the traced overshoot past the resting
 * curve is under a pixel. The settle is a smooth return, not a visible bounce.
 * Slowing the spring far enough to bounce visibly under Lenis pushes the
 * settle past a second, which is the requirement that wins.
 */
export const EDGE_ZETA = 0.5;

/**
 * Signed target amplitude for a scroll velocity, in px. Positive velocity is
 * scrolling DOWN the page, and lifts both edges toward the direction of travel
 * (the band's liquid body lags behind the page and stretches after it).
 *
 * `tanh` gives the three properties the guard tests: it is strictly
 * increasing, it is bounded by `EDGE_AMP`, and it is exactly 0 at rest, which
 * is what makes "the edges only react when scrolling" true by construction
 * rather than by a threshold somebody has to tune.
 */
export function edgeTarget(velocity: number): number {
  return EDGE_AMP * Math.tanh(velocity / EDGE_VEL_REF);
}

/** A spring's state. Position in px, velocity in px/s. */
export interface SpringState {
  readonly value: number;
  readonly velocity: number;
}

export const EDGE_SPRING_REST: SpringState = { value: 0, velocity: 0 };

/**
 * One semi-implicit Euler step of a damped harmonic oscillator toward
 * `target`. Semi-implicit (velocity updated first, then position from the NEW
 * velocity) because explicit Euler gains energy and a spring that gains energy
 * on a page nobody is scrolling is an edge that wobbles at rest, which is the
 * exact failure the brief calls out.
 *
 * `dt` is clamped to 1/30s so a dropped frame, a background tab or a debugger
 * pause cannot integrate a single enormous step and fling the edge off screen.
 */
export function stepSpring(
  state: SpringState,
  target: number,
  dt: number,
  omega: number = EDGE_OMEGA,
  zeta: number = EDGE_ZETA,
): SpringState {
  const h = Math.max(0, Math.min(dt, 1 / 30));
  const velocity =
    state.velocity +
    h * (-2 * zeta * omega * state.velocity - omega * omega * (state.value - target));
  return { value: state.value + velocity * h, velocity };
}

/** The edge path's viewBox width. The strip stretches to the band's width. */
export const EDGE_VIEW_W = 1000;

/** The edge path's viewBox height: the full strip, both halves. */
export const EDGE_VIEW_H = EDGE_STRIP * 2;

/**
 * The y of the liquid edge at `t` (0 at the start side, 1 at the end side), in
 * the strip's own units, for a signed `bulge` and a ripple `phase`.
 *
 * Three things are true of this curve and all three are tested:
 *
 *   · at `bulge === 0` it is the SAME fixed swell whatever the phase, i.e. it
 *     is still, not flat;
 *   · at t = 0 and t = 1 it is ALWAYS the midline, whatever the bulge or the
 *     swell, so the
 *     liquid meets the viewport's two sides square and the band cannot show a
 *     notch in either corner;
 *   · a positive bulge moves it UP (smaller y), toward a downward scroll.
 */
export function edgeY(t: number, bulge: number, phase: number): number {
  const taper = Math.sin(Math.PI * t); // 0 at both ends, 1 in the middle
  const body = Math.sin(Math.PI * t); // the drag itself, one long swell
  const ripple =
    Math.sin(2 * Math.PI * (2.3 * t + phase)) * 0.22 +
    Math.sin(2 * Math.PI * (3.7 * t - phase * 0.6)) * 0.12;
  return (
    EDGE_STRIP - (EDGE_BASE * restWave(t) + bulge * (body + ripple) * taper)
  );
}

function edgePoints(bulge: number, phase: number, samples: number): string {
  const pts: string[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    pts.push(
      `${((t * EDGE_VIEW_W)).toFixed(1)},${edgeY(t, bulge, phase).toFixed(2)}`,
    );
  }
  return pts.join(" L");
}

/**
 * The TOP strip: the band's own colour fills everything BELOW the curve, and
 * everything above it is transparent, so the white of the Hall of Fame shows
 * through wherever the liquid has pulled away. That is why there is no seam to
 * hide: the neighbour is not painted over, it is simply not covered.
 */
export function topEdgePath(bulge: number, phase: number, samples = 96): string {
  return `M0,${edgeY(0, bulge, phase).toFixed(2)} L${edgePoints(bulge, phase, samples)} L${EDGE_VIEW_W},${EDGE_VIEW_H} L0,${EDGE_VIEW_H} Z`;
}

/** The BOTTOM strip: the band's colour fills everything ABOVE the curve. */
export function bottomEdgePath(bulge: number, phase: number, samples = 96): string {
  return `M0,${edgeY(0, bulge, phase).toFixed(2)} L${edgePoints(bulge, phase, samples)} L${EDGE_VIEW_W},0 L0,0 Z`;
}

/**
 * The ripple's phase for an elapsed time and the current bulge. It advances
 * with the bulge, not with the clock alone, so the crests crawl while the
 * water is moving and all but stop when it settles: an edge that is flat but
 * still visibly phasing would be "reacting at rest" by another name.
 */
export function edgePhase(seconds: number, bulge: number): number {
  return seconds * 0.05 + (bulge / EDGE_AMP) * 0.35;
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
