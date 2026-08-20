import { redirect } from "next/navigation";

/**
 * /community/team/va — retired, redirects to the Va tab of /community/team.
 *
 * Its overview (period tiles + the person grid) is now that tab, beside the
 * assignment manager it always belonged next to. The route stays as a redirect
 * so bookmarks and older links still resolve, exactly like
 * app/editor/overall/page.tsx. The per-person detail routes below this one
 * (/community/team/va/[vaId]) are NOT redirects and are unchanged.
 */
export default function CommunityVaOverviewPage() {
  redirect("/community/team?tab=vas");
}
