/**
 * THE TYPEFORM'S WATER — which effect plays on which Next, and which ground
 * the stage is standing on when it lands.
 *
 * Owner, 2026-09-04: *"For this typeform can you get rid of these weird graphs?
 * Also have cool transition animations once you continue to the next question.
 * You could have big water droplets coming down, ripple effects, or any wave
 * effects. Be creative with it. When you hit Next it should show a cool effect.
 * It could change the background color to a darker blue, a lighter blue, or
 * white alongside a different animation effect"*.
 *
 * ⚠️ IT IS THE PAGE'S OWN STORY, NOT A NEW ONE. DESIGN.md § The water story
 * puts pricing at the FLOOR of the descent, and rules that *"every transition
 * is a water motion (flood, ripple, calm), never a fade or a slide"*. So the
 * four effects are the four water motions the page already uses higher up: the
 * drop that starts a ripple, the flood crest (the very same `floodEdgePath` the
 * word stack sweeps), a ripple ring, and the calm.
 *
 * ⛔ THIS MODULE IS PURE AND HAS NO CANVAS IN IT, deliberately: the choice of
 * effect and of ground is the part a test can assert without a 2D context,
 * which jsdom does not have. WaterTransition.tsx draws; this decides.
 */

/**
 * The four motions, in the order they are met. Each one is a different SHAPE of
 * water, not the same shape at four speeds — a transition the visitor has seen
 * three times is decoration, and four that differ is a sequence.
 *
 *   droplets  a few big drops fall and land as expanding rings.
 *   sweep     the flood crest crosses the stage (`floodEdgePath`).
 *   ring      one ripple, from the Next button the visitor just pressed.
 *   calm      the rings that are already there settle and go.
 */
export const WATER_EFFECTS = ["droplets", "sweep", "ring", "calm"] as const;
export type WaterEffect = (typeof WATER_EFFECTS)[number];

/**
 * Which effect plays when the visitor ARRIVES at `step`.
 *
 * ⚠️ KEYED ON THE DESTINATION, NOT ON A COUNTER, so Back replays the effect
 * that belongs to the screen you land on rather than the next one in a
 * sequence. A counter would make the same screen arrive differently every time
 * and would drift out of step with the ground below, which is keyed the same
 * way. Step 0 is the resting state and never plays anything (nobody pressed
 * Next to get there); the modulo is written to stay correct for it anyway.
 */
export function waterEffectFor(step: number): WaterEffect {
  const n = WATER_EFFECTS.length;
  return WATER_EFFECTS[(((step - 1) % n) + n) % n];
}

/**
 * How many grounds the stage cycles through. Four, matching the effects, so a
 * step's colour and its motion arrive together.
 */
export const WATER_GROUNDS = 4;

/**
 * The reveal's ground: the MOUNT's own, declaring nothing. Klein blue on the
 * landing (`.landing-quiz` re-grounds `--loud` there), the display plate's navy
 * on /pricing/decide.
 */
export const WATER_GROUND_HOME = "home";

/**
 * Which ground the stage stands on at `step`. The four the owner named:
 * *"a darker blue, a lighter blue, or white"*, plus the page's own Klein blue
 * at index 0.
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
 * the money is, and app/globals.css already refuses to slide it for the same
 * reason: a figure must not be mid-anything while somebody reads it, and that
 * includes the plate under it. It is also what keeps the plan cards, which
 * render after the form in the same section, on the ground the rest of the page
 * hands them, and what keeps /pricing/decide's results on the app's own plate.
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
 * The transition's length, derived from the same `--duration-state` token every
 * CSS rule in the flow block is written against, so reduced motion and any
 * future retiming move all of it at once.
 *
 * ⛔ CAPPED AT 900ms. The transition decorates an arrival, it never gates one:
 * the incoming screen is already in the DOM and readable, and the canvas is
 * painted BEHIND the form. A visitor clicking Next six times fast is never
 * waiting on this.
 */
export const WATER_MAX_MS = 900;

/**
 * THE CEILING ON EVERY DROP OF WATER, AND IT IS A MEASURED NUMBER.
 *
 * The water is painted in the GROUND'S OWN INK, behind the question — so it
 * lightens the two dark grounds and DARKENS the two light ones. Assume the
 * worst case, the wave covering the text outright, and this is the strongest
 * wash under which every text rung still clears 4.5:1 on all four grounds:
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
 * ⚠️ IT APPLIES TO STROKES TOO, not only to the wave's fill. A ripple ring is a
 * thin line and the temptation is to argue it cannot really be a text
 * background — but "how thin does a line have to be before it stops counting"
 * is not a question with an answer, and one ceiling for the whole canvas is a
 * rule that can be checked.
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
 * How long one water run lasts, given the computed `--duration-state`.
 *
 * ⚠️ ZERO IS A REAL ANSWER AND MUST NOT BE TREATED AS "UNREADABLE".
 * `prefers-reduced-motion` zeroes the token, and a caller that fell back to the
 * default there would animate for 760ms for exactly the visitor who asked for
 * none. WaterTransition.tsx never reaches this in that case (it branches on the
 * media query and draws one frame), but the function must still not lie.
 */
export function waterDurationMs(cssDurationState: string): number {
  const base = parseCssTimeMs(cssDurationState);
  const ms = base === null ? WATER_FALLBACK_STATE_MS : base;
  return Math.min(WATER_MAX_MS, ms * 3.8);
}
