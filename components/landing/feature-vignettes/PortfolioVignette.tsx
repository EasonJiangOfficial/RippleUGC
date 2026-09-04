"use client";

/**
 * VIGNETTE — THE CREATOR PORTFOLIO.
 *
 * `/dashboard/portfolio` generates a public one-page site from the videos a
 * creator has already posted, so the miniature is the only one of the six that
 * shows a BROWSER rather than an app screen — the point of the feature is that
 * the output is a page someone else opens. `MiniWindow` supplies the chrome;
 * the URL bar is the affordance that says "public", and it is why this vignette
 * does not just reuse the inspiration rail with different tiles.
 *
 * ⚠️ THE TILES ARE WIDER THAN THE FRAME AND THAT IS THE COMPOSITION, NOT A BUG.
 * Ramp's cards all crop their miniature at the right edge and the bottom; a
 * fully-contained diagram reads as an icon, a cropped one reads as a window
 * onto something bigger. The window is therefore laid out at a width the card
 * cannot fit and the card's `overflow: hidden` does the rest.
 *
 * The loop is the page ASSEMBLING: the hero settles, then the work grid fades
 * up tile by tile — the same beat as a real generated site painting in.
 */

import { motion } from "framer-motion";

import { MiniAvatar, MiniBar, MiniWindow, VP } from "./vignette-chrome";

const TILES = ["#0a66ed", "#002FA7", "#ffb110", "#f64932", "#0a66ed", "#4f7ce0"];

export default function PortfolioVignette({ reduced }: { reduced: boolean }) {
  return (
    <div
      className="relative h-full w-full overflow-hidden rounded-card p-4"
      style={{ background: VP.canvas, border: `1px solid ${VP.hairline}` }}
    >
      {/* Deliberately wider than its frame: the card crops the right edge. */}
      {/* i18n-exempt: a simulated URL inside a picture of the product */}
      <MiniWindow className="w-[118%]" label="ripple.bio/max">
        <div className="p-3">
          {/* ── The portfolio hero ─────────────────────────────────── */}
          <motion.div
            className="mb-3 flex items-center gap-2"
            initial={reduced ? false : { opacity: 0, y: 6 }}
            animate={
              reduced
                ? { opacity: 1, y: 0 }
                : { opacity: [0, 1, 1], y: [6, 0, 0] }
            }
            transition={
              reduced
                ? undefined
                : { duration: 1.6, repeat: Infinity, repeatDelay: 2.4, times: [0, 0.3, 1] }
            }
          >
            {/* i18n-exempt: a simulated creator initial */}
            <MiniAvatar seed="M" size={22} />
            <div className="space-y-1">
              <MiniBar w={64} tone={0.18} h={6} />
              <MiniBar w={44} tone={0.08} h={4} />
            </div>
            <span
              className="ms-auto rounded-full px-2 py-[3px] text-[8px] font-semibold leading-none"
              style={{ background: VP.klein, color: "#ffffff" }}
            >
              {/* i18n-exempt: a simulated contact button inside a picture of the product */}
              Hire
            </span>
          </motion.div>

          {/* ── The work grid, painting in tile by tile ─────────────── */}
          <div className="grid grid-cols-3 gap-1.5">
            {TILES.map((tint, i) => (
              <motion.span
                key={i}
                className="block aspect-[9/13] rounded-badge"
                style={{
                  background: `linear-gradient(155deg, ${tint}, ${tint}55)`,
                }}
                initial={reduced ? false : { opacity: 0, scale: 0.92 }}
                animate={
                  reduced
                    ? { opacity: 1, scale: 1 }
                    : { opacity: [0, 1, 1], scale: [0.92, 1, 1] }
                }
                transition={
                  reduced
                    ? undefined
                    : {
                        duration: 1.8,
                        repeat: Infinity,
                        repeatDelay: 2.2,
                        delay: 0.3 + i * 0.07,
                        times: [0, 0.28, 1],
                        ease: [0.22, 1, 0.36, 1],
                      }
                }
              />
            ))}
          </div>
        </div>
      </MiniWindow>
    </div>
  );
}
