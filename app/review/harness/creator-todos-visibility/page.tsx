import { Suspense } from "react";
import { notFound } from "next/navigation";

import { CreatorTodosVisibility } from "@/e2e/visual/harness-components/CreatorTodosVisibility";

/**
 * Visual-verification harness — the To-dos / Weekly-goals panel with and
 * without an org membership (`?world=solo|org`). Gated out of production
 * builds; this route only renders under `next dev`.
 */
export default function CreatorTodosVisibilityHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <CreatorTodosVisibility />
    </Suspense>
  );
}
