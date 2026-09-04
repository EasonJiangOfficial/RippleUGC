"use client";

/**
 * SCREEN VIGNETTE — a real screenshot of Ripple, with things moving on top.
 *
 * ═══ WHY THIS REPLACED THE DRAWN MINIATURES ════════════════════════════════
 * Owner, 2026-09-03: *"these animations dont even look like theyre referencing
 * real pages on the site, I told you take screenshots, like on ramp's
 * components it looks like their animations reference real parts of the app"*.
 *
 * He is right, and the first version failed for a reason worth writing down.
 * The vignettes were hand-drawn DOM miniatures — correct proportions, correct
 * colours, correct product hues — and every string in them was a grey bar.
 * That is what a wireframe is. Ramp's wells are not wireframes: their cards
 * carry a real transaction table with real merchant names, a real invoice with
 * real line items, a real treasury screen reading `$658,356.89`. The specific
 * numbers are what make a visitor believe the screen exists. A grey bar says
 * "here is where text would go", which is an admission that you had none.
 *
 * So every well now shows a REAL CAPTURE, taken from the dev server signed in
 * as the seeded creator `max@ripple.local`, and every figure in it is that
 * account's real seeded data:
 *
 *   agent.webp        /inspiration        the research console, its real
 *                                         prompt chips ("Add 7 videos to
 *                                         Motion from the top trending Ai tool
 *                                         videos this week")
 *   drive.webp        Drive auto-post     "Mohammed Studies — READY",
 *                                         "Status: Watching", the 09:00–18:00
 *                                         posting window
 *   planner.webp      /posts?tab=planner  the real UP NEXT queue — "Queued —
 *                                         seed:onboarding deal", "Not started"
 *   earnings.webp     /finances           $2,191.81 / $98.87 / $35.35 / 62 and
 *                                         the earnings calendar
 *   inspiration.webp  /inspiration        the real Trending now grid, real
 *                                         video thumbnails
 *   portfolio.webp    /portfolio/max-creator   3.1M views, 62 videos, 45
 *                                         followers, 5.2% engagement
 *
 * ⚠️ THESE ARE PRODUCT SCREENSHOTS, SO THEY GO STALE. That is the real cost of
 * this approach and it is accepted deliberately: a screenshot is the only
 * thing that proves the screen exists. Re-take them the same way — sign in as
 * the seeded creator, clip the named region — if a screen is redesigned.
 *
 * ⛔ AND THEY ARE NOT THE ANIMATION. A static PNG on a landing page is a
 * brochure. What moves is a thin layer of REAL UI drawn on top in the DOM — a
 * reply arriving, a file landing, a row dropping into the queue — so the card
 * shows a real screen doing a real thing. Everything overlaid is positioned in
 * PERCENTAGES of the image box, so it stays registered to the screenshot at
 * every card width instead of drifting off its anchor at one breakpoint.
 *
 * ⚠️ `unoptimized`, DELIBERATELY. These are pre-sized WebP at exactly the
 * density the cards use (≈1900px wide for a ≤760px well, i.e. 2×). Running
 * them back through the image optimiser costs a serverless invocation per
 * variant on every cold cache to produce a file no smaller than the one
 * already committed.
 */

import Image from "next/image";
import { motion } from "framer-motion";
import type { ReactNode } from "react";

/** The ink/paper values the real screens use, for overlays drawn on top. */
export const SP = {
  ink: "#08090a",
  muted: "#6a6866",
  dim: "#96948f",
  hairline: "rgba(9, 9, 11, 0.10)",
  paper: "#ffffff",
  primary: "#0a66ed",
  success: "#136c33",
  successTint: "#dcefe4",
} as const;

export type ScreenName =
  | "agent"
  | "drive"
  | "planner"
  | "earnings"
  | "inspiration"
  | "portfolio";

/** Intrinsic size of each committed capture, so `next/image` reserves the box. */
const SIZE: Record<ScreenName, { w: number; h: number }> = {
  agent: { w: 1600, h: 1000 },
  drive: { w: 1440, h: 1200 },
  planner: { w: 1400, h: 1000 },
  earnings: { w: 1464, h: 1902 },
  inspiration: { w: 1580, h: 1612 },
  portfolio: { w: 1580, h: 1316 },
};

export function ScreenVignette({
  screen,
  alt,
  reduced,
  children,
  /**
   * When set, the screenshot wipes in left-to-right on a loop instead of
   * simply being there — the "masked reveal" used by the cards whose feature
   * IS the screen drawing itself (the earnings chart, the portfolio page).
   */
  reveal = false,
}: {
  screen: ScreenName;
  /** Describes the real screen. Never decorative: it is a picture of the app. */
  alt: string;
  reduced: boolean;
  children?: ReactNode;
  reveal?: boolean;
}) {
  const { w, h } = SIZE[screen];

  return (
    <div
      className="relative h-full w-full overflow-hidden rounded-card"
      style={{ border: `1px solid ${SP.hairline}`, background: SP.paper }}
    >
      <motion.div
        className="absolute inset-0"
        initial={reduced || !reveal ? false : { clipPath: "inset(0 100% 0 0)" }}
        animate={
          reduced || !reveal
            ? { clipPath: "inset(0 0% 0 0)" }
            : { clipPath: ["inset(0 100% 0 0)", "inset(0 0% 0 0)"] }
        }
        transition={
          reduced || !reveal
            ? { duration: 0 }
            : {
                duration: 1.5,
                repeat: Infinity,
                repeatDelay: 2.8,
                ease: [0.22, 1, 0.36, 1],
              }
        }
      >
        <Image
          src={`/landing/features/${screen}.webp`}
          alt={alt}
          width={w}
          height={h}
          unoptimized
          priority={false}
          className="h-full w-full object-cover object-left-top"
          sizes="(max-width: 768px) 90vw, (max-width: 1280px) 45vw, 33vw"
        />
      </motion.div>

      {children}
    </div>
  );
}

/**
 * A floating card drawn ON the screenshot — the thing that moves.
 *
 * Positioned in percentages so it stays pinned to the same part of the real
 * screen whatever the card is scaled to. Carries the app's own card styling so
 * it reads as part of the screen underneath rather than as a sticker on it.
 */
export function Overlay({
  children,
  x,
  y,
  className = "",
  style,
}: {
  children: ReactNode;
  /** Percent of the image box. */
  x: number;
  y: number;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <div
      className={`absolute ${className}`}
      style={{ left: `${x}%`, top: `${y}%`, ...style }}
    >
      {children}
    </div>
  );
}

/** The app's own floating-card treatment, for anything drawn over a screen. */
export const OVERLAY_CARD: React.CSSProperties = {
  background: SP.paper,
  border: `1px solid ${SP.hairline}`,
  boxShadow: "0 10px 26px -12px rgba(9, 9, 11, 0.32)",
};

/** The looping beat every vignette shares, so six cards do not fight. */
export const BEAT = {
  duration: 1.5,
  repeat: Infinity,
  repeatDelay: 2.8,
  ease: [0.22, 1, 0.36, 1] as const,
};
