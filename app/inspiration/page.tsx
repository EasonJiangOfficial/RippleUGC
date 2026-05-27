import type { Metadata } from "next";
import { InspirationCreatorsPage } from "@/components/inspiration/InspirationCreatorsPage";
import { redirectIfNotPro } from "@/lib/plan";

export const metadata: Metadata = {
  title: "Inspiration Creators",
  description:
    "Track competitors, browse popular creators by niche, and study trending content formats — your one stop for UGC content research.",
};

/**
 * Inspiration Creators — Pro-only content research page. Free users get
 * server-side redirected to /billing before this renders. PRO / ADMIN /
 * active-trial users pass through. Every /api/inspiration/* route is
 * already guarded by requireProUser() for defense in depth.
 */
export default async function Page() {
  await redirectIfNotPro();
  return <InspirationCreatorsPage />;
}
