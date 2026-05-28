import type { Metadata } from "next";
import { InspirationCreatorsPage } from "@/components/inspiration/InspirationCreatorsPage";

export const metadata: Metadata = {
  title: "Inspiration Creators",
  description:
    "Track competitors, browse popular creators by niche, and study trending content formats — your one stop for UGC content research.",
};

/**
 * Inspiration Creators — visible to all logged-in users. Free users land here
 * and see a greyed preview with an "Upgrade to Pro" CTA; Pro users see the
 * full research workspace (with the research agent greyed for non-Max).
 * Every /api/inspiration/* route stays guarded by requireProUser() /
 * requireMaxUser() for defense in depth.
 */
export default function Page() {
  return <InspirationCreatorsPage />;
}
