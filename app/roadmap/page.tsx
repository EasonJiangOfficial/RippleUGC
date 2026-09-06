import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { CreatorRoadmapPageBody } from "@/components/creator/CreatorRoadmapPageBody";
import { authOptions } from "@/lib/auth";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { getCreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap";


export const metadata: Metadata = {
  title: "Onboarding",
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
 * ⚠️ It renders finished or not (`alwaysShow`) — UNTIL the creator puts it
 * away. The inline card used to hide itself at 100%, so a finished creator had
 * no way to look at their own roadmap; that is why the page exists at all.
 *
 * ═══ PUT AWAY NO LONGER HIDES THIS PAGE (2026-09-05) ════════════════════════
 * Owner, shown the Max account's sidebar with no Onboarding row: *"wheres
 * onboarding in the nav bar"*, against his own V2 ruling of 2026-09-04:
 * *"everyone should get the onboarding roadmap page, people who are already
 * onboarded too"*.
 *
 * A `creatorRoadmapPutAway(roadmap) && !creatorOnboardingUnfinished(roadmap)`
 * redirect to /dashboard stood here, and the Sidebar filtered its own row on
 * the same stamp. Together they removed the roadmap from exactly the creators
 * the new ruling is about — the finished ones, who are the only ones ever
 * offered the "Put onboarding away" button in the first place. The step rows
 * carry the lesson players themselves (owner, 2026-09-05: *"cancel this course
 * thing, revert it to the video in the onbaridng"*), and lessons you cannot
 * navigate to are lessons nobody re-opens.
 *
 * ⛳ THIS SUPERSEDES 2026-08-28, and the sentence it superseded is worth
 * keeping legible: *"you misunderstand me, after onboaridng is put away the
 * onboarding page sho8uld no longer show up"*. That was said about a checklist
 * a finished creator had no further use for. The V2 ruling changed what the
 * page IS, not what "put away" means.
 *
 * ⚠️ THE COLUMN IS UNTOUCHED; ITS LAST CONSUMER IS NOT. `User.roadmapDismissedAt`,
 * `creatorRoadmapPutAway` and "Bring onboarding back" in Settings → Setup Guide
 * all still exist. What is gone is anything that hides a DESTINATION on the
 * strength of them — which retires the 2026-08-31 blank-page ping-pong
 * (AppLayout bounced an unfinished creator here; this line sent them straight
 * back) by removing one of its two halves outright.
 *
 * ⛔ AND DELETING THE REDIRECT ALONE LEFT A DIFFERENT BLANK PAGE STANDING FOR
 * FOUR HOURS. `CreatorRoadmapPageBody` kept an `if (dismissed) return null`
 * whose own comment named this redirect as the reason emptiness was safe, so a
 * put-away creator clicked the nav row the ruling had just restored and was
 * served an empty `<main>`. Both halves are gone now, and the "Put onboarding
 * away" button with them — see that component's docblock.
 */
export default async function CreatorRoadmapPage() {
  const session = await getServerSession(authOptions);
  const sessionUserId = (session?.user as { id?: string } | undefined)?.id;
  if (!sessionUserId) redirect("/login");

  const acting = await resolveActingUserId(sessionUserId);
  if (("error" in acting && acting.error) || !acting.actingUserId) redirect("/login");

  const roadmap = await getCreatorOnboardingRoadmap(acting.actingUserId);
  // ⛔ NO PUT-AWAY REDIRECT. See the ruling in the docblock above.
  return <CreatorRoadmapPageBody roadmap={roadmap} />;
}
