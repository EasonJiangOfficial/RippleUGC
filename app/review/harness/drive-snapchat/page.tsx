import { notFound } from "next/navigation";

import { DriveTrialReel } from "@/e2e/visual/harness-components/DriveTrialReel";

/** Visual-verification harness: a Boosted Drive folder posting to Snapchat. Dev only. */
export default function DriveSnapchatHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return <DriveTrialReel snapchat />;
}
