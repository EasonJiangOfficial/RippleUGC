import { notFound } from "next/navigation";
import { PlannerSlideoutRemoveVideoStates } from "@/e2e/visual/harness-components/PlannerSlideoutRemoveVideoStates";

/**
 * Visual-verification harness — PlannerSlideout "Remove uploaded video",
 * defect-2 (Grok PR #1156-#1160 review: the X button only cleared local
 * state, leaving the video attached server-side and its public review URL
 * live). See `e2e/visual/README.md` for how this is captured and
 * PlannerSlideoutRemoveVideoStates for the fixture + stubbed transport.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders
 * under `next dev`. Renders the REAL component against a stubbed `fetch` —
 * never a live query, never the (production) database.
 */
export default function PlannerRemoveVideoHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <PlannerSlideoutRemoveVideoStates />;
}
