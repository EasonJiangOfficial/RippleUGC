import { notFound } from "next/navigation";

import FeatureCardsHarnessClient from "./FeatureCardsHarnessClient";

/**
 * Visual-verification harness — THE FEATURE CARDS (the section after the
 * checkerboard's white frame).
 *
 * Two copies, for the same reason the checker-flip harness keeps two:
 *
 *   • a SLIDER-driven grid, so any frame of the entrance wave — before, mid,
 *     settled — can be captured by URL (`?p=0.45&hud=0`) instead of by
 *     scrolling to a guessed pixel and hoping the spring is where you wanted;
 *   • the real section below it, scroll-triggered, so the `whileInView`
 *     entrance and the looping vignettes can be watched as a visitor gets
 *     them — which the pinned copy by construction cannot show.
 *
 * ⚠️ THE FULL-BLEED BREAKOUT IS COPIED FROM THE CHECKER-FLIP HARNESS, and its
 * reasoning applies unchanged: every `/review/harness/*` route renders inside
 * `app/review/harness/layout.tsx`, which reproduces AppLayout's authenticated
 * gutter so app captures match production widths. That gutter is correct for
 * app screens and wrong for a landing section, which is edge-to-edge by
 * definition — inside it the grid would be measured against a width the real
 * page never has, and the three-column breakpoint would fire at the wrong
 * viewport.
 *
 * No login, no data, no query. Gated out of production builds like every
 * harness surface.
 */
export const metadata = {
  title: "Feature cards — review harness",
};

export default function FeatureCardsHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return <FeatureCardsHarnessClient />;
}
