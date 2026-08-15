"use client";

/**
 * `/auto-edit` — the deliveries library. See
 * components/auto-edit/AutoEditPageView.tsx for the full design rationale
 * (route choice, why LITE sees nothing, why this is not `/editing`).
 *
 * ⚠️ THIS PAGE IS NOW THE CREATOR NAV'S "Editing" DESTINATION (owner,
 * 2026-08-14: *"add a editing page too showing all things editing in que"*).
 * It used to be deliberately unlinked, because `components/layout/Sidebar.tsx`
 * pinned the owner's 2026-08-08 ruling that editing had no nav destination of
 * its own. That ruling covered where a request is RAISED — still the composer's
 * Plan path and the planner row slideout, unchanged — and the 2026-08-14 ask is
 * for something neither can be: one list of ALL the creator's jobs, including
 * standalone ones that sit on no planner row. See the nav item's own comment in
 * Sidebar.tsx, and `components/layout/__tests__/sidebar-editing-nav.test.tsx`,
 * which was inverted rather than deleted.
 *
 * The contextual link from PostEditRequestPanel.tsx still works and still
 * points here; it is now one of two doors rather than the only one.
 */
import { AutoEditPageView } from "@/components/auto-edit/AutoEditPageView";

export default function AutoEditPage() {
  return <AutoEditPageView />;
}
