import { redirect } from "next/navigation";

/**
 * /editor/overall — retired, redirects to /editor/dashboard.
 *
 * Its planner board now lives on EditorDashboardView. The route stays as a
 * redirect so bookmarks and old links still resolve.
 */
export default function EditorOverallPage() {
  redirect("/editor/dashboard");
}

