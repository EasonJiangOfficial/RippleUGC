"use client";

/**
 * The landing hero: rivers of scraped reel thumbnails running under a blue
 * film of water, with the copy in the bottom-left corner — and then the tide
 * going out.
 *
 * TWO LAYERS OF THE SAME THING. The DOM layer (`next/image`, CSS marquee) is
 * what ships to the server render, to a visitor without WebGL2, and to anyone
 * who asked for reduced motion. `WaterRiverCanvas` re-draws exactly those rows
 * on the GPU so the pointer can refract them, and only then does the DOM layer
 * fade out — it keeps its images, which is where the GL textures come from, so
 * the second layer costs no extra bytes.
 *
 * The blue and the copy scrim are DOM layers ABOVE both, so the contrast under
 * the heading is identical whether or not the GL layer ever booted.
 *
 * ═══ AND IT IS A PINNED FRAME NOW, NOT A SECTION ═════════════════════════
 *
 * Owner, 2026-09-03, on the cut into the section below: *"no transition or
 * flow"*, and he picked "tide out" from the two proposals. So the hero pins
 * over a 220svh track: 20svh of the hero exactly as it shipped, then 100svh in
 * which the water line drops from the top of the frame like a tide going out.
 * Above the line the frame shows the word stack's opening state EXACTLY as the
 * word stack renders it; below it the thumbnails keep rippling under the
 * receding surface and the copy sinks with it; the last of it drains down the
 * seam. Later in the page the blue floods back in — the water leaves here and
 * returns there, one material.
 *
 * The scroll maths, the hand-off overlap and every curve live in
 * `hero-tide-motion.ts`, which is pure and tested. This file is the layers.
 *
 * ⛔ FOUR THINGS HAVE TO STAY TRUE OR THE HAND-OFF IS VISIBLE:
 *   1. The stage is `top: 0` and exactly `HERO_STAGE_HEIGHT` tall, and the
 *      track carries `HERO_SECTION_OVERLAP` as a negative BOTTOM margin. That
 *      pair is what pins the word stack's frame on the same pixel this one
 *      lets go of. See the header of `hero-tide-motion.ts`.
 *   2. The track sits ABOVE the word stack in z. The overlap pulls the word
 *      stack's track up under this one, and the later sibling would otherwise
 *      paint over the tide. `WordStack` is `z-0` and says so.
 *   3. The replica below is the word stack's opening frame and nothing else —
 *      no vignette, no rounding, no easing "into" it.
 *   4. The GL layer reads the replica's MEASURED rect, so the shader cannot
 *      disagree with the DOM about where the seam is.
 */

import Image from "next/image";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  motion,
  useMotionValue,
  useMotionValueEvent,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
  type MotionValue,
} from "framer-motion";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import {
  MOBILE_ROW_COUNT,
  RIVER_DIR,
  RIVER_ROWS,
  TILE_TEX_H,
  TILE_TEX_W,
  allRowFiles,
} from "./hero-rivers-data";
import {
  HERO_HANDOFF_PANEL,
  HERO_HANDOFF_PAPER,
  HERO_STAGE_HEIGHT,
  HERO_SECTION_OVERLAP,
  HERO_TINT_FEATHER,
  HERO_TRACK_HEIGHT,
  HERO_TRACK_HEIGHT_REDUCED,
  HERO_WAVE_MARGIN,
  copyOpacity,
  copySinkY,
  handoffOpacity,
  smoothstep01,
  tideProgress,
  waterlineY,
  type HeroPaperRect,
} from "./hero-tide-motion";

const WaterRiverCanvas = dynamic(() => import("./WaterRiverCanvas"), {
  ssr: false,
});

/** Remounts allowed after a lost WebGL context, and the (growing) pause
 *  before each one. */
const GL_REMOUNT_CAP = 3;
const GL_REMOUNT_DELAY_MS = 1500;

/**
 * A group of DOM layers clipped to BELOW the water line, using nothing but
 * transforms.
 *
 * ⛔ NOT `clip-path`, AND NOT A HEIGHT. Both are paint on every scroll frame,
 * on a layer the size of the viewport, next to a shader that is already asking
 * for the GPU. The trick is two nested boxes: the outer one is translated DOWN
 * to the line and clips with `overflow: hidden`, the inner one is translated
 * UP by the same amount so its contents do not move at all. Net effect, a
 * moving window over a still picture — two composited transforms and no paint.
 *
 * The window is inset by `HERO_WAVE_MARGIN` at both ends so its hard edge sits
 * well clear of the surface, and a static mask feathers the tint in over
 * `HERO_TINT_FEATHER` below the line. See `HERO_TINT_FEATHER` for why a hard
 * edge here would scallop against the shader's wavy one.
 */
function TideClip({
  line,
  decorative = true,
  children,
}: {
  line: MotionValue<number>;
  /**
   * ⛔ FALSE FOR THE GROUP HOLDING THE COPY. The heading is the page's one
   * `<h1>` and the section's `aria-labelledby` target; wrapping it in an
   * `aria-hidden` box takes it out of the accessibility tree and off every
   * screen reader's heading list, for a purely visual clip. The suite asserts
   * the heading role for exactly this reason.
   */
  decorative?: boolean;
  children: React.ReactNode;
}) {
  const back = useTransform(line, (v) => -v);
  /**
   * ⛔ THE RAMP STARTS AT THE LINE, NOT AT THE BOX'S EDGE. The clip box is
   * inset by `HERO_WAVE_MARGIN` so its hard edge sits clear of the surface, so
   * the water line is `HERO_WAVE_MARGIN` DOWN in box-local coordinates — and a
   * ramp measured from 0 puts the dark scrims at ~60% strength by the time
   * they reach the line. Measured at tide 0.5: a 90px grey smear bleeding down
   * out of the white panel, which read as the panel melting rather than as
   * water lying on top of it. From here the tint is nothing above the line and
   * feathers in over `HERO_TINT_FEATHER` below it, which is also what shallow
   * water does.
   */
  const fade = `linear-gradient(to bottom, transparent ${HERO_WAVE_MARGIN}px, #000 ${
    HERO_WAVE_MARGIN + HERO_TINT_FEATHER
  }px)`;
  return (
    <motion.div
      aria-hidden={decorative ? "true" : undefined}
      className="pointer-events-none absolute inset-x-0 overflow-hidden"
      style={{
        top: -HERO_WAVE_MARGIN,
        bottom: -HERO_WAVE_MARGIN,
        y: line,
        maskImage: fade,
        WebkitMaskImage: fade,
      }}
    >
      <motion.div
        className="absolute inset-x-0"
        style={{ top: HERO_WAVE_MARGIN, bottom: HERO_WAVE_MARGIN, y: back }}
      >
        {children}
      </motion.div>
    </motion.div>
  );
}

export function HeroRivers() {
  const t = useEditorT("landing");
  // `useReducedMotion` is null on the server and the real answer on the
  // client's FIRST render, so a reduced-motion visitor hydrated with
  // `animationPlayState`/`animationDelay` that differed from the markup
  // (measured: a hydration mismatch on every reduced-motion capture). Gate it
  // behind mount so the first client render matches the server exactly; the
  // reduced state applies one frame later.
  const prefersReduced = useReducedMotion() ?? false;
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const reduced = mounted && prefersReduced;
  const [glReady, setGlReady] = useState(false);
  const rows = useMemo(() => allRowFiles(), []);

  // ── The tide, off the scroll ──────────────────────────────────
  const trackRef = useRef<HTMLElement | null>(null);
  const { scrollYProgress } = useScroll({
    target: trackRef,
    offset: ["start start", "end end"],
  });
  /**
   * ⚠️ ONE SPRING, ON THE RAW TRACK PROGRESS. Lenis delivers scroll in its own
   * eased steps and a scrubbed surface reads every one of them as a stutter,
   * so the progress is smoothed once here — and only here. A second filter
   * further down would add lag the visitor reads as the page being slow.
   *
   * It is still a pure function of scroll position, so the whole tide is
   * REVERSIBLE: scrolling back up runs it backwards with nothing latched.
   */
  const smoothed = useSpring(scrollYProgress, {
    stiffness: 260,
    damping: 44,
    mass: 0.35,
    restDelta: 0.0004,
  });
  const still = useMotionValue(0);
  const tide = useTransform(reduced ? still : smoothed, tideProgress);

  /**
   * The husk's own progress: 0 the frame the hero unpins, 1 when its track has
   * left the viewport. RAW, never sprung — the whole point is that it agrees
   * with the word stack's real frame to the pixel, and a spring is a
   * disagreement by definition.
   */
  const { scrollYProgress: unpin } = useScroll({
    target: trackRef,
    offset: ["end end", "end start"],
  });

  // ── The stage, and the replica inside it ──────────────────────
  const stageRef = useRef<HTMLDivElement | null>(null);
  const paperRef = useRef<HTMLDivElement | null>(null);
  const [stageH, setStageH] = useState(0);
  /**
   * ⚠️ `offsetLeft`/`offsetTop`, NOT `getBoundingClientRect()`. The replica is
   * counter-translated during the hand-off, and a bounding rect would fold
   * that transform into the measurement and hand the shader a seam that walks
   * as the husk slides. Offsets are layout, and layout does not move here.
   */
  const paperRect = useRef<HeroPaperRect | null>(null);
  const getPaperRect = useCallback(() => paperRect.current, []);
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () => {
      setStageH(stage.clientHeight);
      const el = paperRef.current;
      paperRect.current = el
        ? {
            x0: el.offsetLeft,
            y0: el.offsetTop,
            x1: el.offsetLeft + el.offsetWidth,
            y1: el.offsetTop + el.offsetHeight,
          }
        : null;
    };
    measure();
    // A `ResizeObserver` and not a `resize` listener: the stage is `100svh`,
    // and on mobile Safari `svh` changes when the URL bar retracts WITHOUT
    // firing `resize`. Same reasoning as the word stack's own stage.
    const ro = new ResizeObserver(measure);
    ro.observe(stage);
    return () => ro.disconnect();
  }, []);

  const line = useTransform(tide, (v) => waterlineY(v, stageH || 1));
  const copyY = useTransform(tide, (v) => copySinkY(v, stageH || 1));
  const copyFade = useTransform(tide, copyOpacity);
  /** Reduced motion: no water, just a crossfade from the hero to the frame. */
  const heroFade = useTransform(reduced ? smoothed : still, (v) =>
    reduced ? 1 - smoothstep01(v / 0.35) : 1,
  );
  /**
   * The husk fades to the real frame underneath it over a sliver of the slide.
   *
   * ⛔ NO TRANSFORM ON THE REPLICA, AND THAT IS A MEASUREMENT. It used to also
   * counter-translate (`y: unpin * stageH`) to stay glued to the viewport while
   * it faded. But a transform — even `translateY(0px)`, which is what it writes
   * for the whole pinned phase — promotes the subtree to its own composited
   * layer, and Chromium's `backdrop-filter` cannot sample through one. The
   * fixed nav is `bg-white/80 backdrop-blur-xl`, so over the replica its plate
   * came out FLAT `204,213,237` (white/80 over pure `--landing-blue`, exactly)
   * while over the word stack's untransformed panel the blur pulled the white
   * band up under it and graded to `244,245,246` by y=56. A 36/255 step in the
   * nav plate, on the one boundary that is supposed to have none.
   *
   * Without the transform the replica is an ordinary painted layer, the blur
   * treats it exactly as it treats the panel it is standing in for, and the
   * fade is short enough that the few px the husk slides during it never
   * separate visibly.
   */
  const handoffFade = useTransform(unpin, handoffOpacity);

  /**
   * Once the tide is out, the frame is section two's and the hero must stop
   * eating its pointer events — the canvas is still there, transparent, on top
   * of a live section. One state flip at the threshold, not a re-render per
   * frame: React bails out on an unchanged boolean.
   */
  const [tideOut, setTideOut] = useState(false);
  useMotionValueEvent(tide, "change", (v) => setTideOut(v > 0.995));

  // One wrapper <div> per tile of the FIRST strip; the GL layer reads their
  // <img> children as its textures.
  const tileRefs = useRef<(HTMLDivElement | null)[][]>(rows.map(() => []));

  const getRowImages = useCallback(
    () =>
      tileRefs.current.map((row) =>
        row.map((el) => el?.querySelector("img") ?? null),
      ),
    [],
  );
  const onReady = useCallback(() => setGlReady(true), []);
  // A lost GPU context: show the DOM rivers again and remount the canvas under
  // a new key so it rebuilds its context and textures from scratch — after a
  // pause, and at most a few times. Right after a loss the browser can hand
  // out contexts that are born lost; remounting instantly on each one looped
  // forever (measured: hundreds of lost/remount pairs in 3s). Past the cap the
  // DOM rivers simply stay, which is the same picture as "no WebGL".
  const [canvasKey, setCanvasKey] = useState(0);
  const lossCount = useRef(0);
  const onLost = useCallback(() => {
    setGlReady(false);
    lossCount.current += 1;
    if (lossCount.current > GL_REMOUNT_CAP) return;
    window.setTimeout(
      () => setCanvasKey((k) => k + 1),
      GL_REMOUNT_DELAY_MS * lossCount.current,
    );
  }, []);

  return (
    <section
      ref={trackRef}
      /* ⛔ `z-10`, AND IT IS LOAD-BEARING. `HERO_SECTION_OVERLAP` pulls the
         word stack's track up underneath this one; without a z above it the
         later sibling paints straight over the tide. */
      className="relative isolate z-10 w-full"
      style={{
        height: reduced ? HERO_TRACK_HEIGHT_REDUCED : HERO_TRACK_HEIGHT,
        marginBottom: HERO_SECTION_OVERLAP,
      }}
      aria-labelledby="hero-heading"
    >
      <div
        ref={stageRef}
        className="sticky top-0 w-full overflow-hidden"
        style={{ height: HERO_STAGE_HEIGHT }}
      >
        {/* ── SECTION TWO'S OPENING FRAME, AT THE BACK ─────────────
               White panel left, `--landing-blue` right, seam at the same x,
               and NOTHING ELSE. This is what the tide uncovers and what the
               word stack's own pinned frame replaces without a visible
               change. It is also what a visitor with no WebGL2 sees above the
               line, which is why the shader reads its measured rect rather
               than deriving a seam of its own.

               Below `md` the word stack stacks its panels — white band on
               top, blue underneath — so this does too, at the same 40svh and
               from the same `--nav-height`. */}
        <motion.div
          aria-hidden="true"
          className="absolute inset-0"
          style={{ opacity: handoffFade }}
        >
          <div
            className="absolute inset-0"
            style={{ background: HERO_HANDOFF_PANEL }}
          />
          <div
            ref={paperRef}
            className="absolute start-0 h-[40svh] w-full md:bottom-0 md:h-auto md:w-1/2"
            style={{
              top: "var(--nav-height)",
              background: HERO_HANDOFF_PAPER,
            }}
          />
        </motion.div>

        {/* ── THE HERO ITSELF ─────────────────────────────────────
               Everything from here down is clipped to below the water line,
               so the tide uncovers the frame above rather than fading the
               hero out over it. Under reduced motion the clip never moves and
               `heroFade` crossfades the whole group instead. */}
        <motion.div className="absolute inset-0" style={{ opacity: heroFade }}>
          {/* The rivers, in the DOM. */}
          <TideClip line={line}>
            <div className="absolute inset-0 bg-[#020a1a]" />
            <div
              className="absolute inset-0 flex flex-col gap-[6px] transition-opacity duration-700 sm:gap-[10px]"
              style={{ opacity: glReady ? 0 : 1 }}
            >
              {rows.map((files, r) => {
                const cfg = RIVER_ROWS[r];
                const hiddenOnMobile = r >= MOBILE_ROW_COUNT;
                return (
                  <div
                    key={r}
                    className={`relative min-h-0 flex-1 overflow-hidden ${
                      hiddenOnMobile ? "hidden sm:block" : ""
                    }`}
                  >
                    <div
                      className="absolute inset-y-0 start-0 flex w-max will-change-transform"
                      style={{
                        animationName:
                          cfg.dir === -1
                            ? "hero-river-left"
                            : "hero-river-right",
                        animationDuration: `${cfg.durationSec}s`,
                        animationTimingFunction: "linear",
                        animationIterationCount: "infinite",
                        animationDelay: `-${cfg.phase * cfg.durationSec}s`,
                        // Reduced motion: the rivers hold a still, offset frame.
                        animationPlayState: reduced ? "paused" : "running",
                      }}
                    >
                      {[0, 1].map((copy) =>
                        files.map((file, k) => (
                          <div
                            key={`${copy}-${k}`}
                            ref={
                              copy === 0
                                ? (el) => {
                                    tileRefs.current[r][k] = el;
                                  }
                                : undefined
                            }
                            className="relative h-full shrink-0 overflow-hidden"
                            style={{
                              aspectRatio: `${TILE_TEX_W} / ${TILE_TEX_H}`,
                            }}
                          >
                            <Image
                              src={`${RIVER_DIR}/${file}`}
                              alt=""
                              fill
                              sizes="(max-width: 640px) 30vw, 14vw"
                              // ⚠️ EVERY TILE IS EAGER, AND `loading="lazy"`
                              // HERE IS A BUG, NOT A SAVING. The strip is ~2x
                              // the viewport wide, so most tiles start
                              // off-screen HORIZONTALLY: lazy never loads
                              // them, the marquee scrolls blanks in, and the
                              // GL layer — which bakes its textures from these
                              // very elements — waits forever for images that
                              // will never arrive. Measured: 134 of 160
                              // complete after 12s, water layer permanently
                              // dark.
                              //
                              // It costs nothing anyway. 160 tiles are 30
                              // DISTINCT srcs, so the browser makes 30
                              // requests (~1MB) either way. Only row 1 of
                              // strip 1 takes fetchpriority high, which is the
                              // part that is genuinely LCP.
                              priority={r === 0 && copy === 0}
                              loading="eager"
                              decoding="async"
                              draggable={false}
                              className="object-cover"
                            />
                          </div>
                        )),
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </TideClip>

          {/* ── The same rivers, refracted ───────────────────────
                 ⛔ NOT INSIDE A `TideClip`. The shader owns the water line
                 itself: above it this canvas paints the replica's rect in the
                 replica's colours, below it the rivers — which is what buys
                 the refraction, the darkening and the foam AT the line, none
                 of which a CSS clip could give. */}
          {!reduced && (
            <div
              className="absolute inset-0 transition-opacity duration-700"
              /**
               * ⛔ IT GOES DARK THE MOMENT THE TIDE IS OUT, AND NOT ONLY TO
               * SAVE THE GPU. Past `tideOut` this canvas is drawing nothing
               * but the two flat panels — the same picture the DOM replica
               * underneath it is already painting — but it is drawing them on
               * a COMPOSITED CANVAS LAYER, and the fixed nav's
               * `backdrop-blur-xl` samples one of those differently from plain
               * DOM. Measured at 375 across the hand-off: with the canvas
               * still up, the nav plate read a flat `204,213,237` (white/80
               * over pure `--landing-blue`); one frame later, over the word
               * stack's DOM panels, the blur pulled the white band up under it
               * and graded to `244,245,246`. Same geometry — the white starts
               * on the same row in both — but a 36/255 step inside the nav.
               * Handing the last frames to the DOM replica removes it,
               * because then both sides of the hand-off ARE plain DOM.
               */
              style={{
                opacity: glReady && !tideOut ? 1 : 0,
                pointerEvents: tideOut ? "none" : "auto",
              }}
            >
              <WaterRiverCanvas
                key={canvasKey}
                getRowImages={getRowImages}
                onReady={onReady}
                onLost={onLost}
                reducedMotion={reduced}
                tide={tide}
                getPaperRect={getPaperRect}
              />
            </div>
          )}

          {/* ── The tints, and the copy ──────────────────────────
                 One clipped group above the canvas, because every one of
                 these has to be a DOM layer: contrast under the heading must
                 be identical whether or not GL booted. */}
          <TideClip line={line}>
            {/* The blue. Recolours every tile to the brand hue without
                flattening its luminance, so the wall still reads as video. */}
            <div
              className="pointer-events-none absolute inset-0 bg-[#0a66ed]"
              style={{ mixBlendMode: "color", opacity: 0.72 }}
            />
            {/* Depth: darker at the surface and at the floor, open in the
                middle. */}
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  "linear-gradient(180deg, rgba(2,9,24,0.58) 0%, rgba(3,18,48,0.18) 34%, rgba(2,9,24,0.44) 100%)",
              }}
            />
            {/* The nav band. The landing nav is fixed and floats ON this
                section, so its links need a floor of their own: a bright
                thumbnail drifting under "For Editors" took it to about 3:1
                without this. Short and local, so it costs the wall nothing. */}
            <div
              className="pointer-events-none absolute inset-x-0 top-0 h-28"
              style={{
                background:
                  "linear-gradient(to bottom, rgba(2,8,22,0.78) 0%, rgba(2,8,22,0.34) 48%, rgba(2,8,22,0) 100%)",
              }}
            />
            {/* The copy scrim: two crossed gradients, so the bottom-left
                corner is near-opaque ink no matter which thumbnail drifts
                under it. */}
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  "linear-gradient(to top, rgba(2,8,22,0.94) 0%, rgba(2,8,22,0.82) 20%, rgba(2,8,22,0.44) 40%, rgba(2,8,22,0) 62%)",
              }}
            />
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  "linear-gradient(to right, rgba(2,8,22,0.89) 0%, rgba(2,8,22,0.64) 28%, rgba(2,8,22,0.18) 50%, rgba(2,8,22,0) 68%)",
              }}
            />
          </TideClip>

          {/* ── The copy, bottom-left ────────────────────────────
                 It SINKS with the surface rather than being wiped by it:
                 riding down with the falling line and fading as it submerges
                 is the difference between the water taking the page apart and
                 the page dissolving underneath it. Clipped by the same line,
                 so whatever is left of it goes under. */}
          <TideClip line={line} decorative={false}>
            <motion.div
              className="pointer-events-none absolute inset-x-0 bottom-0 z-10 px-5 pb-[max(2.5rem,env(safe-area-inset-bottom))] sm:px-10 md:px-14 md:pb-16"
              style={{ y: copyY, opacity: copyFade }}
            >
              {/* Pinned to the LEFT gutter, never centred: in a centred
                  max-width box the copy drifted toward the middle on wide
                  screens (owner, 2026-09-03: "if I extend the screen size on
                  the hero the heading and paragraph text dont get placed left
                  enough it looks weird"). */}
              <div className="w-full">
                <h1
                  id="hero-heading"
                  className="max-w-[15ch] text-[clamp(2.4rem,7.2vw,5.6rem)] font-extrabold leading-[1.02] tracking-[-0.035em] text-[#FFFFFF]"
                >
                  {/* "10x" gets the display face wherever the translator put
                      it. A locale that drops the numeral just renders flat —
                      no split key, so nobody has to fit an English word
                      order. */}
                  {t("hero.heading")
                    .split(/(10x)/)
                    .map((chunk, i) =>
                      chunk === "10x" ? (
                        <span key={i} className="font-display font-normal italic">
                          {chunk}
                        </span>
                      ) : (
                        <span key={i}>{chunk}</span>
                      ),
                    )}
                </h1>
                {/* 0.875rem at 375 keeps this to four lines; anything larger
                    runs to five and starts eating the bottom row of the
                    wall. */}
                <p className="mt-5 max-w-[46ch] text-[0.875rem] leading-[1.55] text-[#C6DAF7] sm:text-[0.95rem] sm:leading-relaxed md:text-lg">
                  {t("hero.paragraph")}
                </p>
                {/* ⛔ NO CTA IN THIS HERO. It shipped with a "Start your free
                    trial" button under the paragraph and the owner removed it
                    by name on 2026-09-03: *"remove this"*. The nav's "Get
                    Started" is the conversion path from the first viewport.
                    `hero.cta` stays in all five catalogues, translated, so
                    putting the button back is a JSX change and not a
                    translation round. */}
              </div>
            </motion.div>
          </TideClip>
        </motion.div>
      </div>
    </section>
  );
}
