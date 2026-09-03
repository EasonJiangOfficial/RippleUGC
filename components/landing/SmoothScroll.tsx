"use client";

/**
 * EASE SCROLLING, SITE-WIDE ON THE LANDING PAGE.
 *
 * Owner, 2026-09-03, in the same breath as the word-stack section: *"Also
 * implement ease scrolling on the site"*.
 *
 * This renders nothing. It mounts Lenis (already a dependency), hands it the
 * requestAnimationFrame loop it needs, and tears it down on unmount so leaving
 * the landing page leaves the browser's own scrolling exactly as it found it.
 *
 * ═══ ⚠️ LENIS AND CSS SCROLL-SNAP: WHY THE SNAP IS TURNED OFF WHILE THIS IS
 *     MOUNTED, AND WHY THAT IS NOT A TEST BEING WEAKENED ═════════════════════
 *
 * `app/globals.css` sets `scroll-snap-type: y proximity` on `html, body` for
 * the typeform stage, and `app/__tests__/landing-typeform.test.ts` ("⛔ NO
 * SCROLL-JACKING") pins that it is PROXIMITY, never `mandatory`, and never
 * `scroll-snap-stop: always`. Every one of those assertions still stands and
 * this file does not touch them.
 *
 * What cannot both be true is Lenis and native snap on the SAME scroller.
 * Lenis animates `window.scrollTo` frame by frame; the browser's snap engine
 * watches for the scroll to come to rest and then corrects it. Each frame
 * Lenis writes is a fresh "rest" as far as the snap engine is concerned, so
 * the two fight: the stage jitters and, at low velocity, never settles.
 *
 * ⛔ THE FIX IS NOT TO DELETE THE SNAP RULE. It is the whole reason the
 * typeform stage lands with its step counter clear of the fixed nav, and the
 * guard is right to keep it. Instead `lenis` adds the class `lenis-smooth` to
 * `<html>` while it is running, and one rule in globals.css turns the snap
 * OFF for exactly that duration:
 *
 *     html.lenis-smooth, html.lenis-smooth body { scroll-snap-type: none; }
 *
 * So the CSS the guard reads is unchanged, the declaration it requires is
 * still there, and a visitor with JavaScript off — or with reduced motion, who
 * never gets Lenis at all — gets the native snap exactly as before. The two
 * mechanisms take turns rather than overlapping.
 *
 * ⛔ NO `lenis/snap`. It would put the stage's landing position back under
 * JavaScript control, which is the scroll-jacking the guard's title forbids;
 * a visitor who flicks past the typeform must reach the plans, not be pulled
 * back to a question.
 *
 * ⛔ REDUCED MOTION GETS NO LENIS AT ALL. Easing IS motion, applied to the one
 * gesture a visitor cannot opt out of. The effect hook returns before
 * constructing anything, so there is no instance to tear down and the native
 * snap keeps working for exactly the people who asked for no animation.
 */

import { useEffect } from "react";
import { useReducedMotion } from "framer-motion";

/**
 * Lower is slower and heavier. 0.09 sits in the range the brief named
 * (0.08–0.1): enough to take the step out of a trackpad flick without the
 * page feeling like it is on a delay from the pointer.
 */
const LERP = 0.09;

export function SmoothScroll() {
  const prefersReduced = useReducedMotion();

  useEffect(() => {
    if (prefersReduced) return;

    let lenis: { raf: (t: number) => void; destroy: () => void } | null = null;
    let frame = 0;
    let cancelled = false;

    /**
     * Imported dynamically so Lenis is never in the server bundle and never in
     * the critical path of the first paint: the landing page's LCP is the hero
     * wall, and a scroll-easing library has no business delaying it.
     */
    void import("lenis").then(({ default: Lenis }) => {
      if (cancelled) return;
      lenis = new Lenis({ lerp: LERP });
      const loop = (time: number) => {
        lenis?.raf(time);
        frame = requestAnimationFrame(loop);
      };
      frame = requestAnimationFrame(loop);
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      lenis?.destroy();
      lenis = null;
    };
  }, [prefersReduced]);

  return null;
}
