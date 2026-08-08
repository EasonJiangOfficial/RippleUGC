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
 * INCLUDED. Every /api/inspiration/* route stays guarded by requireProUser()
 * for defense in depth.
 *
 * The research agent used to be greyed out for non-Max. That fork is gone
 * (2026-08, owner: Pro and Max have the same feature access) — the Ask routes
 * moved from requireMaxUser to requireProUser and the client stopped reading
 * `isMax` in the same commit.
 */
export default function Page() {
  return <InspirationCreatorsPage />;
}
