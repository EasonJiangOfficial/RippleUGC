import { notFound } from "next/navigation";
import { PlannerBoardHarness } from "./PlannerBoardHarness";

/**
 * Visual-verification harness — the planner BOARD view (kanban by phase).
 * Renders the REAL PlannerBoard against stubbed fixtures. `?state=` picks
 * `populated` (default), `empty`, `loading` or `error`. 404s under
 * NODE_ENV=production. See e2e/visual/README.md.
 */
export default function PlannerBoardHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <PlannerBoardHarness />;
}
