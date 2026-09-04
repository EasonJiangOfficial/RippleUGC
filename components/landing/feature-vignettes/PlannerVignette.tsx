"use client";

/**
 * VIGNETTE — THE POST PLANNER, a week filling itself in.
 *
 * A miniature of `components/posts/PostCalendar.tsx`: weekday initials across
 * the top, hairline cells under them, and scheduled posts dropping into the
 * slots they belong to. The chips carry the platform tint the real board uses
 * (`--color-instagram`, and the indigo the repo assigns TikTok in
 * `--color-tiktok-accent`), because that colour is the only thing on the real
 * board a visitor could read at this size.
 *
 * ⚠️ THE DROPS ARE STAGGERED BY SLOT, NOT BY INDEX. A planner fills across the
 * week, so the delay is a function of the chip's COLUMN; two chips in the same
 * column arrive together, one above the other, which is what "two posts that
 * day" looks like. Ordering by array index instead produced a diagonal that
 * read as a wave — competing with the section's own entrance wave, ten pixels
 * away, at the same moment.
 */

import { motion } from "framer-motion";

import { VP } from "./vignette-chrome";

/** Weekday initials. i18n-exempt: single glyphs, the `WORDLESS` class. */
const DAYS = ["M", "T", "W", "T", "F", "S", "S"];

/** col (0-6), row (0-2), tint. Two posts on Wednesday, as a real week has. */
const CHIPS: { col: number; row: number; tint: string }[] = [
  { col: 0, row: 0, tint: "#E1306C" },
  { col: 2, row: 0, tint: "#6366f1" },
  { col: 2, row: 1, tint: "#E1306C" },
  { col: 4, row: 0, tint: "#6366f1" },
  { col: 5, row: 1, tint: "#E1306C" },
];

const ROWS = 3;

export default function PlannerVignette({ reduced }: { reduced: boolean }) {
  return (
    <div
      className="relative h-full w-full overflow-hidden rounded-card p-4"
      style={{ background: VP.canvas, border: `1px solid ${VP.hairline}` }}
    >
      {/* ── Weekday header ──────────────────────────────────────────── */}
      <div className="mb-1.5 grid grid-cols-7 gap-1">
        {DAYS.map((d, i) => (
          <span
            key={i}
            className="text-center text-[8px] font-semibold uppercase tracking-[0.08em]"
            style={{ color: VP.dim }}
          >
            {d}
          </span>
        ))}
      </div>

      {/* ── The grid, with the chips laid over their own cells ──────── */}
      <div className="grid grid-cols-7 gap-1">
        {Array.from({ length: 7 * ROWS }, (_, i) => (
          <div
            key={i}
            className="h-[26px] rounded-badge"
            style={{ background: VP.paper, border: `1px solid ${VP.hairline}` }}
          />
        ))}
      </div>

      {/* The chips are a second grid stacked exactly on the first, so a chip
          never changes the size of the cell it lands in. */}
      <div
        className="pointer-events-none absolute inset-x-4 grid grid-cols-7 gap-1"
        style={{ top: "calc(1rem + 18px)" }}
        aria-hidden="true"
      >
        {Array.from({ length: 7 * ROWS }, (_, i) => {
          const col = i % 7;
          const row = Math.floor(i / 7);
          const chip = CHIPS.find((c) => c.col === col && c.row === row);
          return (
            <div key={i} className="h-[26px] p-[3px]">
              {chip ? (
                <motion.span
                  className="flex h-full w-full items-center gap-[3px] rounded-badge px-1"
                  style={{ background: `${chip.tint}1f` }}
                  initial={reduced ? false : { opacity: 0, y: -12, scale: 0.9 }}
                  animate={
                    reduced
                      ? { opacity: 1, y: 0, scale: 1 }
                      : { opacity: [0, 1, 1], y: [-12, 0, 0], scale: [0.9, 1, 1] }
                  }
                  transition={
                    reduced
                      ? undefined
                      : {
                          duration: 1.6,
                          repeat: Infinity,
                          repeatDelay: 2.2,
                          delay: chip.col * 0.11,
                          times: [0, 0.28, 1],
                          ease: [0.22, 1.6, 0.36, 1],
                        }
                  }
                >
                  <span
                    className="block h-[9px] w-[2px] shrink-0 rounded-full"
                    style={{ background: chip.tint }}
                  />
                  <span
                    className="block h-[3px] flex-1 rounded-full"
                    style={{ background: `${chip.tint}80` }}
                  />
                </motion.span>
              ) : null}
            </div>
          );
        })}
      </div>

      {/* ── The board's footer row, cropped by the frame ────────────── */}
      <div
        className="mt-3 flex items-center gap-2 rounded-t-control px-2.5 py-2"
        style={{
          background: VP.paper,
          border: `1px solid ${VP.hairline}`,
          borderBottom: "none",
        }}
      >
        <span
          className="block h-[6px] w-[6px] rounded-full"
          style={{ background: VP.success }}
        />
        {/* i18n-exempt: a simulated queue count inside a picture of the product */}
        <span className="text-[9px] font-semibold tabular-nums" style={{ color: VP.ink }}>
          12
        </span>
        <span className="block h-[4px] w-[46px] rounded-full" style={{ background: "rgba(9,9,11,0.08)" }} />
        <span className="ms-auto block h-[4px] w-[24px] rounded-full" style={{ background: "rgba(9,9,11,0.06)" }} />
      </div>
    </div>
  );
}
