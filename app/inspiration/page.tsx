import type { Metadata } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { markInspirationVisited } from "@/lib/creator/inspiration-visit";
import { InspirationCreatorsPage } from "@/components/inspiration/InspirationCreatorsPage";

export const metadata: Metadata = {
  title: "Inspiration Creators",
  description:
    "Track competitors, browse popular creators by niche, and study trending content formats. Your one stop for UGC content research.",
};

/**
 * Inspiration Creators — visible to all logged-in users. FREE **and LITE**
 * accounts land here and see a greyed preview with an "Upgrade to Pro" CTA;
 * PRO / MAX / ADMIN and an active TRIAL see the full research workspace. Every
 * /api/inspiration/* route is guarded by `requireInspirationUser()` — that, not
 * this page, is the real gate; the render is the upsell.
 *
 * ⚠️ 2026-09-03 — LITE LOST THE WORKSPACE, AND THE OWNER NAMED THIS PAGE AGAIN.
 * Verbatim: *"limit the inspiration page to pro and max plan no lite, adjust
 * the pricing cards throughout the interface to reflect this"* and *"also
 * adjust the gating"*. This SUPERSEDES the 2026-08-15 ruling recorded below.
 *
 * ⬅️ WHAT IT SUPERSEDES, recorded rather than deleted: *"make sure the lite
 * plan has the inspiration library"* (2026-08-15), under which LITE saw the
 * full workspace and every route here ran `requireSoftwareFeatureUser()`. That
 * guard still exists and still admits LITE — it now answers for Drive batch
 * import, AI Video Feedback, Discord/Slack auto-feedback and view refreshes,
 * none of which moved. Only this page's feature did.
 *
 * ⚠️ 2026-08-31, TWO RULINGS THAT BOTH STILL STAND.
 *  · *"Trial gets max feature set"* — a trial-funded account used to get the
 *    greyed preview, which is what the owner hit: the Inspiration nav row was
 *    hidden on their own trial account. It sees the full workspace, and today's
 *    narrowing does not touch that (a trial resolves to MAX in `effectivePlan`,
 *    and MAX is in `INSPIRATION_PLANS`).
 *  · *"Allow the new pro plan to have the inspiration page but don't allow them
 *    to have the ripple agent"* — the PAGE is unchanged for PRO, but the
 *    research composer inside it is not: `rippleAgentAccess`
 *    (lib/agent/ripple-agent-route.ts) resolves PRO to "help", and the Ask
 *    routes admit only MAX / ADMIN / trial (`requireResearchAgentUser`).
 *
 * ⛳ SO THERE ARE NOW THREE RUNGS, AND PRO SITS BETWEEN THEM: LITE has neither
 * the page nor the agent, PRO has the page and not the agent, MAX has both.
 */
export default async function Page() {
  // ⛳ THE ONBOARDING STEP'S ONLY SIGNAL (owner, 2026-08-27: *"use inspiration
  // library should be a step just checking out the inspriatoin library"*).
  // Stamped here because OPENING the page is the predicate; see
  // `markInspirationVisited` for why it is first-wins and never throws.
  //
  // Awaited rather than fired and forgotten: an un-awaited promise in a server
  // component is not guaranteed to run to completion, and this is one indexed
  // no-op update on every visit after the first.
  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: string } | undefined)?.id;
  if (userId) await markInspirationVisited(userId);

  return <InspirationCreatorsPage />;
}
