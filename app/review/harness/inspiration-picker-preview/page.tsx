"use client";

import { useSearchParams, notFound } from "next/navigation";
import { Suspense } from "react";
import { InspirationPickerPreviewStates } from "@/e2e/visual/harness-components/InspirationPickerPreviewStates";
import { harnessPickerCase } from "@/e2e/visual/fixtures/picker-preview";

/**
 * Visual-verification harness — the reference-video picker's PREVIEW sub-view
 * after it was migrated onto `VideoDetailBody`, the shared inspiration
 * slide-out body (owner report 2026-07-29: "The slide out should be the
 * same"). See `e2e/visual/README.md` for how this is captured and why the
 * harness exists at all.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`. It renders the REAL panel against a stubbed `fetch` — never a
 * live query, so nothing here reaches a real endpoint or the (production)
 * database.
 *
 * `?case=` selects the fixture — see HARNESS_PICKER_CASES:
 *   `catalogue-preparing` (default) | `catalogue-failed` | `catalogue-grid`
 *   | `campaign-preparing` | `campaign-failed`
 *   | `niche-grid` | `niche-empty` | `niche-none` | `no-campaign`
 *
 * The four newest cases cover the Niche tab and the campaign-scoped empty
 * states; they open on their default tab and expect the capture to click
 * "Niche" / "This campaign" — the same click a user makes.
 */
function Inner() {
  const activeCase = harnessPickerCase(
    useSearchParams().get("case") ?? undefined,
  );
  return <InspirationPickerPreviewStates activeCase={activeCase} />;
}

export default function InspirationPickerPreviewHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
