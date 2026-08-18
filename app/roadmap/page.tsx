import { redirect } from "next/navigation";

/**
 * Ripple onboarding lives on Auto Poster. Bookmarks to /roadmap land there.
 */
export default function CreatorRoadmapPage() {
  redirect("/posts/create");
}
