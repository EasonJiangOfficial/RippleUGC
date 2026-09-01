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
 * Inspiration Creators — visible to all logged-in users. FREE users land here
 * and see a greyed preview with an "Upgrade" CTA; every SOLD tier (LITE / PRO /
 * MAX / ADMIN) and an active TRIAL see the full research workspace. Every
 * /api/inspiration/* route stays guarded by requireSoftwareFeatureUser() for
 * defense in depth.
 *
 * ⚠️ 2026-08-15 — LITE SEES THE FULL WORKSPACE TOO. The owner named this page
 * when he moved the line: *"make sure the lite plan has the inspiration
 * library"*.
 *
 * ⚠️ 2026-08-31, TWO RULINGS LAND HERE AT ONCE.
 *  · *"Trial gets max feature set"* — a trial-funded account used to get the
 *    greyed preview, which is what the owner hit: the Inspiration nav row was
 *    hidden on their own trial account. It now sees the full workspace.
 *  · *"Allow the new pro plan to have the inspiration page but don't allow them
 *    to have the ripple agent"* — so the PAGE is unchanged for PRO and LITE,
 *    but the research composer inside it is not: `rippleAgentAccess`
 *    (lib/agent/ripple-agent-route.ts) resolves both to "help", and the Ask
 *    routes admit only MAX / ADMIN / trial (`requireResearchAgentUser`).
 *    The corpus is not what narrowed; the agent is.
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
