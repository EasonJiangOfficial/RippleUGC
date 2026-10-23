"use client";

/**
 * The landing hero: rivers of scraped reel thumbnails running under a blue
 * film of water, with the copy in the bottom-left corner.
 *
 * TWO LAYERS OF THE SAME THING. The DOM layer (plain `<img>`, CSS marquee) is
 * what ships to the server render, to a visitor without WebGL2, and to anyone
 * who asked for reduced motion. `WaterRiverCanvas` re-draws exactly those rows
 * on the GPU so the pointer can refract them, and only then does the DOM layer
 * fade out — it keeps its images, which is where the GL textures come from, so
 * the second layer costs no extra bytes.
 *
 * ⛔ NO `next/image` HERE, AND THAT IS A MEASUREMENT, NOT A PREFERENCE. Owner,
 * 2026-09-04: *"how would you optimizie all this for speed"* and *"for the
 * images on the landing page would it be smart to compress them or turn them
 * into webp"*. 180 tiles through `<Image>` made React run the `getImgProps`
 * chain 180 times and write 2,160 srcSet entries into the document: 605.8 KB
 * of SSR HTML, of which 163 KB was srcSet text alone, plus 90
 * `<link rel=preload as=image>` in the head and 90 `/_next/image` optimizer
 * round-trips. The tiles are ONE fixed size on every viewport — 224x398, the
 * reel aspect the GL bake wants — so there was nothing for the optimizer to
 * decide. `public/landing/inspiration/tiles/{1x,2x}/*.webp` are that size,
 * pre-encoded (about 12 KB each at 1x), and a plain `<img srcSet="… 1x, … 2x">`
 * is the whole feature.
 *
 * The blue and the copy scrim are DOM layers ABOVE both, so the contrast under
 * the heading is identical whether or not the GL layer ever booted.
 */

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import {
  MOBILE_ROW_COUNT,
  RIVER_DIR,
  RIVER_ROWS,
  TILE_TEX_H,
  TILE_TEX_W,
  allRowFiles,
} from "./hero-rivers-data";

const WaterRiverCanvas = dynamic(() => import("./WaterRiverCanvas"), {
  ssr: false,
});

/** Remounts allowed after a lost WebGL context, and the (growing) pause
 *  before each one. */
const GL_REMOUNT_CAP = 3;
const GL_REMOUNT_DELAY_MS = 1500;
/** A canvas alive this long after `onReady` resets the loss count. */
const GL_STABLE_RESET_MS = 10_000;

/** Pre-encoded tiles: `tiles/1x/01.webp` is 224x398, `tiles/2x` is 448x796. */
const TILE_DIR = `${RIVER_DIR}/tiles`;
/** `01.jpg` -> `01.webp`; every source file has both tile sizes. */
const tileName = (file: string) => file.replace(/\.jpg$/, ".webp");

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
  // A lost GPU context: show the DOM rivers again and remount the canvas under
  // a new key so it rebuilds its context and textures from scratch — after a
  // pause, and at most a few times. Right after a loss the browser can hand
  // out contexts that are born lost; remounting instantly on each one looped
  // forever (measured: hundreds of lost/remount pairs in 3s). Past the cap the
  // DOM rivers simply stay, which is the same picture as "no WebGL".
  //
  // The cap counts a BURST, not a session. Owner, 2026-09-03: *"the water
  // effect on the hero section is no longer active for some reason"* — the
  // dev log showed three lost/remount pairs during a stretch of hot reloads,
  // after which the cap kept the water off for the rest of the visit even
  // though the GPU had long recovered. So: a canvas that stays alive for
  // `GL_STABLE_RESET_MS` earns the count back to zero, and once capped we try
  // once more the next time the tab comes back into view.
  // A RESTORED context is not a loss. `WaterRiverCanvas` handles a context that
  // comes back lost by asking for it back and re-running its own effect, and it
  // deliberately does NOT call `onLost` on that path — otherwise the canvas that
  // was already healing itself would spend one of these three remounts, and
  // three of those end the water for the visit. So the only thing that reaches
  // `onLost` is a real `webglcontextlost` on a live context.
  const [canvasKey, setCanvasKey] = useState(0);
  const lossCount = useRef(0);
  const stableTimer = useRef<number | null>(null);
  // One armed retry at a time. Each capped loss used to add its own
  // `visibilitychange` listener, so a second one stayed behind after the first
  // fired and remounted the canvas again on the next tab switch.
  const retryArmed = useRef(false);
  const onReady = useCallback(() => {
    setGlReady(true);
    if (stableTimer.current !== null) window.clearTimeout(stableTimer.current);
    stableTimer.current = window.setTimeout(() => {
      lossCount.current = 0;
      stableTimer.current = null;
    }, GL_STABLE_RESET_MS);
  }, []);
  const onLost = useCallback(() => {
    setGlReady(false);
    if (stableTimer.current !== null) {
      window.clearTimeout(stableTimer.current);
      stableTimer.current = null;
    }
    lossCount.current += 1;
    if (lossCount.current > GL_REMOUNT_CAP) {
      if (retryArmed.current) return;
      retryArmed.current = true;
      const retryWhenVisible = () => {
        if (document.visibilityState !== "visible") return;
        document.removeEventListener("visibilitychange", retryWhenVisible);
        retryArmed.current = false;
        lossCount.current = 0;
        setCanvasKey((k) => k + 1);
      };
      document.addEventListener("visibilitychange", retryWhenVisible);
      return;
    }
    window.setTimeout(
      () => setCanvasKey((k) => k + 1),
      GL_REMOUNT_DELAY_MS * lossCount.current,
    );
  }, []);

  return (
    <section
      data-landing-hero=""
      className="relative isolate h-[100vh] supports-[height:1svh]:h-[100svh] min-h-[560px] w-full overflow-hidden bg-[#020a1a]"
      aria-labelledby="hero-heading"
    >
      {/* ── The rivers, in the DOM ───────────────────────────────── */}
      <div
        aria-hidden="true"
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
                    cfg.dir === -1 ? "hero-river-left" : "hero-river-right",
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
                      style={{ aspectRatio: `${TILE_TEX_W} / ${TILE_TEX_H}` }}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={`${TILE_DIR}/1x/${tileName(file)}`}
                        srcSet={`${TILE_DIR}/1x/${tileName(file)} 1x, ${TILE_DIR}/2x/${tileName(file)} 2x`}
                        alt=""
                        width={TILE_TEX_W}
                        height={TILE_TEX_H}
                        // ⚠️ EVERY TILE IS EAGER, AND `loading="lazy"` HERE IS
                        // A BUG, NOT A SAVING. The strip is ~2x the viewport
                        // wide, so most tiles start off-screen HORIZONTALLY:
                        // lazy never loads them, the marquee scrolls blanks
                        // in, and the GL layer — which bakes its textures from
                        // these very elements — waits forever for images that
                        // will never arrive. Measured: 134 of 160 complete
                        // after 12s, water layer permanently dark. `bake()`
                        // needs EVERY tile decoded before it draws its first
                        // strip, so that reason is untouched by the move to
                        // webp — it is only much cheaper now: 90 distinct
                        // ~12 KB files off the static route, no optimizer.
                        //
                        // ⚠️ `fetchPriority` IS HOW THE PRELOADS ARE KILLED,
                        // not how the images are ordered. React 19 hoists a
                        // `<link rel=preload as=image>` into the head for
                        // EVERY non-lazy `<img>` it renders unless the tag
                        // says `fetchpriority="low"` (react-dom's
                        // `pushImg`), so the move off `next/image` alone
                        // still shipped 90 preload links — 90 things all
                        // claiming to be first. Marking rows 2-5 low leaves
                        // 18: the top row, which is the band that is
                        // genuinely LCP.
                        //
                        // It costs those rows nothing. Measured 2026-09-04,
                        // both ways, same harness: Chrome hands 18 tiles High
                        // and everything else Low WHATEVER this attribute
                        // says — a preload with no priority of its own is
                        // already Low — so `low` here only removes 72 link
                        // tags and 5 KB of head, and the tiles finish in the
                        // same order either way.
                        fetchPriority={r === 0 ? "high" : "low"}
                        loading="eager"
                        decoding="async"
                        draggable={false}
                        className="absolute inset-0 h-full w-full object-cover"
                      />
                    </div>
                  )),
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* ── The same rivers, refracted ───────────────────────────── */}
      {!reduced && (
        <div
          className="absolute inset-0 transition-opacity duration-700"
          style={{ opacity: glReady ? 1 : 0 }}
        >
          <WaterRiverCanvas
            key={canvasKey}
            getRowImages={getRowImages}
            onReady={onReady}
            onLost={onLost}
            reducedMotion={reduced}
          />
        </div>
      )}

      {/* ── The blue. Recolours every tile to the brand hue without
             flattening its luminance, so the wall still reads as video. ── */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[#0a66ed]"
        style={{ mixBlendMode: "color", opacity: 0.72 }}
      />
      {/* Depth: darker at the surface and at the floor, open in the middle. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "linear-gradient(180deg, rgba(2,9,24,0.58) 0%, rgba(3,18,48,0.18) 34%, rgba(2,9,24,0.44) 100%)",
        }}
      />
      {/* The nav band. The landing nav is fixed and floats ON this section, so
          its links need a floor of their own: a bright thumbnail drifting under
          "For Editors" took it to about 3:1 without this. Short and local, so it
          costs the wall nothing. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-28"
        style={{
          background:
            "linear-gradient(to bottom, rgba(2,8,22,0.78) 0%, rgba(2,8,22,0.34) 48%, rgba(2,8,22,0) 100%)",
        }}
      />
      {/* The copy scrim: two crossed gradients, so the bottom-left corner is
          near-opaque ink no matter which thumbnail drifts under it. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "linear-gradient(to top, rgba(2,8,22,0.94) 0%, rgba(2,8,22,0.82) 20%, rgba(2,8,22,0.44) 40%, rgba(2,8,22,0) 62%)",
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "linear-gradient(to right, rgba(2,8,22,0.89) 0%, rgba(2,8,22,0.64) 28%, rgba(2,8,22,0.18) 50%, rgba(2,8,22,0) 68%)",
        }}
      />

      {/* ── The copy, bottom-left ────────────────────────────────── */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 px-5 pb-[max(2.5rem,env(safe-area-inset-bottom))] sm:px-10 md:px-14 md:pb-16">
        {/* Pinned to the LEFT gutter, never centred: in a centred max-width box
            the copy drifted toward the middle on wide screens (owner, 2026-09-03:
            "if I extend the screen size on the hero the heading and paragraph
            text dont get placed left enough it looks weird"). */}
        <div className="w-full">
          <h1
            id="hero-heading"
            className="max-w-[15ch] text-[clamp(2.4rem,7.2vw,5.6rem)] font-extrabold leading-[1.02] tracking-[-0.035em] text-[#FFFFFF]"
          >
            {/* "10x" gets the display face wherever the translator put it. A
                locale that drops the numeral just renders flat — no split key,
                so nobody has to fit an English word order. */}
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
          {/* 0.875rem at 375 keeps this to four lines; anything larger runs
              to five and starts eating the bottom row of the wall. */}
          <p className="mt-5 max-w-[46ch] text-[0.875rem] leading-[1.55] text-[var(--landing-ink-on-blue-muted)] sm:text-[0.95rem] sm:leading-relaxed md:text-lg">
            {t("hero.paragraph")}
          </p>
          {/* ⛔ NO CTA IN THIS HERO. It shipped with a "Start your free trial"
              button under the paragraph and the owner removed it by name on
              2026-09-03: *"remove this"*. The nav's "Get Started" is the
              conversion path from the first viewport. `hero.cta` stays in all
              five catalogues, translated, so putting the button back is a JSX
              change and not a translation round. */}
        </div>
      </div>
    </section>
  );
}
