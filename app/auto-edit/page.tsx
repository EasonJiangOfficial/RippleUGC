/**
 * /auto-edit → /editing.
 *
 * Owner, 2026-08-27: *"the editing page on v2 should be fully replaced by the
 * one on production"*. V2 carried TWO editing surfaces — this one (the
 * auto-editing deliveries library, `components/auto-edit/**`, which never
 * existed on main) and `/editing` (production's `EditingQueueView`). The nav
 * pointed here, so "the editing page on v2" WAS this page. It is gone; the
 * view, its harness and its fixtures were deleted with it.
 *
 * A redirect rather than a delete because the route is still linked
 * contextually from `components/editing/PostEditRequestPanel.tsx` and sits in
 * bookmarks. Same shape as app/analytics/page.tsx → /dashboard.
 *
 * ⚠️ NO GUARD HERE, ON PURPOSE. `app/auto-edit/layout.tsx` used to run
 * `redirectIfLiteEditingLocked`; /editing runs that SAME gate plus
 * `requireEditingAccess`, so bouncing there loses nothing and keeps one place
 * where the editing access rules live.
 */
import { redirect } from "next/navigation";

export default function AutoEditPage() {
  redirect("/editing");
}
