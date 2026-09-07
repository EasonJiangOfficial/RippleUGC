import { Suspense } from "react";
import { notFound } from "next/navigation";

import { DriveAutoPostRail } from "@/e2e/visual/harness-components/DriveAutoPostRail";

/**
 * Visual-verification harness — the Google Drive auto-post panel's rail toggle,
 * its rail-following account list, and the daily posting-hours control. One
 * state per load via `?state=boosted|normal|plain`. Gated out of production.
 */
export default function DriveAutoPostRailHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <DriveAutoPostRail />
    </Suspense>
  );
}
