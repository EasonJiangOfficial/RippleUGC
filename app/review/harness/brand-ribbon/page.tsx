import { notFound } from "next/navigation";

import BrandRibbon from "@/components/landing/BrandRibbon";

/**
 * Visual-verification harness — THE BRAND RIBBON.
 *
 * Renders the section alone, with a strip of ordinary page above and below it
 * so the scroll track has somewhere to start and somewhere to hand off to:
 * the whole point of the section is what it does BETWEEN two other sections,
 * and a capture of it in isolation cannot show that.
 *
 * ⚠️ THE FULL-BLEED BREAKOUT IS HERE AND NOT IN THE COMPONENT. Every
 * `/review/harness/*` route renders inside `app/review/harness/layout.tsx`,
 * which reproduces AppLayout's authenticated gutter (`max-w-[1600px]` plus
 * responsive padding) so harness captures match production widths. That gutter
 * is correct for app screens and wrong for a landing section, which is
 * edge-to-edge by definition — inside it the Klein ground would stop short of
 * the viewport and the ribbon would be measured against a width the real page
 * never has. So this page steps back out of it with the usual
 * `w-screen`/50%-margin trick. The physical `left`/`margin-left` utilities that
 * needs are fine HERE and would not be fine in the component:
 * `__tests__/design/editor-logical-utilities.test.ts` scans
 * `components/landing`, which an Urdu visitor sees mirrored, and does not scan
 * `app/review`, which no visitor sees at all.
 *
 * Gated out of production builds like every harness surface. It holds no data
 * and makes no query.
 */
export const metadata = {
  title: "Brand ribbon — review harness",
};

export default function BrandRibbonHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="relative left-1/2 -ml-[50vw] w-screen">
      {/* ⚠️ TALLER THAN THE SECTION'S OVERLAP, ON PURPOSE. `BrandRibbon` carries
          a negative top margin of one pinned frame (`100svh - nav-height`) so
          that on the real page it pins on the exact pixel the section above it
          unpins. A lead-in shorter than that overlap would put the ribbon's box
          above the top of this page and make its scroll track start off the
          document, which no capture would represent. 140svh clears it at any
          viewport. */}
      <div className="flex h-[140svh] items-end justify-center bg-[#08090C] pb-10">
        <p className="text-sm text-themed-dim">
          Section above — scroll down to pin the ribbon.
        </p>
      </div>

      <BrandRibbon />

      <div className="flex h-[80svh] items-start justify-center bg-[#08090C] pt-10">
        <p className="text-sm text-themed-dim">
          Section below — the ribbon should have dived out of frame by here.
        </p>
      </div>
    </div>
  );
}
