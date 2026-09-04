"use client";

/**
 * VIGNETTE — THE GOOGLE DRIVE UPLOADER.
 *
 * The real promise, captured verbatim off `/review/harness/drive-autopost-rail`
 * on this branch: *"Drop videos into a Drive folder and Ripple schedules and
 * posts them for you, hands-free."* So the miniature has to show exactly three
 * beats and no more — a folder, a file ARRIVING in it, and a schedule appearing
 * without anybody doing anything. A static folder with files already in it
 * shows the first and last and misses the only one that is the feature.
 *
 * ⚠️ THE NEW ROW SLIDES IN AND THE LIST DOES NOT REFLOW. It is absolutely
 * positioned over a reserved slot rather than inserted into the flex column,
 * because an entering row that pushes its siblings animates `height` on four
 * elements — layout, paint and composite every frame, on six cards at once.
 * The reserved slot means the whole loop is one `transform` and two `opacity`s.
 */

import { motion } from "framer-motion";

import { LOOP, MiniBar, MiniPill, VP } from "./vignette-chrome";

/** The two files already sitting in the folder before the new one lands. */
const SETTLED = [64, 48];

function FileRow({ w }: { w: number }) {
  return (
    <div
      className="flex items-center gap-2 rounded-control px-2.5 py-2"
      style={{ background: VP.paper, border: `1px solid ${VP.hairline}` }}
    >
      <VideoGlyph />
      <MiniBar w={w} tone={0.12} />
      <span className="ms-auto">
        <MiniBar w={26} tone={0.07} />
      </span>
    </div>
  );
}

function VideoGlyph() {
  return (
    <span
      className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-badge"
      style={{ background: "#e8effb" }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 12 12" className="h-[9px] w-[9px]">
        <path d="M1 3.2A1.2 1.2 0 0 1 2.2 2h4.1a1.2 1.2 0 0 1 1.2 1.2v5.6A1.2 1.2 0 0 1 6.3 10H2.2A1.2 1.2 0 0 1 1 8.8Z" fill={VP.primary} />
        <path d="M8.6 4.7 11 3.3v5.4L8.6 7.3Z" fill={VP.primary} opacity="0.55" />
      </svg>
    </span>
  );
}

export default function DriveVignette({ reduced }: { reduced: boolean }) {
  return (
    <div
      className="relative h-full w-full overflow-hidden rounded-card p-4"
      style={{ background: VP.canvas, border: `1px solid ${VP.hairline}` }}
    >
      {/* ── The Drive folder header ─────────────────────────────────── */}
      <div className="mb-3 flex items-center gap-2">
        <span aria-hidden="true">
          <svg viewBox="0 0 16 14" className="h-[15px] w-[17px]">
            <path d="M1 3.1A1.6 1.6 0 0 1 2.6 1.5h3.1l1.3 1.6h5.4A1.6 1.6 0 0 1 14 4.7v6.2a1.6 1.6 0 0 1-1.6 1.6H2.6A1.6 1.6 0 0 1 1 10.9Z" fill="#f0c04a" />
            <path d="M1 5.2h13v5.7a1.6 1.6 0 0 1-1.6 1.6H2.6A1.6 1.6 0 0 1 1 10.9Z" fill="#f7d276" />
          </svg>
        </span>
        <MiniBar w={82} tone={0.16} h={6} />
        <span
          className="ms-auto rounded-full px-2 py-[3px] text-[8px] font-semibold uppercase leading-none tracking-[0.08em]"
          style={{ background: "rgba(9, 9, 11, 0.05)", color: VP.dim }}
        >
          {/* i18n-exempt: a simulated sync state inside a picture of the product */}
          Synced
        </span>
      </div>

      <div className="space-y-1.5">
        {SETTLED.map((w) => (
          <FileRow key={w} w={w} />
        ))}

        {/* ── The reserved slot the new file lands in ──────────────── */}
        <div className="relative h-[34px]">
          <motion.div
            className="absolute inset-0"
            initial={reduced ? false : { x: "115%", opacity: 0 }}
            animate={
              reduced
                ? { x: 0, opacity: 1 }
                : { x: ["115%", "0%", "0%"], opacity: [0, 1, 1] }
            }
            transition={
              reduced
                ? undefined
                : { ...LOOP, duration: 1.5, times: [0, 0.45, 1] }
            }
          >
            <div
              className="flex items-center gap-2 rounded-control px-2.5 py-2"
              style={{
                background: VP.paper,
                border: `1px solid ${VP.primary}`,
                boxShadow: "0 6px 18px -10px rgba(10, 102, 237, 0.45)",
              }}
            >
              <VideoGlyph />
              <MiniBar w={70} tone={0.16} />
              <span className="ms-auto">
                <MiniBar w={26} tone={0.07} />
              </span>
            </div>
          </motion.div>
        </div>
      </div>

      {/* ── The schedule Ripple sets by itself ──────────────────────── */}
      <motion.div
        className="mt-3 flex items-center gap-2"
        initial={reduced ? false : { opacity: 0, y: 6 }}
        animate={
          reduced ? { opacity: 1, y: 0 } : { opacity: [0, 1, 1], y: [6, 0, 0] }
        }
        transition={
          reduced ? undefined : { ...LOOP, duration: 1.2, delay: 0.8, times: [0, 0.4, 1] }
        }
      >
        <MiniPill tint={VP.successTint} ink={VP.success}>
          <svg viewBox="0 0 10 10" className="h-[7px] w-[7px]" aria-hidden="true">
            <circle cx="5" cy="5" r="4" fill="none" stroke={VP.success} strokeWidth="1.4" />
            <path d="M5 2.6V5l1.7 1" fill="none" stroke={VP.success} strokeWidth="1.4" strokeLinecap="round" />
          </svg>
          {/* i18n-exempt: a simulated schedule time inside a picture of the product */}
          <span>Scheduled 9:00 AM</span>
        </MiniPill>
        <MiniBar w={40} tone={0.07} />
      </motion.div>
    </div>
  );
}
