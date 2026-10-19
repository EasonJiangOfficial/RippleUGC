import { notFound } from "next/navigation";
import { BoostedTrialReelRefused } from "@/e2e/visual/harness-components/BoostedTrialReelRefused";

/** Visual-verification harness: a refused Boosted trial reel on the post page. Dev only. */
export default function BoostedTrialReelRefusedHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return <BoostedTrialReelRefused />;
}
