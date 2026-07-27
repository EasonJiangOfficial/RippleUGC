import { notFound } from "next/navigation";
import { PlannerReviewLinkRows } from "@/e2e/visual/harness-components/PlannerReviewLinkRows";

/**
 * Visual-verification harness — the review link on the planner's Ripple rows.
 * See `e2e/visual/README.md` for how this is captured and why it exists.
 *
 * Renders the REAL `PostPlannerTable` against stubbed fixture data (its `fetch`
 * is stubbed in the browser), so nothing here queries a database. Gated out of
 * production builds: `next build` / `next start` / every Vercel deploy run with
 * NODE_ENV=production, so this route only exists under `next dev`.
 */
export default function PlannerReviewLinkHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-4">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: review link on every Ripple row with a video
          </h1>
          <p className="mt-1 text-xs text-themed/50">
            The real <code>PostPlannerTable</code>. The &ldquo;Review link&rdquo;
            label is always visible (it is the creator&apos;s indicator that a
            public URL exists for their video); the copy button reveals on row
            hover and on keyboard focus, and is permanently visible on touch
            pointers and below 640px. A LIVE link is blue and clickable; a row
            whose 7 days lapsed (or that never got a token) shows the same label
            dimmed and mints a fresh link when copied — the ruling is about
            rows, not about a token&apos;s lifecycle. Only REVOKED stays a dead
            marker, and a row with no video shows nothing at all.
          </p>
        </div>
        <PlannerReviewLinkRows />
      </div>
    </div>
  );
}
