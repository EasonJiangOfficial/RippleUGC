import { notFound } from "next/navigation";

import { DriveTrialReel } from "@/e2e/visual/harness-components/DriveTrialReel";

/** Visual-verification harness: the Drive folder's Boosted trial reel. Dev only. */
export default function DriveTrialReelHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return <DriveTrialReel />;
}
