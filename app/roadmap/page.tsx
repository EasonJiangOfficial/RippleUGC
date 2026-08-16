import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { CreatorRoadmapPageBody } from "@/components/creator/CreatorRoadmapPageBody";
import { authOptions } from "@/lib/auth";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { getCreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap";

export const metadata: Metadata = {
  title: "Your roadmap",
  description: "Everything to set up on Ripple, in order.",
};

/**
 * /roadmap — THE CREATOR ROADMAP'S PERMANENT HOME.
 *
 * The checklist used to live only as an inline card that hid itself once
 * complete. A finished creator (including the owner) saw nothing. This page
 * always renders, complete or not.
 */
export default async function CreatorRoadmapPage() {
  const session = await getServerSession(authOptions);
  const sessionUserId = (session?.user as { id?: string } | undefined)?.id;
  if (!sessionUserId) redirect("/login");

  const acting = await resolveActingUserId(sessionUserId);
  if (("error" in acting && acting.error) || !acting.actingUserId) redirect("/login");

  const roadmap = await getCreatorOnboardingRoadmap(acting.actingUserId);
  return <CreatorRoadmapPageBody roadmap={roadmap} />;
}
