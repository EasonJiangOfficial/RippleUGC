"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { scrollToId } from "./scrollToId";

/**
 * Persistent chrome for the v3 cinematic landing page.
 *
 * LEGIBILITY: the bar floats over a WebGL canvas whose scenes run from
 * near-black ocean to pure white (shots 19–23, 30). `mix-blend-mode:
 * difference` was rejected — it cannot carry the logo bitmap or the accent
 * CTA, and it turns mid-grey scenes to mush. A scroll-driven theme swap was
 * rejected too: the scene colour is driven by the scrub engine, not by
 * scrollY, so the swap would need a channel into an engine this component
 * does not own.
 *
 * So the bar carries its OWN ground: a deep-ocean scrim at 75% alpha plus a
 * backdrop blur. Everything on top is light, always, and never has to know
 * what is behind it. Over black the scrim is invisible and the text is
 * ~18:1; over white the scrim composites to ~#4f5a62 and the text still
 * clears 6:1. One code path, both extremes.
 */
export function V3Nav() {
  const progressRef = useRef<HTMLDivElement>(null);

  // Scroll-progress indicator. Written straight to the DOM in a rAF tick —
  // putting it in React state would re-render the whole chrome every frame of
  // a scroll-scrubbed page.
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const doc = document.documentElement;
      const max = doc.scrollHeight - doc.clientHeight;
      const p = max > 0 ? Math.min(1, Math.max(0, doc.scrollTop / max)) : 0;
      if (progressRef.current) progressRef.current.style.transform = `scaleX(${p})`;
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  const focus =
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7ec8e8] focus-visible:ring-offset-2 focus-visible:ring-offset-[#04141f] rounded-full";

  return (
    <header
      className="fixed top-0 inset-x-0 z-50 bg-[#04141f]/75 backdrop-blur-xl border-b border-white/10"
    >
      <nav
        aria-label="Main"
        className="flex items-center justify-between gap-3 px-4 sm:px-6 h-14"
      >
        <Link href="/" aria-label="Ripple home" className={`shrink-0 ${focus}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/logo-white.webp"
            alt="RippleUGC"
            className="h-6 sm:h-7 w-auto"
            width={1353}
            height={341}
          />
        </Link>

        <div className="flex items-center gap-1 sm:gap-4 text-[13px]">
          {/* Owner-mandated SKIP PATH: a plain anchor, so it works even if the
              JS handler never mounts. */}
          <a
            href="#pricing"
            onClick={e => scrollToId("pricing", e)}
            className={`px-3 py-1.5 text-[#e8f4fa]/80 hover:text-white transition-colors ${focus}`}
          >
            Pricing
          </a>
          <Link
            href="/login"
            className={`px-3 py-1.5 text-[#e8f4fa]/80 hover:text-white transition-colors ${focus}`}
          >
            Log in
          </Link>
          <Link
            href="/register"
            className={`px-3 sm:px-4 py-1.5 font-semibold text-[#04141f] bg-[#7ec8e8] hover:bg-[#a3daf0] transition-colors ${focus}`}
          >
            Sign up
          </Link>
        </div>
      </nav>

      {/* Scroll progress. Decorative — the real position cue is the film. */}
      <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-px bg-white/10">
        <div
          ref={progressRef}
          className="h-full w-full origin-left scale-x-0 bg-[#7ec8e8]"
        />
      </div>
    </header>
  );
}

export default V3Nav;
