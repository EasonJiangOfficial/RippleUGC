import { notFound } from "next/navigation";

import { PlannerTrialReel } from "@/e2e/visual/harness-components/PlannerTrialReel";

/** Visual-verification harness: the planner create form's Boosted trial reel. Dev only. */
export default function PlannerTrialReelHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return <PlannerTrialReel state="new" />;
}
