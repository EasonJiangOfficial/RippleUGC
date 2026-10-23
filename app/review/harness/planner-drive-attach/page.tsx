import { notFound } from "next/navigation";
import { PlannerSlideoutDriveAttachStates } from "@/e2e/visual/harness-components/PlannerSlideoutDriveAttachStates";

/**
 * Visual-verification harness — PlannerSlideout "Attach from Drive" on a blank
 * draft (owner 2026-10-22: the link cleared and Schedule asked for a Drive
 * link). Renders the REAL component against a stubbed `fetch`; dev-only.
 */
export default function PlannerDriveAttachHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <PlannerSlideoutDriveAttachStates />;
}
