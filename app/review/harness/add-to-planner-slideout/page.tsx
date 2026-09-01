"use client";

import { useSearchParams } from "next/navigation";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AddToPlannerSlideoutStates } from "@/e2e/visual/harness-components/AddToPlannerSlideoutStates";
import type { HarnessPlannerCaseId } from "@/e2e/visual/fixtures/add-to-planner-slideout";

/**
 * Visual-verification harness — AddToPlannerSlideout, verifying the SCRIPT
 * block's move into the right-hand insights column (directly beneath
 * VideoInsightsPanel's POST DETAILS). See `e2e/visual/README.md` for how this
 * is captured and why it exists.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`. It renders the REAL component against a stubbed `fetch` —
 * never a live query, and every endpoint the tree touches (campaigns,
 * insights, the video play probe) is stubbed in the browser, so nothing here
 * ever reaches a real endpoint or the (production) database.
 *
 * `?case=` selects the fixture: `stored-script` (default) | `no-script` |
 * `long-script` | `instagram-link` | `tiktok-link` | `no-post-url` — see
 * HARNESS_PLANNER_CASES. The last three cover the POST DETAILS "View on
 * <Platform>" link added for the owner's 2026-09-01 ask.
 */
function Inner() {
  const caseId = (useSearchParams().get("case") ??
    "stored-script") as HarnessPlannerCaseId;
  return <AddToPlannerSlideoutStates caseId={caseId} />;
}

export default function AddToPlannerSlideoutHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
