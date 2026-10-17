import { notFound } from "next/navigation";
import { PlannerViewerDealGroups } from "@/e2e/visual/harness-components/PlannerViewerDealGroups";

/**
 * Visual-verification harness — deal-group reorder + collapse on the VA /
 * editor planner (PlannerViewerBoard). Stubbed fixtures; 404s in production.
 */
export default function PlannerViewerDealGroupsHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return <PlannerViewerDealGroups />;
}
