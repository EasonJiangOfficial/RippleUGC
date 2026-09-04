"use client";

/**
 * DRIVE — a video landing in the real watched folder.
 *
 * The screenshot is the live Drive auto-post rail: the real folder
 * *"Mohammed Studies — READY"*, its real *"Status: Watching -- last sync just
 * now"*, and the real 09:00–18:00 posting window underneath.
 *
 * ⚠️ THE FILENAME IS THE ONE THE SCREEN ITSELF NAMES. The rail's caption help
 * text on this very screen reads *"my new coffee routine.mp4 becomes the
 * caption ..."*, so that is the file the overlay drops in — and the schedule
 * pill reads 9:00 AM because the window visible below it opens at 09:00.
 * Every number on this card is answerable from the pixels behind it.
 */

import { motion } from "framer-motion";

import { BEAT, OVERLAY_CARD, Overlay, SP, ScreenVignette } from "./screen-vignette";

export default function DriveVignette({ reduced }: { reduced: boolean }) {
  return (
    <ScreenVignette
      screen="drive"
      // i18n-exempt: describes a screenshot of the product's own screen
      alt="Ripple watching a Google Drive folder for new videos"
      reduced={reduced}
    >
      {/* The file arriving in the folder, from off the right edge. */}
      <Overlay x={44} y={48} className="w-[38%]">
        <motion.div
          className="flex items-center gap-2 rounded-control px-2.5 py-2"
          style={{ ...OVERLAY_CARD, borderColor: SP.primary }}
          initial={reduced ? false : { opacity: 0, x: 60 }}
          animate={
            reduced ? { opacity: 1, x: 0 } : { opacity: [0, 1, 1], x: [60, 0, 0] }
          }
          transition={reduced ? { duration: 0 } : { ...BEAT, times: [0, 0.4, 1] }}
        >
          <span
            className="flex h-4 w-4 shrink-0 items-center justify-center rounded-badge"
            style={{ background: "#e8effb" }}
            aria-hidden="true"
          >
            <svg viewBox="0 0 12 12" className="h-2.5 w-2.5">
              <path
                d="M1 3.2A1.2 1.2 0 0 1 2.2 2h4.1a1.2 1.2 0 0 1 1.2 1.2v5.6A1.2 1.2 0 0 1 6.3 10H2.2A1.2 1.2 0 0 1 1 8.8Z"
                fill={SP.primary}
              />
              <path d="M8.6 4.7 11 3.3v5.4L8.6 7.3Z" fill={SP.primary} opacity="0.55" />
            </svg>
          </span>
          <span
            className="truncate text-[clamp(8px,0.85vw,11px)] font-medium"
            style={{ color: SP.ink }}
          >
            {/* i18n-exempt: the exact filename the screen behind it uses as its own example */}
            my new coffee routine.mp4
          </span>
        </motion.div>
      </Overlay>

      {/* What Ripple did about it, with no one asking. */}
      <Overlay x={44} y={76}>
        <motion.span
          className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[clamp(8px,0.85vw,10px)] font-semibold leading-none"
          style={{ background: SP.successTint, color: SP.success }}
          initial={reduced ? false : { opacity: 0, y: 8 }}
          animate={
            reduced ? { opacity: 1, y: 0 } : { opacity: [0, 1, 1], y: [8, 0, 0] }
          }
          transition={
            reduced ? { duration: 0 } : { ...BEAT, delay: 0.55, times: [0, 0.4, 1] }
          }
        >
          <svg viewBox="0 0 10 10" className="h-2.5 w-2.5" aria-hidden="true">
            <circle cx="5" cy="5" r="4" fill="none" stroke={SP.success} strokeWidth="1.3" />
            <path d="M5 2.7V5l1.7 1" fill="none" stroke={SP.success} strokeWidth="1.3" strokeLinecap="round" />
          </svg>
          {/* i18n-exempt: a simulated schedule, inside the 09:00 window the screenshot shows */}
          Scheduled 9:00 AM
        </motion.span>
      </Overlay>
    </ScreenVignette>
  );
}
