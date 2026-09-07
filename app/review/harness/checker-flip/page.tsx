import { notFound } from "next/navigation";

import CheckerFlipHarnessClient from "./CheckerFlipHarnessClient";

/**
 * Visual-verification harness — THE CHECKER FLIP (the 3→4 transition).
 *
 * Two copies of the section, because it has two things worth proving and
 * neither one proves the other:
 *
 *   • a SLIDER-driven static frame, so any progress between 0 and 1 can be
 *     captured by URL (`?p=0.45&hud=0`) instead of by scrolling to a guessed
 *     pixel offset;
 *   • the real SCROLL-driven section between a blue strip and a white one, so
 *     the pin handoff at each edge can be watched — which is the whole reason
 *     the section exists and is invisible in an isolated capture.
 *
 * ⚠️ THE FULL-BLEED BREAKOUT LIVES IN THE CLIENT FILE, NOT IN THE COMPONENT,
 * for the reason recorded in the brand-ribbon harness: every `/review/harness/*`
 * route renders inside `app/review/harness/layout.tsx`, which reproduces
 * AppLayout's authenticated gutter so harness captures match production widths.
 * That gutter is correct for app screens and wrong for a landing section, which
 * is edge-to-edge by definition — inside it the Klein ground would stop short
 * of the viewport and the grid would be measured against a width the real page
 * never has.
 *
 * Gated out of production builds like every harness surface. It holds no data
 * and makes no query.
 */
export const metadata = {
  title: "Checker flip — review harness",
};

export default function CheckerFlipHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return <CheckerFlipHarnessClient />;
}
