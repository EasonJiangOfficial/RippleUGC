import { notFound } from "next/navigation";
import { HARNESS_SHARE_STATES } from "@/e2e/visual/fixtures/public-review";
import { ReviewLinkShareStates } from "@/e2e/visual/harness-components/ReviewLinkShareStates";

/**
 * Visual-verification harness — the creator-side share affordance, in both of
 * its real mount contexts. See `e2e/visual/README.md`.
 *
 * Gated out of production builds; ships stubbed fixture data only.
 */
export default function ReviewLinkShareHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: brand review link (share affordance)
          </h1>
          <p className="mt-1 text-xs text-themed/50">
            The real <code>ReviewLinkShare</code>, in PlannerSlideout&apos;s and
            PostCard&apos;s wrappers. The URL is a clickable link; the copy
            button reveals on hover and on keyboard focus, and is permanently
            visible on touch pointers and below 640px. The slide-out passes a
            post id, so EXPIRED and NONE offer &ldquo;Get a new link&rdquo; —
            each URL lasts 7 days, the affordance does not expire. REVOKED
            deliberately offers nothing: only the brand can revive a link it
            switched off.
          </p>
        </div>
        <ReviewLinkShareStates cases={HARNESS_SHARE_STATES} />
      </div>
    </div>
  );
}
