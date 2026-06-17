import { notFound } from "next/navigation";
import { SAPIENT_FEEDBACK_ENABLED } from "@/lib/feature-flags";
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
export default function VideoFeedbackPage() {
  if (!SAPIENT_FEEDBACK_ENABLED) notFound();
  return <VideoFeedback />;
}
