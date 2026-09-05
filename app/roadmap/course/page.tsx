import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { CreatorRoadmapCourseBody } from "@/components/creator/CreatorRoadmapCourseBody";
import { authOptions } from "@/lib/auth";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { getCreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap";

export const metadata: Metadata = {
  title: "How to use Ripple",
  description: "Every onboarding video, in the order you work through them.",
};

/**
 * /roadmap/course — THE CREATOR COURSE PAGE.
 *
 * Owner, 2026-09-05: *"I was thinking htey click on the video and it takes them
 * to a page with course videos for how to use ripple."*
 *
 * ═══ IT IS REACHABLE FOR EVERY CREATOR, AND NEVER LOCKED ════════════════════
 * `CREATOR_ROADMAP_COURSE_PATH` is in `CREATOR_UNGATEABLE_PATHS`, so
 * `resolveCreatorNavRules` refuses any admin rule naming it and
 * `redirectIfCreatorNavLocked` finds none. A padlock on the page the checklist
 * sends creators to is the dead end that list exists to prevent.
 *
 * ⛔ AND THERE IS NO PUT-AWAY REDIRECT HERE — nor on /roadmap any more. Owner,
 * 2026-09-04: *"everyone should get the onboarding roadmap page, people who are
 * already onboarded too"*. A page the sidebar always offers must always open.
 *
 * ═══ THE SEQUENCE COMES FROM THE ONE LOADER ═════════════════════════════════
 * `getCreatorOnboardingRoadmap` is the same call /roadmap makes, so the
 * padlocks here and the padlocks there cannot disagree — and, more to the
 * point, a locked step's video is never SIGNED into this payload
 * (`resolveCreatorStepMedia`), so the rule holds whatever the page renders.
 *
 * ⚠️ CREATORS ARE NOT MEMBERS OF THE PLATFORM ORG whose course holds this
 * material, so the community course routes 404 for every one of them. This page
 * must read through the creator-scoped loader and play through the creator
 * video routes. See `lib/creator/onboarding-step-video.ts`.
 */
export default async function CreatorRoadmapCoursePage() {
  const session = await getServerSession(authOptions);
  const sessionUserId = (session?.user as { id?: string } | undefined)?.id;
  if (!sessionUserId) redirect("/login");

  const acting = await resolveActingUserId(sessionUserId);
  if (("error" in acting && acting.error) || !acting.actingUserId) redirect("/login");

  const roadmap = await getCreatorOnboardingRoadmap(acting.actingUserId);
  return <CreatorRoadmapCourseBody roadmap={roadmap} />;
}
