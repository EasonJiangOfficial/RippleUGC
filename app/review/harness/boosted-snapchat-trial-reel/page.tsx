import { notFound } from "next/navigation";
import { Suspense } from "react";

import { BoostedSnapchatTrialReel } from "@/e2e/visual/harness-components/BoostedSnapchatTrialReel";

/** Visual-verification harness: Boosted Snapchat and Instagram trial reels in the composer. Dev only. */
export default function BoostedSnapchatTrialReelHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return <Suspense><BoostedSnapchatTrialReel /></Suspense>;
}
