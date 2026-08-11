import { notFound } from "next/navigation";
import { PlannerSlideoutUgcDealPicker } from "@/e2e/visual/harness-components/PlannerSlideoutUgcDealPicker";

/**
 * Visual-verification harness — the slide-out's "UGC Deal" campaign picker
 * (2026-08-10).
 *
 * Renders the REAL `PlannerSlideout` with no pre-bound campaign, which is the
 * only state that shows the Radix `Select`. Exists so a real browser can prove
 * the portalled dropdown actually PAINTS above the slide-out panel — jsdom
 * cannot, because it has no stacking contexts and no hit-testing.
 *
 * Gated out of production builds (`next build` / `next start` / every Vercel
 * deploy run with NODE_ENV=production), so this route only exists under
 * `next dev`.
 */
export default function PlannerUgcDealPickerHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <PlannerSlideoutUgcDealPicker />;
}
