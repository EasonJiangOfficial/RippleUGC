import { Suspense } from "react";
import { notFound } from "next/navigation";

import { BoostedPlanLapse } from "@/e2e/visual/harness-components/BoostedPlanLapse";

/**
 * Visual-verification harness — a boosted UGC deal the plan no longer covers
 * (owner, 2026-10-19). One state per load via `?state=`. Gated out of
 * production builds: this route only renders under `next dev`.
 */
export default function BoostedPlanLapseHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <BoostedPlanLapse />
    </Suspense>
  );
}
