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
      reveal
    >
      {/* The counter, sitting over the real Total Earned card. */}
      <Overlay x={3.5} y={30}>
        <motion.span
          ref={ref}
          className="block text-[22px] font-bold leading-none tabular-nums sm:text-[26px]"
          style={{ color: SP.ink }}
          initial={reduced ? false : { opacity: 0 }}
          animate={reduced ? { opacity: 1 } : { opacity: [0, 1, 1] }}
          transition={reduced ? { duration: 0 } : { ...BEAT, times: [0, 0.2, 1] }}
        >
          {money(TOTAL)}
        </motion.span>
      </Overlay>

      {/* The day's takings landing, in the calendar's own green. */}
      <Overlay x={3.5} y={72}>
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
          {/* i18n-exempt: the exact figure the screenshot prints for this month */}
          + $98.87
        </motion.span>
      </Overlay>
    </ScreenVignette>
  );
}
