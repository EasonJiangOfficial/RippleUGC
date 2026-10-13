import { notFound } from "next/navigation";

import { PlannerSlideoutCrosspost } from "@/e2e/visual/harness-components/PlannerSlideoutCrosspost";

/** Visual-verification harness: the planner slideout's boosted Facebook switch and YouTube title, deal ON. Dev only. */
export default async function PlannerSlideoutCrosspostHarness({ searchParams }: { searchParams: Promise<{ state?: string }> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const { state } = await searchParams;
  return <PlannerSlideoutCrosspost state={state ?? "new"} />;
}
