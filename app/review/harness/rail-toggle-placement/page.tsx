import { Suspense } from "react";
import { notFound } from "next/navigation";

import { RailTogglePlacement } from "@/e2e/visual/harness-components/RailTogglePlacement";

/**
 * Visual-verification harness — where the boosted / normal rail toggle sits on
 * the two compose surfaces. One state per load via `?state=`; see the component
 * for the list. Gated out of production builds.
 */
export default function RailTogglePlacementHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <RailTogglePlacement />
    </Suspense>
  );
}
