import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { CreatorRoadmapPageBody } from "@/components/creator/CreatorRoadmapPageBody";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { authOptions } from "@/lib/auth";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { getCreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap";
import { creatorBounceNotice } from "@/lib/creator/onboarding-roadmap-shared";
import { editorOnlyOnboardingHome } from "@/lib/creator/onboarding-access";
import { resolveEffectiveSession } from "@/lib/admin/effective-user";


// Reaches Postgres per request (`@/lib/auth` session, then the creator
// onboarding roadmap); never prerendered.
// See __tests__/no-db-at-build-time.guard.test.ts.
export const dynamic = "force-dynamic";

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
 * ═══ PUT AWAY HIDES THE NAV ROW, NEVER THIS PAGE (2026-09-06) ══════════════
 * Owner, shown a 100%-complete Onboarding page: *"You should be able to dismiss
 * it. This page should not stay there. Videos will always be in settings."*
 *
 * Those three sentences pull in two directions, and the split is the design:
 * the ROW goes (`creatorRoadmapHidden` in the Sidebar — the stamp AND a
 * finished roadmap), the ROUTE stays. The third sentence is why the route has
 * to stay: the step rows carry the lesson players, so Settings -> Setup Guide ->
 * "Watch videos" is the promised home of the videos and it points here.
 *
 * ⛔ SO THERE IS STILL NO REDIRECT HERE, AND THAT IS LOAD-BEARING TWICE OVER.
 *  1. A `creatorRoadmapPutAway(roadmap) && !creatorOnboardingUnfinished(roadmap)`
 *     redirect to /dashboard stood here until 2026-09-05. Paired with
 *     `CreatorRoadmapPageBody`'s `if (dismissed) return null` — which named this
 *     redirect as the reason emptiness was safe — deleting one and not the other
 *     served a real MANUAL/MAX account 106 characters of empty `<main>` for four
 *     hours. Both halves are gone; neither comes back.
 *  2. It is one leg of the 2026-08-31 blank-page ping-pong: `AppLayout` bounces
 *     an unfinished creator HERE (`creatorOnboardingBounce`), and a page that
 *     bounced a dismissed creator away completed the loop. `creatorRoadmapHidden`
 *     cannot re-open that loop even in principle, because it hides no
 *     destination — and it requires a FINISHED roadmap, which is exactly the
 *     state in which `creatorOnboardingBounce` returns null.
 *
 * ⚠️ THE DISMISS CONTROL IS OFFERED ONLY AT 100% — see that component. The
 * stamp is presentation attached AFTER the build, so it can never tick a step,
 * move a percentage or unlock a gated route.
 */
export default async function CreatorRoadmapPage({
  searchParams,
}: {
  /**
   * `?from=<pathname>` is set by `AppLayout` when it bounces an unfinished
   * creator here, so the page can say WHICH surface is not open yet. Optional
   * and untrusted — `creatorBounceNotice` returns null for anything that is not
   * a plain in-app path, so a hand-typed value renders nothing.
   */
  searchParams?: Promise<{ from?: string | string[] }>;
}) {
  const params = (await searchParams) ?? {};
  const from = Array.isArray(params.from) ? params.from[0] : params.from;
  const session = await getServerSession(authOptions);
  const effective = session ? await resolveEffectiveSession(session) : null;
  const sessionUserId = effective?.userId;
  if (!sessionUserId) redirect("/login");

  const acting = await resolveActingUserId(sessionUserId);
  if (("error" in acting && acting.error) || !acting.actingUserId) redirect("/login");

  const editorHome = await editorOnlyOnboardingHome(acting.actingUserId);
  if (editorHome) redirect(acting.impersonating || effective?.actingAsTarget ? editorHome : "/auth/editor-refresh");

  const roadmap = await getCreatorOnboardingRoadmap(acting.actingUserId);
  const suppressRolloutNotice = acting.impersonating || !!(await guardAdminImpersonation());
  // ⛔ NO PUT-AWAY REDIRECT. See the ruling in the docblock above.
  return (
    <CreatorRoadmapPageBody
      roadmap={roadmap}
      suppressRolloutNotice={suppressRolloutNotice}
      bounceNotice={creatorBounceNotice(from)}
    />
  );
}
