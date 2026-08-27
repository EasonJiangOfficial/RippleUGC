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
 * /roadmap — THE CREATOR ONBOARDING PAGE.
 *
 * Owner, 2026-08-26: *"make onboarding into a page, when the user whos not
 * onboarded yet or hasnt completed it yet logs in they should land on
 * onboarding page, after they finish onboarding the onboarding page will go
 * away"*, and *"then move the onboarding component onto the page instead
 * having it be everywhere in auto poster page"*.
 *
 * ⛔ THIS REVERSES 036d40948 (2026-08-17), which cut this page down to a bare
 * redirect at the Auto Poster and made that page the roadmap's only home. What that commit was fixing is preserved, not undone: the complaint
 * was TWO stacked checklists on the Planner tab, and the answer is still one
 * list. It is just that the one list now lives here instead of on the Auto
 * Poster, so the Auto Poster is a working surface again rather than a working
 * surface wearing a checklist.
 *
 * ═══ WHY /roadmap AND NOT /onboarding ═══════════════════════════════════════
 * `/onboarding` is a DIFFERENT product: a six-screen guided first-CAMPAIGN
 * wizard (hashtags, daily limit, pay structure…), reachable from Settings →
 * "Replay Setup Guide", which flips `onboardingCompleted` when it ends. This
 * page is the six-STEP roadmap over live data, which flips nothing. `/roadmap`
 * is also already the name the code uses everywhere — `CREATOR_ROADMAP_PATH`,
 * and an entry in `CREATOR_UNGATEABLE_PATHS`, which is what guarantees a
 * creator bounced here can always open it. Both routes keep working.
 *
 * ⚠️ It ALWAYS renders, finished or not (`alwaysShow`). The inline card hid
 * itself at 100%, so a finished creator — including the owner — had no way to
 * look at their own roadmap. The page going "away" means it stops INTERCEPTING
 * (see `creatorOnboardingBounce`), not that it 404s.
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
