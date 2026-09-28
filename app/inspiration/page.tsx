import type { Metadata } from "next";
import { InspirationCreatorsPage } from "@/components/inspiration/InspirationCreatorsPage";
import { INSPIRATION_VIDEO_PARAM } from "@/lib/inspiration/deep-link";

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
/**
 * ⛔ THE ONBOARDING STEP'S STAMP IS NOT HERE, AND THAT IS THE POINT.
 *
 * `markInspirationVisited` used to run in this function. The route's nav guard
 * lives in the sibling `app/inspiration/layout.tsx`, and the App Router renders
 * a layout and its page IN PARALLEL — so the guard's `redirect()` did not stop
 * this body, and a creator who was bounced straight back off the page was
 * credited with the step anyway. Both now live in the layout, guard first.
 */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // `?video=<id>` — the deep link the Discord trending drop posts
  // (lib/inspiration/deep-link.ts). Opens that video's slide-out.
  const video = (await searchParams)[INSPIRATION_VIDEO_PARAM];
  return <InspirationCreatorsPage deepLinkVideoId={typeof video === "string" && video ? video : null} />;
}
