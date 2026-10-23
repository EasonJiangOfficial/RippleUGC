"use client";

/**
 * PLANNER — a post dropping into the real queue.
 *
 * The screenshot is the live planner at `/posts?tab=planner`: the real
 * *"UP NEXT"* group, real rows reading *"Queued — seed:onboarding deal"* and
 * *"Queued — Meshy Ai"*, their real *"Not started"* status chips.
 *
 * ⚠️ THE ROW THAT LANDS NAMES A DEAL THIS ACCOUNT ACTUALLY HAS. "Voice Cursor"
 * is one of the seeded creator's five real UGC deals and appears by name on
 * `/finances` in the same seed. Inventing a brand for the overlay would have
 * been the one detail on this card that a visitor could not verify by opening
 * the product.
 */

import { motion } from "framer-motion";

import { BEAT, OVERLAY_CARD, Overlay, SP, ScreenVignette } from "./screen-vignette";

export default function PlannerVignette({ reduced }: { reduced: boolean }) {
  return (
    <ScreenVignette
      screen="planner"
      // i18n-exempt: describes a screenshot of the product's own screen
      alt="The Ripple post planner queue"
      reduced={reduced}
    >
      {/* The new post, dropping into the top of the queue. */}
      <Overlay x={3} y={25.5} className="w-[94%]">
        <motion.div
          className="flex items-center gap-2.5 rounded-control px-3 py-2"
          style={{ ...OVERLAY_CARD, borderColor: SP.primary }}
          initial={reduced ? false : { opacity: 0, y: -22, scale: 0.97 }}
          animate={
            reduced
              ? { opacity: 1, y: 0, scale: 1 }
              : { opacity: [0, 1, 1], y: [-22, 0, 0], scale: [0.97, 1, 1] }
          }
          transition={
            reduced
              ? { duration: 0 }
              : { ...BEAT, times: [0, 0.36, 1], ease: [0.22, 1.5, 0.36, 1] }
          }
        >
          <span
            className="block h-2 w-2 shrink-0 rounded-full"
            style={{ background: SP.ink }}
          />
          <span className="min-w-0 flex-1 truncate text-[clamp(8px,0.9vw,11px)] font-semibold" style={{ color: SP.ink }}>
            {/* i18n-exempt: names one of the seeded account's real UGC deals */}
            Queued &mdash; Voice Cursor
          </span>
          <span
            className="shrink-0 rounded-badge px-1.5 py-[3px] text-[clamp(7px,0.7vw,9px)] font-medium leading-none"
            style={{ background: "rgba(9,9,11,0.06)", color: SP.muted }}
          >
            {/* i18n-exempt: the planner's own status label, as shown in the screenshot */}
            Not started
          </span>
          <span className="shrink-0 text-[clamp(7px,0.75vw,10px)] font-medium tabular-nums" style={{ color: SP.muted }}>
            {/* i18n-exempt: a simulated slot time, in the planner's own format */}
            Sep 3, 9:00 AM
          </span>
        </motion.div>
      </Overlay>
    </ScreenVignette>
  );
}
