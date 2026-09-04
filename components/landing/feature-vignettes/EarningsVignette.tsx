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
      {/* ═══ THE COUNTER REPLACES THE PRINTED TOTAL ══════════════════════
          Owner: *"the `$2,191.81` counter is pasted OVER the real
          `$2,191.81` tile so it doubles"*. He is right — the first version
          floated a counter near the number and you read the figure twice.

          ⚠️ SO THE PATCH IS OPAQUE AND ITS BOX WAS MEASURED, NOT GUESSED. The
          crop script recorded where `$2,191.81` lands inside this exact crop
          (x 2.41%, y 32.15%, w 40.17%, h 11.6% of the image box) and those are
          the numbers below, padded a little. The patch paints the tile's own
          background over the printed figure and the ticking value is drawn in
          its place, at the same size and weight — so there is exactly one
          number on the card and it is the real one, arriving.

          ⛔ IT ONLY STAYS REGISTERED BECAUSE THE WELL MATCHES THE CROP. If
          this card's cell aspect ever drifts from 2.11:1, `object-cover` will
          shift the picture under a patch that cannot follow it, and the patch
          becomes a white smear next to the number. The crop-fit test in
          `__tests__/FeatureCards.test.tsx` is what holds that. */}
      <Overlay x={1.2} y={29} className="w-[46%]">
        <motion.div
          className="flex h-[15%] min-h-[34px] items-center px-[3%]"
          style={{ background: "#fbfbfa" }}
          initial={false}
          animate={{ opacity: 1 }}
        >
          <span
            ref={ref}
            className="block text-[clamp(15px,3.1vw,26px)] font-bold leading-none tabular-nums"
            style={{ color: SP.ink, letterSpacing: "-0.02em" }}
          >
            {money(TOTAL)}
          </span>
        </motion.div>
      </Overlay>

      {/* The month's takings landing beside the total, in the app's own green. */}
      <Overlay x={52} y={64}>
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
