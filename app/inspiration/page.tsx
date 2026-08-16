import type { Metadata } from "next";
import { InspirationCreatorsPage } from "@/components/inspiration/InspirationCreatorsPage";

export const metadata: Metadata = {
  title: "Inspiration Creators",
  description:
    "Track competitors, browse popular creators by niche, and study trending content formats. Your one stop for UGC content research.",
};

/**
 * Inspiration Creators — visible to all logged-in users. Free users land here
 * and see a greyed preview with an "Upgrade to Pro" CTA; Pro users (PRO / MAX /
 * ADMIN / active trial) see the full research workspace, research agent
 * INCLUDED. Every /api/inspiration/* route stays guarded by
 * requireSoftwareFeatureUser() for defense in depth.
 *
 * ⚠️ 2026-08-15 — LITE SEES THE FULL WORKSPACE TOO. The owner named this page
 * when he moved the line: *"make sure the lite plan has the inspiration
 * library"*. Only FREE (and a trial-funded account, which is not entitled to
 * the software feature set) still gets the greyed preview.
 *
 * The research agent used to be greyed out for non-Max. That fork is gone
 * (2026-08, owner: Pro and Max have the same feature access) — the Ask routes
 * moved from requireMaxUser to the Pro-tier guard and the client stopped reading
 * `isMax` in the same commit.
 */
export default function Page() {
  return <InspirationCreatorsPage />;
}
