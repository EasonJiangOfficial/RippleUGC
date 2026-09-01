import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { CreatorRoadmapPageBody } from "@/components/creator/CreatorRoadmapPageBody";
import { authOptions } from "@/lib/auth";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { getCreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap";
import {
  creatorOnboardingUnfinished,
  creatorRoadmapPutAway,
} from "@/lib/creator/onboarding-roadmap-shared";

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
 * ═══ PUT AWAY MEANS GONE, NOT A PLACEHOLDER ═════════════════════════════════
 * Owner, 2026-08-28, shown a "You put this away" page with a bring-it-back
 * button: *"you misunderstand me, after onboaridng is put away the onboarding
 * page sho8uld no longer show up"*.
 *
 * So a dismissed creator is REDIRECTED to /dashboard. Not a 404: the route is
 * in `CREATOR_UNGATEABLE_PATHS`, a real destination the app still links to
 * internally, and 404-ing a live route to express a preference turns a
 * mis-timed click into a dead end.
 *
 * Recovery moved to Settings → Setup Guide → "Bring onboarding back", which is
 * where "Replay Setup Guide" already lives. The page can no longer host its own
 * undo, because the page is the thing being removed.
 *
 * ⚠️ THE REDIRECT IS A DISPLAY PREFERENCE AND MUST STAY ONE. It reads
 * `creatorRoadmapPutAway` (display.dismissed), never progress, and it gates
 * NOTHING else — `creatorOnboardingBounce` still sends an unfinished creator
 * here from other surfaces off the LIVE predicates, and this redirect runs
 * after that, so a creator who dismissed and then disconnected everything is
 * still bounced, still lands, and still sees the real list.
 *
 * ⛔ AND THAT LAST SENTENCE IS WHY THE REDIRECT IS CONDITIONAL ON `UNFINISHED`
 * (fixed 2026-08-31). It used to fire on dismissal ALONE, which made the
 * sentence above false and turned the two rules into a ping-pong: AppLayout
 * bounces an unfinished creator /dashboard → /roadmap, this line sent them
 * /roadmap → /dashboard, and they sat on a blank content area with no way out.
 *
 * It is not a rare state. Dismissal is offered once, but `nextStep` is
 * recomputed from live predicates forever, so anything that re-opens the
 * checklist re-opens the loop — a disconnected account, an archived deal, or
 * the Discord join step becoming real on a deployment that finally set
 * DISCORD_BOT_TOKEN + DISCORD_COMMUNITY_GUILD_ID. Reproduced live on
 * 2026-08-31 on `max@ripple.local` the moment the Discord step started
 * applying: a put-away creator, bounced here, served an empty page.
 *
 * A creator who is genuinely FINISHED and dismissed still gets what the owner
 * asked for — the page does not show up. An UNFINISHED one lands and sees the
 * honest list, which is the behaviour
 * `lib/creator/__tests__/roadmap-display-is-not-progress.test.ts` already
 * asserts the bounce provides.
 */
export default async function CreatorRoadmapPage() {
  const session = await getServerSession(authOptions);
  const sessionUserId = (session?.user as { id?: string } | undefined)?.id;
  if (!sessionUserId) redirect("/login");

  const acting = await resolveActingUserId(sessionUserId);
  if (("error" in acting && acting.error) || !acting.actingUserId) redirect("/login");

  const roadmap = await getCreatorOnboardingRoadmap(acting.actingUserId);
  // Put away AND finished ⇒ the page is not here. See the docblock for why
  // /dashboard and not a 404, why this can never become a gate, and why the
  // `unfinished` half is what stops the blank-page ping-pong.
  if (creatorRoadmapPutAway(roadmap) && !creatorOnboardingUnfinished(roadmap)) {
    redirect("/dashboard");
  }
  return <CreatorRoadmapPageBody roadmap={roadmap} />;
}
