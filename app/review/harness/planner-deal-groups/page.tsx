import { notFound } from "next/navigation";
import { PlannerDealGroupsBoard } from "@/e2e/visual/harness-components/PlannerDealGroupsBoard";

/**
 * Visual-verification harness — UGC deal groups on the planner: drag to
 * reorder, collapse / expand, persisted per viewer. See e2e/visual/README.md.
 * Renders the REAL PostPlannerTable against stubbed fixtures; 404s under
 * NODE_ENV=production.
 */
export default function PlannerDealGroupsHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return <PlannerDealGroupsBoard />;
}
