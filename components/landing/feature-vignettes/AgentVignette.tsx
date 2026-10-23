"use client";

/**
 * AGENT — a reply arriving on the real research console.
 *
 * The screenshot is `/inspiration` signed in as the seeded creator: the real
 * "Ask the research agent" console, its real input, and its real prompt chips
 * — including *"Add 7 videos to Motion from the top trending Ai tool videos
 * this week"*.
 *
 * ⚠️ THE OVERLAY ANSWERS THE CHIP THAT IS ACTUALLY ON SCREEN. The reply says
 * seven videos and names Motion because the prompt visible underneath it asks
 * for exactly that, and Motion is one of this account's real UGC deals. An
 * overlay that answered a question the screenshot does not ask would be the
 * same lie the grey bars were, just better dressed.
 */

import { motion } from "framer-motion";

import { BEAT, OVERLAY_CARD, Overlay, SP, ScreenVignette } from "./screen-vignette";

export default function AgentVignette({ reduced }: { reduced: boolean }) {
  return (
    <ScreenVignette
      screen="agent"
      // i18n-exempt: describes a screenshot of the product's own screen
      alt="The Ripple research agent console"
      reduced={reduced}
    >
      {/* The agent's reply, sliding up over the console it answers. */}
      <Overlay x={3.9} y={50} className="w-[42%]">
        <motion.div
          className="flex items-start gap-2 rounded-control px-3 py-2.5"
          style={OVERLAY_CARD}
          initial={reduced ? false : { opacity: 0, y: 18 }}
          animate={
            reduced ? { opacity: 1, y: 0 } : { opacity: [0, 1, 1], y: [18, 0, 0] }
          }
          transition={reduced ? { duration: 0 } : { ...BEAT, times: [0, 0.34, 1] }}
        >
          <span
            className="mt-[1px] flex h-4 w-4 shrink-0 items-center justify-center rounded-full"
            style={{ background: SP.ink }}
          >
            <span
              className="block h-1.5 w-1.5 rounded-full"
              style={{ border: `1.5px solid ${SP.primary}` }}
            />
          </span>
          <span
            className="text-[clamp(9px,1vw,12px)] font-medium leading-snug"
            style={{ color: SP.ink }}
          >
            {/* i18n-exempt: a simulated agent answer to the prompt visible in the screenshot beneath it */}
            Found 7 trending Ai tool videos. Added them to Motion.
          </span>
        </motion.div>
      </Overlay>

      {/* The confirm affordance the real agent shows before it writes rows.
          ⚠️ BESIDE the reply, not under it. In the 375 well the reply wraps
          to three lines and anything stacked below it collided with the text;
          to the right, on the same band (the console's own note line), the
          two never meet at any width. */}
      <Overlay x={50} y={52}>
        <motion.span
          className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[clamp(8px,0.85vw,10px)] font-semibold leading-none"
          style={{ background: SP.successTint, color: SP.success }}
          initial={reduced ? false : { opacity: 0, scale: 0.9 }}
          animate={
            reduced
              ? { opacity: 1, scale: 1 }
              : { opacity: [0, 1, 1], scale: [0.9, 1, 1] }
          }
          transition={
            reduced ? { duration: 0 } : { ...BEAT, delay: 0.5, times: [0, 0.4, 1] }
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
          {/* i18n-exempt: the real agent's own confirm affordance, shown in miniature */}
          7 rows written to your planner
        </motion.span>
      </Overlay>
    </ScreenVignette>
  );
}
