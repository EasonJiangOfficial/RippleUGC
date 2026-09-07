"use client";

/**
 * PORTFOLIO — the public page, painting in.
 *
 * The screenshot is the real public portfolio at `/portfolio/max-creator` —
 * the page a BRAND opens, not the editor the creator fills in. Its figures are
 * this account's real seeded totals: 3.1M total views, 62 videos, 45
 * followers, 5.2% engagement, over the real views-over-time and engagement
 * charts.
 *
 * ⚠️ IT USES THE MASKED REVEAL, AND ONLY TWO OF THE SIX DO. This card and the
 * finances one are the two whose feature IS a page assembling itself, so the
 * wipe is the animation rather than decoration on top of one. Giving all six
 * a reveal would have turned a section into a slideshow.
 *
 * ⚠️ IT MOVED FROM THE TALL CELL TO A WIDE ONE, AND THE CROP IS WHY. As a
 * tall card it held a zoomed fragment of the page — the owner's note was that
 * the "MC" avatar and the heading were cut at the right edge and the first
 * stat tile was chopped. The page's strongest element is a WIDE one: the
 * five-tile stat strip, whole. So the card became 6 columns and short, and the
 * whole strip fits with room around it.
 */

import { motion } from "framer-motion";

import { BEAT, OVERLAY_CARD, Overlay, SP, ScreenVignette } from "./screen-vignette";

export default function PortfolioVignette({ reduced }: { reduced: boolean }) {
  return (
    <ScreenVignette
      screen="portfolio"
      // i18n-exempt: describes a screenshot of the product's own screen
      alt="A Ripple creator's public portfolio page"
      reduced={reduced}
      reveal
    >
      {/* The browser chrome that says PUBLIC — the whole point of the page. */}
      <Overlay x={52} y={4} className="w-[44%]">
        <motion.div
          className="flex items-center gap-2 rounded-full px-2.5 py-1.5"
          style={OVERLAY_CARD}
          initial={reduced ? false : { opacity: 0, y: -10 }}
          animate={
            reduced ? { opacity: 1, y: 0 } : { opacity: [0, 1, 1], y: [-10, 0, 0] }
          }
          transition={reduced ? { duration: 0 } : { ...BEAT, times: [0, 0.3, 1] }}
        >
          <span className="flex shrink-0 gap-1" aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <span
                key={i}
                className="block h-1.5 w-1.5 rounded-full"
                style={{ background: "rgba(9,9,11,0.18)" }}
              />
            ))}
          </span>
          <span className="truncate text-[clamp(7px,0.8vw,10px)] font-medium" style={{ color: SP.muted }}>
            {/* i18n-exempt: the real public URL shape for a creator's portfolio */}
            rippleugc.com/portfolio/max-creator
          </span>
        </motion.div>
      </Overlay>

      {/* ⛔ THE "LINK COPIED" PILL IS GONE. Owner: *"the 'Link copied' pill
          only makes sense next to a real share button — anchor it or drop
          it"*. There is no share button in this crop — the crop is the WORK
          GRID, which is the right focal element for "what a brand sees" — so
          the pill had nothing to be next to and read as a sticker. Dropped
          rather than anchored, because moving the crop to include a share
          button would mean showing less of the work. */}

    </ScreenVignette>
  );
}
