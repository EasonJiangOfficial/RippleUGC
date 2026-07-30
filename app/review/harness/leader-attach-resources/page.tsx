import { Suspense } from "react";
import { notFound } from "next/navigation";
import {
  OrgResourceLeaderCourse,
  OrgResourceLeaderRoadmap,
} from "@/e2e/visual/harness-components/OrgResourceLeaderBuilders";

/**
 * Visual-verification harness — the leader-side attachment wiring from #1166,
 * in its real container: the REAL course builder's lesson row and the REAL
 * roadmap builder's add-step form + step-edit row. `?surface=course|roadmap`.
 *
 * Gated out of production builds.
 */
export default async function LeaderAttachResourcesHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ surface?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const surface = (await searchParams).surface === "roadmap" ? "roadmap" : "course";

  return (
    <Suspense fallback={null}>
      {surface === "roadmap" ? <OrgResourceLeaderRoadmap /> : <OrgResourceLeaderCourse />}
    </Suspense>
  );
}
