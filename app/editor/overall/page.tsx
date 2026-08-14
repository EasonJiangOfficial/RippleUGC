import { redirect } from "next/navigation";

/**
 * /editor/overall — RETIRED 2026-08-14, redirects to /editor/dashboard.
 *
 * Owner, verbatim: *"what is the overall page for, it just looks like the
 * dashboard page, merge the 2 into the dashboard page"*. Its content (four
 * stat tiles, already duplicated 1:1 on Dashboard's own tile band, plus
 * `PlannerViewerBoard`) now lives on `EditorDashboardView` — see
 * components/workspace/dashboard/EditorDashboardView.tsx.
 *
 * The route itself stays (as a redirect, not a 404): the nav entry that
 * pointed here is gone (app/editor/layout.tsx), but anything else — a saved
 * bookmark, a notification, an old link — must still resolve.
 */
export default function EditorOverallPage() {
  redirect("/editor/dashboard");
}
