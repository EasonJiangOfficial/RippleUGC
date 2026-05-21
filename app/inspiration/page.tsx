import type { Metadata } from "next";
import { InspirationCreatorsPage } from "@/components/inspiration/InspirationCreatorsPage";

export const metadata: Metadata = {
  title: "Inspiration Creators",
  description:
    "Track competitors, browse popular creators by niche, and study trending content formats — your one stop for UGC content research.",
};

/**
 * Inspiration Creators — Pro-only content research page.
 *
 * The page renders for everyone; the Pro gate is enforced two ways:
 *  - Client: <InspirationCreatorsPage> shows a greyed preview + upgrade CTA
 *    for non-Pro users (never hidden).
 *  - Server: every /api/inspiration/* route is guarded by requireProUser().
 */
export default function Page() {
  return <InspirationCreatorsPage />;
}
