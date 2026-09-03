"use client";

/**
 * The landing hero: rivers of scraped reel thumbnails running under a blue
 * film of water, with the copy in the bottom-left corner.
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
 */

import Image from "next/image";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useCallback, useMemo, useRef, useState } from "react";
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

export function HeroRivers() {
  const t = useEditorT("landing");
  const reduced = useReducedMotion() ?? false;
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
  const onReady = useCallback(() => setGlReady(true), []);

  return (
    <section
      className="relative isolate h-[100svh] min-h-[560px] w-full overflow-hidden bg-[#020a1a]"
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
                      <Image
                        src={`${RIVER_DIR}/${file}`}
                        alt=""
                        fill
                        sizes="(max-width: 640px) 30vw, 14vw"
                        // Only the first row of the first strip is above the
                        // fold in the LCP sense; the rest can wait a beat.
                        priority={r === 0 && copy === 0}
                        loading={r === 0 && copy === 0 ? "eager" : "lazy"}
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

      {/* ── The same rivers, refracted ───────────────────────────── */}
      {!reduced && (
        <div
          className="absolute inset-0 transition-opacity duration-700"
          style={{ opacity: glReady ? 1 : 0 }}
        >
          <WaterRiverCanvas
            getRowImages={getRowImages}
            onReady={onReady}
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
            "linear-gradient(180deg, rgba(2,9,24,0.66) 0%, rgba(3,18,48,0.28) 34%, rgba(2,9,24,0.52) 100%)",
        }}
      />
      {/* The copy scrim: two crossed gradients, so the bottom-left corner is
          near-opaque ink no matter which thumbnail drifts under it. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "linear-gradient(to top, rgba(2,8,22,0.95) 0%, rgba(2,8,22,0.88) 24%, rgba(2,8,22,0.52) 46%, rgba(2,8,22,0) 70%)",
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "linear-gradient(to right, rgba(2,8,22,0.92) 0%, rgba(2,8,22,0.74) 32%, rgba(2,8,22,0.22) 56%, rgba(2,8,22,0) 78%)",
        }}
      />

      {/* ── The copy, bottom-left ────────────────────────────────── */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 px-6 pb-[max(2.75rem,env(safe-area-inset-bottom))] sm:px-10 md:px-14 md:pb-16">
        <div className="mx-auto w-full max-w-[1400px]">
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
          <p className="mt-5 max-w-[46ch] text-[0.95rem] leading-relaxed text-[#C6DAF7] md:text-lg">
            {t("hero.paragraph")}
          </p>
          <Link
            href="/register"
            className="pointer-events-auto mt-7 inline-flex items-center gap-2 rounded-full bg-[#FFFFFF] px-6 py-3 text-sm font-semibold text-[#041028] transition-transform duration-state ease-state hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FFFFFF] focus-visible:ring-offset-2 focus-visible:ring-offset-[#041028] md:text-base"
          >
            {t("hero.cta")}
            <span className="transition-transform duration-state ease-state rtl:rotate-180">
              &rarr;
            </span>
          </Link>
        </div>
      </div>
    </section>
  );
}
