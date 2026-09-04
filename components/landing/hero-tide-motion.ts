/**
 * THE TIDE GOING OUT — the hero → word-stack transition, as pure numbers.
 *
 * Owner, 2026-09-03, on the cut between the hero and the section below it:
 * *"no transition or flow"*, and he wants the page to feel premium. He chose
 * "tide out" over the alternative: the hero PINS, the water line drops from the
 * top of the frame like a tide going out, section two is revealed above the
 * line while the thumbnails keep rippling under the receding surface and the
 * copy sinks with it, and the last of the water drains down the seam. Later in
 * the page the blue floods back in (`WordStack` → `BrandRibbon`), so the water
 * LEAVES here and RETURNS there — one material, one story.
 *
 * Everything here is a pure function of scroll progress so the choreography is
 * testable without a DOM, a GL context or a scroll: `HeroRivers` reads scroll,
 * `WaterRiverCanvas` reads uniforms, and neither owns the timing.
 *
 * ═══ THE HAND-OFF IS THE HARD PART, AND IT IS GEOMETRY, NOT EASING ═══════
 *
 * Two adjacent sticky tracks ALWAYS show a frame-height slide between them:
 * the first stage unpins and scrolls away over a full viewport before the
 * second one is close enough to its own `top` to pin. On a boundary whose
 * whole point is that nothing changes, that slide is the entire defect.
 *
 * `BrandRibbon` solved the same problem at the word-stack → ribbon boundary
 * with a negative TOP margin (`SECTION_OVERLAP`) that pulls its track up over
 * the tail of the section above, so exactly one frame is ever pinned. This is
 * the same trick from the other side: `HERO_SECTION_OVERLAP` is a negative
 * BOTTOM margin on the hero's track, which pulls `WordStack` up by the same
 * amount — because the hero owns its own wrapper and does not own `WordStack`.
 *
 * The arithmetic, with the hero's stage `H` tall and pinned at `top: 0`:
 *
 *   hero track spans document [0, T]        hero unpins at scrollY = T - H
 *   WordStack track starts at   T + M       its top reaches the viewport top
 *                                           at scrollY = T + M, and its stage
 *                                           pins `nav` px of scroll earlier
 *
 * Setting `M = -H` puts the word stack's track top at the viewport top on the
 * exact pixel this frame lets go — so its own progress starts at 0 there and
 * none of its timeline is spent hidden, while its stage has ALREADY been
 * pinned for the last `--nav-height` of scroll. The husk then fades out over a
 * frame that is already pinned, already correct and already still.
 *
 * ⛔ AND `M = -H`, NOT `nav - H`, WHICH IS WHAT THIS SHIPPED AS FIRST. The
 * shorter overlap pins the word stack's STAGE on the right pixel but leaves
 * its TRACK starting `--nav-height` down the viewport, so the strip above it
 * fell through this section's transparent track to the white page body.
 * Measured at 375: the band behind the translucent nav flipped blue -> white
 * one pixel after the hand-off, which reads as the nav plate lightening. And
 * there is no "just give the hero track a blue ground" version of the fix —
 * this track paints ABOVE the word stack (see the `z-10` in `HeroRivers`), so
 * an opaque ground would hide the very frame it is handing over to.
 *
 * ⚠️ `max(100svh, 560px)`, NOT `100svh`. The hero keeps its short-viewport
 * floor, and the overlap has to be the stage's REAL height or the two frames
 * miss each other by however much the floor added.
 */

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Hermite ease, the same shape GLSL `smoothstep` gives. */
export function smoothstep01(v: number): number {
  const t = clamp01(v);
  return t * t * (3 - 2 * t);
}

/**
 * The hero's scroll track, in svh. 100 of it is the pinned stage itself, so
 * the visitor gets `HERO_TRACK_VH - HERO_STAGE_VH` = 120svh of PINNED scroll:
 * 20svh of the hero exactly as it shipped, then 100svh of tide.
 */
export const HERO_TRACK_VH = 220;
/** The pinned frame. One viewport, `top: 0`, so the wall still runs under the
 *  transparent nav exactly as it does today. */
export const HERO_STAGE_VH = 100;
/** The short-viewport floor the hero shipped with (`min-h-[560px]`). */
export const HERO_STAGE_MIN_PX = 560;
/** Scroll spent pinned, in svh. */
export const HERO_PINNED_VH = HERO_TRACK_VH - HERO_STAGE_VH;
/** Of that, the scroll the tide itself runs over (the owner's "roughly the
 *  last 100svh"). */
export const HERO_TIDE_VH = 100;

/** CSS for the stage's height, and for the track's — both need the same floor. */
export const HERO_STAGE_HEIGHT = `max(${HERO_STAGE_VH}svh, ${HERO_STAGE_MIN_PX}px)`;
export const HERO_TRACK_HEIGHT = `max(${HERO_TRACK_VH}svh, ${
  (HERO_STAGE_MIN_PX * HERO_TRACK_VH) / HERO_STAGE_VH
}px)`;

/**
 * ⛔ THE NEGATIVE BOTTOM MARGIN THAT MAKES THE HAND-OFF INVISIBLE. See the
 * arithmetic in the header. Delete it and the word-stack frame arrives a full
 * viewport late, sliding up from the bottom over a hero that has already
 * finished draining — which is the "no transition" the owner complained about,
 * moved one section down.
 */
export const HERO_SECTION_OVERLAP = `calc(-1 * ${HERO_STAGE_HEIGHT})`;

/**
 * Where in the PINNED range the tide starts, as a fraction. The hero holds
 * still for the first 20svh so the visitor reads it as the hero before it
 * starts behaving like a surface.
 */
export const HERO_TIDE_START = (HERO_PINNED_VH - HERO_TIDE_VH) / HERO_PINNED_VH;

/** Raw track progress (0..1) → the 0..1 the tide runs on. */
export function tideProgress(p: number): number {
  return clamp01((p - HERO_TIDE_START) / (1 - HERO_TIDE_START));
}

/**
 * Where the water line has finished falling and only the drain is left.
 * Owner's brief: *"the final ~10% of the tide"*.
 */
export const HERO_DRAIN_START = 0.9;

/**
 * The surface's own descent, 0 (above the frame) → 1 (below it), finished by
 * `HERO_DRAIN_START` so the last tenth is drain and nothing else.
 */
export function waterlineFraction(tide: number): number {
  return smoothstep01(tide / HERO_DRAIN_START);
}

/**
 * Slack above and below the frame, in css px, so the wobbling line and its
 * foam are fully off-frame at tide 0 and tide 1.
 *
 * ⛔ IT IS NOT DECORATION. `flood-contract.ts` records what happens without it,
 * at the other water boundary: *"also why is there already a corner poking
 * out"* — a surface that sits a few px inside the frame at rest is visible for
 * viewports of scrolling before the effect it belongs to begins.
 *
 * It covers the shader's ±9px of wave, its 9px of foam AND the tint feather
 * below, because the DOM clip box is inset by this much at both ends: at rest
 * the whole soft edge has to be off-frame, or the hero opens with its top
 * 30-odd pixels quietly faded.
 */
export const HERO_WAVE_MARGIN = 56;

/**
 * How far the DOM tint (the blue film and the four scrims) FEATHERS in below
 * the clip edge, in css px.
 *
 * ⛔ IT IS WHAT MAKES A STRAIGHT CLIP SURVIVE A WAVY SURFACE. Those layers sit
 * above the GL canvas and can only be clipped by a horizontal edge, so they
 * stop at the line's mean while the water stops at the line — leaving up to
 * ±9px where one is tinted and the other is not. A hard edge turns that into
 * scallops marching along the surface. A soft one spreads it over 34px, where
 * a 9px disagreement is a fraction of a step nobody can see — and a tint that
 * ramps in with depth is what shallow water does anyway.
 */
export const HERO_TINT_FEATHER = 34;

/** The line's y in stage css px. Below `-HERO_WAVE_MARGIN` and above
 *  `height + HERO_WAVE_MARGIN` nothing of the surface is on screen. */
export function waterlineY(tide: number, height: number): number {
  return (
    -HERO_WAVE_MARGIN +
    waterlineFraction(tide) * (height + 2 * HERO_WAVE_MARGIN)
  );
}

/**
 * The trickle down the seam: nothing, then the last of the water, then dry.
 *
 * ⚠️ IT IS DRY WELL BEFORE THE HAND-OFF, AND THAT MARGIN IS THE POINT. The
 * first version faded to nothing at tide 1.0, which is the exact scroll
 * position the word-stack frame pins on — and because the tide runs through a
 * spring, "tide 1.0" arrives a few frames after the scroll that asks for it.
 * Measured: at 20px before the unpin the trickle was still at 74% and then
 * vanished, a thin bright line popping off the word stack's first frame.
 * Ending at 0.975 leaves the spring room to catch up on nothing.
 */
export function drainStrength(tide: number): number {
  const rise = smoothstep01((tide - 0.87) / 0.05);
  const fall = 1 - smoothstep01((tide - 0.93) / 0.045);
  return rise * fall;
}

/** Past this the frame is section two's and nothing of the water is drawn. */
export const HERO_DRAIN_END = 0.975;

/**
 * The copy sinks WITH the surface rather than being wiped by it: it rides down
 * a third of the frame and is gone well before the drain, so the last tenth is
 * water and panels only.
 */
export function copySinkY(tide: number, height: number): number {
  return smoothstep01(tide / 0.7) * height * 0.34;
}

export function copyOpacity(tide: number): number {
  return 1 - smoothstep01((tide - 0.1) / 0.42);
}

/**
 * ═══ THE HUSK, AFTER THE HAND-OFF ════════════════════════════════════════
 *
 * `u` is 0 the frame the hero unpins and 1 when its track has left the
 * viewport. By `u = 0` the word-stack frame is already pinned and already
 * showing the same picture, so the hero's replica has nothing left to say —
 * it crossfades to it over a sliver of scroll (a crossfade between two
 * identical images, i.e. invisible) and then gets out of the way so section
 * two scrubs in the open instead of behind an opaque copy of itself.
 *
 * ⚠️ AND IT COUNTER-TRANSLATES WHILE IT FADES. The husk is sliding up at
 * scroll speed; the frame underneath is pinned and still. Without the
 * counter-translate the two disagree by however far the husk has slid, which
 * on the stacked layout — where the white panel is a BAND and not a column —
 * is a white edge visibly sliding against itself.
 */
export const HERO_HANDOFF_FADE = 0.01;

export function handoffOpacity(unpin: number): number {
  return 1 - clamp01(unpin / HERO_HANDOFF_FADE);
}

/**
 * ⛔ SECTION TWO'S OPENING FRAME, AND THESE TWO VALUES ARE A CONTRACT.
 *
 * The hero's last frame paints the word stack's first one so the hand-off has
 * nothing to see. `WordStack.tsx` declares the same pair as `PAPER` and
 * `PANEL`; `app/__tests__/landing-hero-rivers.test.tsx` reads that file and
 * fails if they ever drift, because a drift of one digit is a band across the
 * boundary and nothing else on the page would go red.
 *
 * ⛔ NOT `bg-white` / `bg-blue-600`: `__tests__/design/no-hardcoded-palette.ts`
 * bans both families, which is why these are style values and not classes.
 */
export const HERO_HANDOFF_PAPER = "#FFFFFF";
export const HERO_HANDOFF_PANEL = "var(--landing-blue)";

/**
 * Reduced motion gets a plain crossfade, and a much shorter track: there is no
 * choreography to spend 120svh of scroll on, and parking a still hero for two
 * viewports reads as a broken page rather than as a calm one.
 */
export const HERO_TRACK_VH_REDUCED = 130;
export const HERO_TRACK_HEIGHT_REDUCED = `max(${HERO_TRACK_VH_REDUCED}svh, ${
  (HERO_STAGE_MIN_PX * HERO_TRACK_VH_REDUCED) / HERO_STAGE_VH
}px)`;

/** The white panel of section two's opening frame, in stage css px. */
export interface HeroPaperRect {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}
