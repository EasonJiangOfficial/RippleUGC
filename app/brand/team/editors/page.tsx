import { redirect } from "next/navigation";

/**
 * /brand/team/editors — retired, redirects to the Editor tab of /brand/team.
 *
 * Its overview (period tiles + the person grid) is now that tab, beside the
 * assignment manager it always belonged next to. The route stays as a redirect
 * so bookmarks and older links still resolve, exactly like
 * app/editor/overall/page.tsx. The per-person detail routes below this one
 * (/brand/team/editors/[editorId]) are NOT redirects and are unchanged.
 */
export default function BrandEditorOverviewPage() {
  redirect("/brand/team?tab=editors");
}
