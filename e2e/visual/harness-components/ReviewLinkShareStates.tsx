"use client";

/**
 * Visual harness for the REAL `components/posts/ReviewLinkShare.tsx` —
 * imported, not copied. It is purely presentational (props in, no fetch), so
 * nothing needs stubbing: this is full fidelity to the shipped component.
 *
 * The two containers below reproduce the real mount contexts verbatim so
 * wrapping, truncation and the hover-reveal are judged where they actually
 * live:
 *
 *  - SLIDE-OUT (`variant="detail"`): `PlannerSlideout` renders it directly
 *    under the video block, inside the panel's `p-4 space-y-4` column. The
 *    real panel is `max-w-md` (448px) — narrow enough that a ~60-character URL
 *    MUST truncate, which is the case the copy-the-full-url guarantee exists
 *    for.
 *  - POST CARD (`variant="card"`): `PostCard` renders it in the card's footer
 *    row, full width, capped at `max-w-xl` by the component itself.
 */
import { ReviewLinkShare } from "@/components/posts/ReviewLinkShare";
import type { ReviewLinkSurface } from "@/lib/review-link/types";

export interface ShareCase {
  readonly label: string;
  readonly note: string;
  readonly link: ReviewLinkSurface;
}

export function ReviewLinkShareStates({
  cases,
}: {
  cases: readonly ShareCase[];
}) {
  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-themed">
          Slide-out (variant=&quot;detail&quot;)
        </h2>
        {/* `min-w-0` on the grid ITEMS is load-bearing, not decoration: a grid
            item defaults to `min-width: auto`, so the `max-w-md` panel inside
            forces the auto-sized track to 448px and the whole column overflows
            a 390px viewport — which would clip the copy button out of the very
            screenshot that exists to prove it is reachable there. */}
        <div className="grid gap-4 sm:grid-cols-2">
          {cases.map((c) => (
            <div key={`detail-${c.label}`} className="min-w-0 space-y-1.5">
              <div className="text-xs font-medium text-themed">{c.label}</div>
              <div className="text-[11px] text-themed-dim">{c.note}</div>
              {/* PlannerSlideout's real panel width + padding. */}
              <div className="w-full max-w-md rounded-2xl surface-card p-4">
                <div className="space-y-4">
                  <div className="rounded-xl bg-black/80 aspect-[9/16] max-h-56 w-32" />
                  <ReviewLinkShare link={c.link} variant="detail" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-themed">
          Post card (variant=&quot;card&quot;)
        </h2>
        <div className="space-y-3">
          {cases.map((c) => (
            <div key={`card-${c.label}`} className="space-y-1.5">
              <div className="text-xs font-medium text-themed">{c.label}</div>
              <div className="rounded-2xl surface-card p-4">
                <ReviewLinkShare link={c.link} variant="card" />
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
