"use client";

/**
 * S6 - THE DROPLET. The one centered composition on the page: a suspended
 * glass droplet above the final ask. The WebGL canvas is lazy (in-view only,
 * next/dynamic); reduced motion renders exactly one still shader frame; a
 * CSS radial-gradient droplet doubles as loading shell and as the no-WebGL
 * fallback, so the layout never shifts.
 */

import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useInView, useReducedMotion } from "framer-motion";
import { CanvasBoundary } from "./CanvasBoundary";

const DropletCanvas = dynamic(() => import("./DropletCanvas"), {
  ssr: false,
  loading: () => null,
});

/**
 * Loading shell + reduced-motion / no-WebGL fallback. It fades out the
 * moment the GL context is live: its soft glow must never sit half-covered
 * by the opaque square canvas (that clipped-bloom edge was a build defect).
 */
function CssDroplet({ hidden }: { hidden: boolean }) {
  return (
    <div
      aria-hidden="true"
      className="absolute left-1/2 top-1/2 h-[62%] w-[62%] -translate-x-1/2 -translate-y-1/2 rounded-full border border-[color-mix(in_srgb,var(--loud-text)_10%,transparent)] transition-opacity duration-700"
      style={{
        opacity: hidden ? 0 : 1,
        background:
          "radial-gradient(circle at 35% 30%, rgba(238,242,247,0.22), rgba(74,232,200,0.14) 34%, rgba(10,14,26,0.92) 72%)",
        boxShadow: "inset 0 1px 0 rgba(255,255,255,0.14)",
      }}
    />
  );
}

export function DropletSection() {
  const sectionRef = useRef<HTMLElement>(null);
  const nearView = useInView(sectionRef, { margin: "400px 0px 400px 0px" });
  const inView = useInView(sectionRef, { margin: "80px 0px 80px 0px" });
  const reduced = useReducedMotion() ?? false;
  const [everNear, setEverNear] = useState(false);
  const [glReady, setGlReady] = useState(false);
  if (nearView && !everNear) setEverNear(true);

  const handleReady = useCallback(() => setGlReady(true), []);

  const showCanvas = everNear;

  return (
    <section
      ref={sectionRef}
      aria-label="Start with RippleUGC"
      className="px-5 py-28 text-center md:py-40"
    >
      <div
        role="img"
        aria-label="A single glass water droplet suspended in dark space"
        className="relative mx-auto h-[320px] w-[320px] md:h-[400px] md:w-[400px]"
      >
        <CssDroplet hidden={showCanvas && glReady} />
        {showCanvas ? (
          <div aria-hidden="true" className="absolute inset-0 overflow-hidden rounded-[12px]">
            <CanvasBoundary fallback={null}>
              <DropletCanvas active={inView} still={reduced} onReady={handleReady} />
            </CanvasBoundary>
          </div>
        ) : null}
      </div>

      <h2 className="fable-display mt-12 text-4xl font-extrabold tracking-tight text-[#EEF2F7] md:text-6xl">
        Ready when you are.
      </h2>
      <div className="mt-9">
        <Link
          href="/register"
          className="inline-block rounded-full bg-[#4AE8C8] px-8 py-4 text-base font-medium text-[#05070E] transition-transform hover:-translate-y-0.5 active:scale-[0.98]"
        >
          Start free
        </Link>
      </div>
    </section>
  );
}
