/**
 * Community team page — THE single org-side team surface.
 *
 * Everything lives in components/team/OrgTeamPageView (Roster / Editors / VAs
 * tabs), shared with the brand team page. The former
 * /community/team/editors and /community/team/va overview pages are folded into the
 * Editors and VAs tabs and now redirect here with ?tab=.
 *
 * Suspense: OrgTeamPageView reads `?tab=` via useSearchParams, which must sit
 * under a boundary or the static prerender bails out at build time.
 */
import { Suspense } from "react";
import { OrgTeamPageView } from "@/components/team/OrgTeamPageView";

export default function CommunityTeamPage() {
  return (
    <Suspense fallback={null}>
      <OrgTeamPageView orgKind="community" />
    </Suspense>
  );
}
