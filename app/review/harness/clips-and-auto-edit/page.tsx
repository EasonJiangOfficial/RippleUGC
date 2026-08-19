import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ClipsAndAutoEditStates } from "@/e2e/visual/harness-components/ClipsAndAutoEditStates";

/**
 * Visual-verification harness — the 2026-08-18 clips / auto-editing work.
 * One state per load via `?state=`. See the component for the state list.
 * Gated out of production builds, so this route only exists under `next dev`.
 */
export default function ClipsAndAutoEditHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <ClipsAndAutoEditStates />
    </Suspense>
  );
}
