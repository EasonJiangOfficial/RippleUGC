"use client";

/**
 * VIGNETTE — THE INSPIRATION LIBRARY.
 *
 * A miniature of `/inspiration`: a rail of trending vertical videos with a
 * view count under each and a "Trending" marker over the shelf. The thumbnails
 * are 9:16 because every video in this product is, and getting that ratio
 * wrong is the single detail that would make the miniature stop looking like
 * Ripple.
 *
 * ⚠️ NO REAL THUMBNAILS. Six `<img>` requests per card, on a section that
 * mounts six cards, is 36 requests for decoration on a landing page — and the
 * inspiration library's real thumbnails are third-party CDN URLs that expire.
 * The tiles are gradients in the app's own accent hues instead: no network, no
 * 404, no layout shift, and nothing to keep in sync.
 *
 * The loop is a slow horizontal drift plus one tile lifting, which is what a
 * shelf of fresh results looks like without becoming a carousel that a visitor
 * feels they have to wait for.
 */

import { motion } from "framer-motion";

import { MiniBar, VP } from "./vignette-chrome";

/** Gradient pairs drawn from the app's accent tokens, plus a view figure. */
const TILES: { from: string; to: string; views: string }[] = [
  { from: "#0a66ed", to: "#5aa2f7", views: "2.6K" },
  { from: "#002FA7", to: "#4f7ce0", views: "1.1K" },
  { from: "#ffb110", to: "#ffd479", views: "884" },
  { from: "#f64932", to: "#ff9a86", views: "3.2K" },
];

export default function InspirationVignette({ reduced }: { reduced: boolean }) {
  return (
    <div
      className="relative h-full w-full overflow-hidden rounded-card p-4"
      style={{ background: VP.canvas, border: `1px solid ${VP.hairline}` }}
    >
      {/* ── The shelf header ────────────────────────────────────────── */}
      <div className="mb-3 flex items-center gap-2">
        <span
          className="inline-flex items-center gap-1 rounded-full px-2 py-[3px] text-[8px] font-semibold uppercase leading-none tracking-[0.08em]"
          style={{ background: "#fdeacb", color: "#8a5a00" }}
        >
          <svg viewBox="0 0 10 10" className="h-[7px] w-[7px]" aria-hidden="true">
            <path d="M1 8 3.4 4.6 5.6 6.2 9 1.8" fill="none" stroke="#8a5a00" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {/* i18n-exempt: a simulated shelf label inside a picture of the product */}
          Trending
        </span>
        <MiniBar w={58} tone={0.1} />
        <span className="ms-auto">
          <MiniBar w={20} tone={0.07} />
        </span>
      </div>

      {/* ── The rail. Drifts slowly; the third tile lifts on the beat. ── */}
      <motion.div
        className="flex gap-2"
        initial={false}
        animate={reduced ? { x: 0 } : { x: [0, -18, 0] }}
        transition={
          reduced
            ? undefined
            : { duration: 7, repeat: Infinity, ease: "easeInOut" }
        }
      >
        {TILES.map((tile, i) => (
          <motion.div
            key={tile.views}
            className="w-[52px] shrink-0"
            initial={false}
            animate={
              reduced || i !== 2
                ? { y: 0, scale: 1 }
                : { y: [0, -5, 0], scale: [1, 1.04, 1] }
            }
            transition={
              reduced || i !== 2
                ? undefined
                : { duration: 1.4, repeat: Infinity, repeatDelay: 2.4, ease: "easeInOut" }
            }
          >
            <div
              className="mb-1.5 aspect-[9/16] w-full rounded-badge"
              style={{
                background: `linear-gradient(150deg, ${tile.from}, ${tile.to})`,
                boxShadow:
                  i === 2 ? "0 8px 20px -12px rgba(9, 9, 11, 0.5)" : undefined,
              }}
            />
            <div className="flex items-center gap-1">
              <svg viewBox="0 0 12 8" className="h-[6px] w-[9px] shrink-0" aria-hidden="true">
                <path d="M1 4s2-3 5-3 5 3 5 3-2 3-5 3-5-3-5-3Z" fill="none" stroke={VP.dim} strokeWidth="1.2" />
                <circle cx="6" cy="4" r="1.3" fill={VP.dim} />
              </svg>
              {/* i18n-exempt: a simulated view count inside a picture of the product */}
              <span
                className="text-[8px] font-semibold tabular-nums"
                style={{ color: VP.muted }}
              >
                {tile.views}
              </span>
            </div>
          </motion.div>
        ))}
      </motion.div>

      {/* ── The transcribe row the library appends, cropped by the frame ── */}
      <div
        className="mt-3 flex items-center gap-2 rounded-t-control px-2.5 py-2"
        style={{
          background: VP.paper,
          border: `1px solid ${VP.hairline}`,
          borderBottom: "none",
        }}
      >
        <span
          className="flex h-[16px] w-[16px] shrink-0 items-center justify-center rounded-badge"
          style={{ background: "#e8effb" }}
        >
          <span className="block h-[6px] w-[2px] rounded-full" style={{ background: VP.primary }} />
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <MiniBar w="72%" tone={0.11} h={4} />
          <MiniBar w="48%" tone={0.07} h={4} />
        </div>
      </div>
    </div>
  );
}
