import { notFound } from "next/navigation";
import { PlannerSlideoutReferenceCaption } from "@/e2e/visual/harness-components/PlannerSlideoutReferenceCaption";

/**
 * Visual-verification harness — the slide-out right after a reference video is
 * attached (owner, 2026-10-23: the caption only changed after a reopen).
 *
 * Renders the REAL `PlannerSlideout` and the REAL `InspirationPickerPanel`
 * against a stubbed `fetch`; nothing here queries a database. Gated out of
 * production builds, so this route only exists under `next dev`.
 */
export default function PlannerReferenceCaptionHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <PlannerSlideoutReferenceCaption />;
}
