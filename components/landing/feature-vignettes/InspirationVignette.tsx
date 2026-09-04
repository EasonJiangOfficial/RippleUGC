"use client";

/**
 * INSPIRATION — a real trending video, saved.
 *
 * The screenshot is the live *"Trending now"* shelf on `/inspiration`: real
 * ranked thumbnails from the real library, with their real on-video text
 * (*"4 stocks im buying during the dip"*) and their real platform marks.
 *
 * ⚠️ THESE ARE THE PRODUCT'S OWN THUMBNAILS, AND THAT IS THE POINT OF THE
 * CARD. The feature is "we show you what is working right now"; a placeholder
 * grid would demonstrate the opposite. It is also why this capture is the
 * largest of the six on disk — four photographic tiles do not compress like a
 * screen of type, and 94 KB is the honest price of the only card whose subject
 * is photography.
 */

import { motion } from "framer-motion";

import { BEAT, OVERLAY_CARD, Overlay, SP, ScreenVignette } from "./screen-vignette";

export default function InspirationVignette({ reduced }: { reduced: boolean }) {
  return (
    <ScreenVignette
      screen="inspiration"
      // i18n-exempt: describes a screenshot of the product's own screen
      alt="Ripple's trending video library"
      reduced={reduced}
    >
      {/* Saved, landing on the second tile. */}
      <Overlay x={55} y={4}>
        <motion.span
          className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[clamp(8px,1.6vw,10px)] font-semibold leading-none"
          style={{ ...OVERLAY_CARD, color: SP.success }}
          initial={reduced ? false : { opacity: 0, scale: 0.8, y: -10 }}
          animate={
            reduced
              ? { opacity: 1, scale: 1, y: 0 }
              : { opacity: [0, 1, 1], scale: [0.8, 1, 1], y: [-10, 0, 0] }
          }
          transition={
            reduced
              ? { duration: 0 }
              : { ...BEAT, times: [0, 0.36, 1], ease: [0.22, 1.6, 0.36, 1] }
          }
        >
          <svg viewBox="0 0 10 10" className="h-2.5 w-2.5" aria-hidden="true">
            <path
              d="M1.6 5.2 4 7.4 8.4 2.6"
              fill="none"
              stroke={SP.success}
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          {/* i18n-exempt: the library's own save affordance, shown in miniature */}
          Saved to Ai tool
        </motion.span>
      </Overlay>

      {/* The transcript the library pulls off a saved video. */}
      <Overlay x={4} y={72} className="w-[58%]">
        <motion.div
          className="rounded-control px-2.5 py-2"
          style={OVERLAY_CARD}
          initial={reduced ? false : { opacity: 0, y: 14 }}
          animate={
            reduced ? { opacity: 1, y: 0 } : { opacity: [0, 1, 1], y: [14, 0, 0] }
          }
          transition={
            reduced ? { duration: 0 } : { ...BEAT, delay: 0.6, times: [0, 0.4, 1] }
          }
        >
          <span
            className="mb-1 block text-[8px] font-semibold uppercase tracking-[0.12em]"
            style={{ color: SP.dim }}
          >
            {/* i18n-exempt: the library's own section label */}
            Transcript
          </span>
          <span className="block text-[clamp(8px,1.6vw,10px)] leading-snug" style={{ color: SP.ink }}>
            {/* i18n-exempt: the first line of the on-screen video visible behind this overlay */}
            &ldquo;4 stocks im buying during the dip&hellip;&rdquo;
          </span>
        </motion.div>
      </Overlay>
    </ScreenVignette>
  );
}
