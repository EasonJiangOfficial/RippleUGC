import { notFound } from "next/navigation";
import { PlannerPropertiesHarness } from "@/e2e/visual/harness-components/PlannerPropertiesHarness";
export default function PlannerPropertiesPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <PlannerPropertiesHarness />;
}
