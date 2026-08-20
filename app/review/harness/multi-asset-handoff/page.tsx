import { Suspense } from "react";
import { notFound } from "next/navigation";
import { MultiAssetHandoffStates } from "@/e2e/visual/harness-components/MultiAssetHandoffStates";

/**
 * Visual-verification harness — the 2026-08-19 multi-file editor hand-off.
 * One state per load via `?state=`. See the component for the state list.
 * Gated out of production builds, so this route only exists under `next dev`.
 */
export default function MultiAssetHandoffHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <MultiAssetHandoffStates />
    </Suspense>
  );
}
