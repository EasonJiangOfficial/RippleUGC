import { notFound } from "next/navigation";

import { PlannerTrialReel } from "@/e2e/visual/harness-components/PlannerTrialReel";

/** Visual-verification harness: a saved trial reel on a post already sent to Swello (D10). Dev only. */
export default function PlannerTrialReelSentHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return <PlannerTrialReel state="sent" />;
}
