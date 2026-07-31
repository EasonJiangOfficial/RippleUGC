/**
 * ⚠️ TEMPORARILY DISABLED (UI cleanup batch 2): the AI Video Feedback
 * feature's UI entry points are closed pending re-enable — this route now
 * redirects to /posts/create. The original page body is commented out below,
 * NOT deleted (the API keeps its own plan/cap gates; only the UI entry
 * closes). Re-enabling = restore the commented imports + body.
 */
import { redirect } from "next/navigation";
// import { notFound } from "next/navigation";
// import { SAPIENT_FEEDBACK_ENABLED } from "@/lib/feature-flags";
// import { redirectIfCreatorNavLocked } from "@/lib/creator/require-onboarding-nav";
// import { VideoFeedback } from "@/components/sapient/VideoFeedback";

export const metadata = {
  title: "AI Video Feedback — RippleUGC",
  description: "Brain-response feedback on your videos before you post.",
};

/**
 * Creator "Video AI" page. Flag-gated (404 when off). The client component
 * enforces the Mac-only gate + drives the scan flow; the API enforces the
 * MAX-plan gate + monthly cap.
 */
export default async function VideoFeedbackPage() {
  // Disabled pending re-enable — restore the original body below when the
  // AI Video Feedback feature comes back.
  redirect("/posts/create");
  // if (!SAPIENT_FEEDBACK_ENABLED) notFound();
  //
  // Deliberately left commented, not a bug: the unconditional redirect above
  // means this route is fully closed to everyone right now, independent of
  // onboarding-roadmap lock state — restoring only this guard without the
  // rest of the body would be a no-op. Restore it together with the return
  // below when the feature comes back; NAV_RULES still lists "/video-feedback"
  // (lib/creator/onboarding-roadmap-shared.ts) for exactly that day.
  // await redirectIfCreatorNavLocked("/video-feedback");
  // return <VideoFeedback />;
}
