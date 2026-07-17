"use client";

/**
 * /dashboard/feedback — "Feedback Received" (redesign Phase 1).
 *
 * A creator-side mirror of the brand approvals/feedback queue
 * (app/brand/approvals/page.tsx): the previously-orphaned aggregate view of
 * every rejection + VA revision-request note addressed to the signed-in
 * creator (gap report §1 P0 line 3 — this data existed per-post but had no
 * in-app list surface). Gated by the layout's
 * `redirectIfCreatorNavLocked("/dashboard/feedback")` (NAV_RULES: locked
 * until the "publish" onboarding step, mirroring /video-feedback and
 * /dashboard/portfolio — no feedback can exist before a first post ships).
 */
import { FeedbackReceivedList } from "@/components/creator/FeedbackReceivedList";

export default function FeedbackReceivedPage() {
  return (
    <div className="max-w-3xl mx-auto px-4 py-8 space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-themed">Feedback Received</h1>
        <p className="text-sm text-themed-muted mt-1">
          Rejections and requested changes from your brands and editors, in
          one place.
        </p>
      </div>
      <FeedbackReceivedList />
    </div>
  );
}
