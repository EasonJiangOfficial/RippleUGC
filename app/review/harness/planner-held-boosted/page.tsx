"use client";

import { notFound } from "next/navigation";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { PlannerHeldBoostedStates } from "@/e2e/visual/harness-components/PlannerHeldBoostedStates";

/**
 * Visual-verification harness: a Boosted post that is HELD, at Swello, or
 * refused (spec 2.7, B8, B13). See `PlannerHeldBoostedStates` for the
 * `?state=` values.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`, against a stubbed `fetch` and never a database.
 */
function Inner() {
  const state = useSearchParams().get("state") ?? "board";
  return <PlannerHeldBoostedStates state={state} />;
}

export default function PlannerHeldBoostedHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
