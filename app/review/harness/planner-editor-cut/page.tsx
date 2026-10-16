import { notFound } from "next/navigation";
import { PlannerSlideoutEditorCut } from "@/e2e/visual/harness-components/PlannerSlideoutEditorCut";

/**
 * Visual-verification harness: a target-less planner draft whose editor
 * delivered the cut. "Use this video" must make that cut the form's final
 * video (owner 2026-10-15: "if I hit use video that si the final video file").
 *
 * Renders the REAL `PlannerSlideout` against a stubbed `fetch`. Gated out of
 * production builds, so this route only exists under `next dev`.
 */
export default function PlannerEditorCutHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <PlannerSlideoutEditorCut />;
}
