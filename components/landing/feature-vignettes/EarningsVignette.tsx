"use client";

/**
 * FINANCES — the real numbers, arriving.
 *
 * The screenshot is `/finances` for the seeded creator: `$2,191.81` total
 * earned, `$98.87` this month, `$35.35` average per video, 62 videos, and the
 * earnings calendar with its tinted paid day underneath.
 *
 * ⚠️ THE COUNTER TICKS TO THE NUMBER THAT IS PRINTED BEHIND IT. `$2,191.81` is
 * not a marketing figure, it is what this account has earned in the seed, and
 * the overlay chip counts to exactly it — so a visitor who pauses on the card
 * reads the same total in the moving layer and the still one. A rounder,
 * bigger number here would be a revenue claim, and that needs the owner, not
 * a nicer-looking constant.
 *
 * ⚠️ THE COUNTER WRITES `textContent`, NOT STATE. Sixty renders a second, six
 * cards deep, on a page already running a WebGL hero. The SETTLED figure is
 * what renders on the server and on the first client pass, so the markup is
 * complete before a frame runs and reduced motion simply never starts it.
 */

import { animate, motion, useMotionValue } from "framer-motion";
import { useEffect, useRef } from "react";

import { BEAT, OVERLAY_CARD, Overlay, SP, ScreenVignette } from "./screen-vignette";

/** The seeded account's real total, as printed on the screen behind this. */
const TOTAL = 2191.81;
const money = (v: number) =>
  `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function EarningsVignette({ reduced }: { reduced: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const mv = useMotionValue(0);

  useEffect(() => {
    if (reduced) return;
    const node = ref.current;
    if (!node) return;
    const stop = mv.on("change", (v) => {
      node.textContent = money(v);
    });
    const controls = animate(mv, TOTAL, {
      duration: 1.5,
      ease: [0.16, 1, 0.3, 1],
      repeat: Infinity,
      repeatDelay: 2.8,
      repeatType: "loop",
    });
    return () => {
      controls.stop();
      stop();
      // A card scrolled away mid-count must never be frozen on a part number.
      node.textContent = money(TOTAL);
    };
  }, [mv, reduced]);

  return (
    <ScreenVignette
      screen="earnings"
      // i18n-exempt: describes a screenshot of the product's own screen
      alt="Ripple finances, showing earnings per UGC deal"
      reduced={reduced}
    >
      {/* ⛔ THERE IS NO COUNTER HERE ANY MORE, AND THAT IS THE THIRD AND
          FINAL ANSWER. It was tried three ways and each failed in a way the
          owner caught: floating beside the tile it doubled the figure
          ("the counter is pasted OVER the real $2,191.81 so it doubles");
          drawn larger it stopped matching the tile it sat in ("keep the price
          the same size don't enlarge it"); and pinned by measured percentage
          it drifted the moment `object-cover` re-scaled the picture, so a
          capture went out reading "$1,663.57" — a real number caught
          mid-tick, in the wrong place.

          The screenshot's own $2,191.81 is already the true figure, already
          the right size, weight and colour, and cannot drift from the tile it
          is printed in. The card's motion is the reveal plus the day-1 pill
          below; the number is simply true. */}

      {/* The month's takings landing beside the total, in the app's own green. */}
      {/* Day 1 of the earnings calendar, measured in this crop at
          x 29.8%, y 47.5% — the one cell that actually holds $98.87. */}
      <Overlay x={29.4} y={46.2}>
        <motion.span
          className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold leading-none"
          style={{ background: SP.successTint, color: SP.success }}
          initial={reduced ? false : { opacity: 0, y: 12 }}
          animate={
            reduced ? { opacity: 1, y: 0 } : { opacity: [0, 1, 1], y: [12, 0, 0] }
          }
          transition={
            reduced ? { duration: 0 } : { ...BEAT, delay: 0.7, times: [0, 0.4, 1] }
          }
        >
          {/* i18n-exempt: the exact figure the tile beside it prints for this month */}
          + $98.87
        </motion.span>
      </Overlay>

    </ScreenVignette>
  );
}
