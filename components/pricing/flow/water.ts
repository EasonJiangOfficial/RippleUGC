/**
 * THE TYPEFORM'S WATER — one move per Next, and the ground it lands on.
 *
 * Owner, 2026-09-04: *"Also have cool transition animations once you continue
 * to the next question. You could have big water droplets coming down, ripple
 * effects, or any wave effects ... It could change the background color to a
 * darker blue, a lighter blue, or white alongside a different animation
 * effect"* — and, on the first build: *"the animations right now look
 * amateur"*.
 *
 * ═══ ONE LANGUAGE, NOT FOUR ═══════════════════════════════════════════════
 * The first build played four different effects (drops, a wave sweep, a ring,
 * a calm) on a canvas BEHIND a stage whose colour crossfaded on its own clock
 * and whose old question was cut in one frame. Four gimmicks with three clocks
 * is what "amateur" names. There is now ONE move, and every part of the stage
 * is a beat of it:
 *
 *   1. A drop, in the NEXT ground's colour, falls onto the answer that was
 *      just chosen (the Next button when there is no chip).
 *   2. Where it lands, one ring expands until it covers the stage — and the
 *      ring IS the next ground. The colour change and the ripple are one
 *      event, so the colour can never arrive late or early.
 *   3. The outgoing question sinks a few pixels and dissolves under the
 *      ring's edge, in its OWN ink; the incoming one rises once the ring has
 *      passed, headline → hint → chips, on a short stagger. The step numeral,
 *      the counter and Back come in on the headline's beat.
 *   4. Three fainter crests trail the ring (the canvas), then the water is
 *      still. Back plays the same move in reverse: the ring drains into the
 *      button that was pressed and the drop lifts away.
 *
 * ⛔ THIS MODULE IS PURE AND HAS NO CANVAS OR DOM IN IT, deliberately: the
 * ground cycle, the geometry and the clock are the parts a test can assert
 * without a 2D context, which jsdom does not have. WaterTransition.tsx draws
 * the trailing crests; app/globals.css owns the ring, the drop and the
 * screens; EarningsFlow.tsx measures the origin and starts the run.
 */

/**
 * How many grounds the stage cycles through: the page's own Klein blue, then
 * the owner's *"darker blue, a lighter blue, or white"*.
 */
export const WATER_GROUNDS = 4;

/**
 * The reveal's ground: the MOUNT's own, declaring nothing. Klein blue on the
 * landing (`.landing-quiz` re-grounds `--loud` there), the display plate's navy
 * on /pricing/decide.
 */
export const WATER_GROUND_HOME = "home";

/**
 * Which ground the stage stands on at `step`.
 *
 * ⚠️ THE QUESTION SCREENS NAME ALL FOUR EXPLICITLY, and the earlier draft did
 * not — index 0 inherited whatever the mount was standing on. That was right on
 * the landing (Klein) and WRONG on /pricing/decide, where the mount is already
 * the navy that index 1 paints: measured on the real page, steps 0 and 1 came
 * back byte-identical (`rgb(2, 9, 58)` both times), so the first Next changed
 * the motion and nothing else. Naming index 0 costs one CSS block and makes
 * every advance a real change on both surfaces.
 *
 * ⛔ THE REVEAL IS THE ONE SCREEN THAT KEEPS THE MOUNT'S GROUND. It is where
 * the money is, and it is what keeps the plan cards, which render after the
 * form in the same section, on the ground the rest of the page hands them, and
 * what keeps /pricing/decide's results on the app's own plate. The ring still
 * plays INTO it (the ground under the figure arrives as water, like every
 * other ground), but nothing trails behind the figure once it is there.
 */
export function waterGroundFor(
  step: number,
  isReveal: boolean,
): number | typeof WATER_GROUND_HOME {
  return isReveal
    ? WATER_GROUND_HOME
    : ((step % WATER_GROUNDS) + WATER_GROUNDS) % WATER_GROUNDS;
}

/**
 * THE CLOCK, in units of `--duration-state` (200ms by default, 0 under
 * `prefers-reduced-motion`). ⚠️ app/globals.css MIRRORS THESE NUMBERS in its
 * keyframes and delays, because CSS cannot import them; the water test pins
 * the two against each other by name.
 *
 *   drop     the fall, ease-in (gravity)              0.0 → 0.8
 *   ring     the expansion, the water ease           0.8 → 4.0
 *   out      the outgoing screen sinks and dissolves 0.8 → 1.5 — it holds
 *            still under the falling drop and goes as the ring passes. On
 *            Back the ring drains from frame 0, so `out` starts at 0 there.
 *   in       the incoming headline rises            1.5 → 2.9, hint +0.4,
 *            chips +0.8 (the 60–90ms stagger at the default token)
 *   inBack   the same, on Back                      1.0 → 2.4 — the ring has
 *            drained past the question by 0.8 and the stage would otherwise
 *            sit empty for a beat (measured: nothing on it from ~250 to 300ms)
 *
 * ⚠️ `out` ENDS BEFORE `in` BEGINS, on purpose. The leaving screen is laid
 * over the incoming one's slot; two questions half-visible in the same place
 * is a crossfade, which is the thing this replaces.
 *
 * The whole move is `drop + ring` = 4 units = 800ms, under the 900ms cap, and
 * nothing in it is awaited: the incoming screen is in the DOM at frame 0.
 */
export const WATER_BEATS = {
  drop: 0.8,
  ring: 3.2,
  out: 0.7,
  in: 1.5,
  inBack: 1,
  stagger: 0.4,
} as const;

/** The run, in units of `--duration-state`: the drop and the ring, back to back. */
export const WATER_RUN_UNITS = WATER_BEATS.drop + WATER_BEATS.ring;

/**
 * The drop's diameter, in CSS pixels. It is the same element as the ring,
 * scaled down to this before it expands, so the landing and the expansion are
 * one transform on one layer.
 */
export const WATER_DROP_PX = 14;

/**
 * THE GEOMETRY OF ONE RING. `x`/`y` is where the drop lands, in the stage's own
 * coordinates; `w`/`h` is the stage. The radius reaches the FARTHEST corner
 * with a hair to spare, so the ring at scale 1 covers the whole plate whatever
 * the origin — which is what lets the ring BE the next ground and the old plate
 * be dropped underneath it with nothing to crossfade.
 */
export function waterRadius(x: number, y: number, w: number, h: number): number {
  return Math.hypot(Math.max(x, w - x), Math.max(y, h - y)) * 1.02;
}

/**
 * The drop's scale relative to the ring: what `transform: scale()` starts at.
 * Never 0 — a zero-scaled layer has no raster to expand from.
 */
export function waterDropScale(radius: number): number {
  return Math.max(0.002, WATER_DROP_PX / (2 * Math.max(1, radius)));
}

/**
 * The water ease, quick start and long settle: the JS twin of `--flow-ease`
 * (`cubic-bezier(0.16, 1, 0.3, 1)`) for the crests the canvas draws behind
 * the ring. A quartic-out is within a frame of that curve across the run.
 */
export function waterEase(t: number): number {
  const u = t < 0 ? 0 : t > 1 ? 1 : t;
  return 1 - Math.pow(1 - u, 4);
}

/**
 * ⛔ CAPPED AT 900ms. The transition decorates an arrival, it never gates one:
 * the incoming screen is already in the DOM and readable, and every layer is
 * painted BEHIND the form. A visitor clicking Next six times fast is never
 * waiting on this — the next click simply starts the next run.
 */
export const WATER_MAX_MS = 900;

/**
 * THE CEILING ON EVERY DROP OF WATER THAT IS NOT THE GROUND ITSELF, AND IT IS A
 * MEASURED NUMBER.
 *
 * The trailing crests and the ring's rim are painted in the GROUND'S OWN INK
 * over the question — so they lighten the two dark grounds and DARKEN the two
 * light ones. Assume the worst case, a crest crossing the text outright, and
 * this is the strongest wash under which every text rung still clears 4.5:1
 * on all four grounds:
 *
 *              text   muted   (--loud-link, a BORDER on a question screen)
 *   klein      7.82   4.87    4.13   (>= 3:1, the non-text floor)
 *   navy      13.85   7.90    5.05
 *   lightblue  9.69   5.10    5.85
 *   white     13.55   6.14    8.17
 *
 * At 0.20 the muted rung on Klein is 4.20 and at 0.24 it is 3.86, so this is
 * the ceiling, not a taste call. ⛔ Raising it means re-measuring all twelve —
 * and measuring the DARK wash on the light grounds, which an earlier draft of
 * this table got wrong by assuming every wash was white.
 *
 * ⚠️ IT APPLIES TO STROKES TOO. A crest is a thin line and the temptation is to
 * argue it cannot really be a text background — but "how thin does a line have
 * to be before it stops counting" is not a question with an answer, and one
 * ceiling for the whole canvas is a rule that can be checked.
 */
export const WATER_MAX_ALPHA = 0.13;

/** What the token falls back to when it cannot be read (no stylesheet, SSR). */
export const WATER_FALLBACK_STATE_MS = 200;

/**
 * Parse a CSS `<time>` into milliseconds.
 *
 * ⚠️ THE UNIT IS NOT OPTIONAL, AND THIS FUNCTION EXISTS BECAUSE ASSUMING IT WAS
 * SHIPPED A BROKEN TRANSITION. `--duration-state` is authored as `200ms`, but
 * `getComputedStyle().getPropertyValue()` hands back the SERIALISED computed
 * value, which Chromium gives as **`.2s`**. A bare `parseFloat` on that returns
 * `0.2`, the whole transition ran in 0.76ms, and every frame of it was already
 * past — measured on the real page at /pricing/decide, where a per-frame sample
 * of the canvas found 0 painted pixels across three seconds and the element's
 * `will-change` was set and cleared in the same tick.
 *
 * Returns `null` for anything it cannot read, so the caller falls back rather
 * than animating for zero milliseconds, which is the failure mode above.
 */
export function parseCssTimeMs(value: string): number | null {
  const v = value.trim().toLowerCase();
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+))(ms|s)$/.exec(v);
  if (!match) return null;
  const n = Number(match[1]);
  if (!Number.isFinite(n)) return null;
  return match[2] === "s" ? n * 1000 : n;
}

/**
 * How long one run lasts, given the computed `--duration-state`: the same
 * `drop + ring` the CSS plays, so the canvas's crests and the ring's colour
 * front share one clock and end in the same frame.
 *
 * ⚠️ ZERO IS A REAL ANSWER AND MUST NOT BE TREATED AS "UNREADABLE".
 * `prefers-reduced-motion` zeroes the token, and a caller that fell back to the
 * default there would animate for 800ms for exactly the visitor who asked for
 * none. Nothing reaches this under reduced motion (the run is never started),
 * but the function must still not lie.
 */
export function waterDurationMs(cssDurationState: string): number {
  const base = parseCssTimeMs(cssDurationState);
  const ms = base === null ? WATER_FALLBACK_STATE_MS : base;
  return Math.min(WATER_MAX_MS, ms * WATER_RUN_UNITS);
}
