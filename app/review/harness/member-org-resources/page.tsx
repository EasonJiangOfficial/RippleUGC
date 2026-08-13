import { Suspense } from "react";
import { notFound } from "next/navigation";
import {
  OrgResourceMemberCourse,
  OrgResourceMemberRoadmap,
} from "@/e2e/visual/harness-components/OrgResourceMemberViews";

/**
 * Visual-verification harness — the MEMBER-facing "Library resources" blocks
 * added by #1166 to `MemberCourseView` (lesson) and `MemberRoadmapView` (step).
 * `?surface=course|roadmap`. Both real components, stubbed transport.
 *
 * `MemberCourseView` reads `useSearchParams()` for its `?lesson=` deep link, so
 * it renders inside a Suspense boundary here.
 *
 * Gated out of production builds.
 */
export default async function MemberOrgResourcesHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ surface?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const surface = (await searchParams).surface === "roadmap" ? "roadmap" : "course";

  return (
    <Suspense fallback={null}>
      {surface === "roadmap" ? <OrgResourceMemberRoadmap /> : <OrgResourceMemberCourse />}
    </Suspense>
  );
}
