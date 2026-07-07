import { notFound } from "next/navigation";
import { SAPIENT_FEEDBACK_ENABLED } from "@/lib/feature-flags";
import { redirectIfCreatorNavLocked } from "@/lib/creator/require-onboarding-nav";
import { VideoFeedback } from "@/components/sapient/VideoFeedback";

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
  if (!SAPIENT_FEEDBACK_ENABLED) notFound();
  await redirectIfCreatorNavLocked("/video-feedback");
  return <VideoFeedback />;
}
