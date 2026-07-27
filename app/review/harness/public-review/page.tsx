"use client";

import { useSearchParams } from "next/navigation";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PublicReviewHarness } from "@/e2e/visual/harness-components/PublicReviewHarness";

/**
 * Visual-verification harness — the ANONYMOUS review page, every state.
 * See `e2e/visual/README.md`.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`. It renders the REAL page against a stubbed `fetch` — never a
 * live query, and the approve/deny POSTs are stubbed too, so a screenshot can
 * never publish to a real social account.
 *
 * `?state=` selects the fixture; see HARNESS_REVIEW_STATES.
 */
function Inner() {
  const state = useSearchParams().get("state") ?? "pending";
  return <PublicReviewHarness state={state} />;
}

export default function PublicReviewHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
