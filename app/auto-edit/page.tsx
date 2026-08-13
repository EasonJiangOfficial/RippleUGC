"use client";

/**
 * `/auto-edit` — the deliveries library. See
 * components/auto-edit/AutoEditPageView.tsx for the full design rationale
 * (route choice, why LITE sees nothing, why this is not `/editing`).
 *
 * Linked from `components/layout/Sidebar.tsx` as "Auto Editing" (owner,
 * 2026-08-13) — the nav item's twice-inverted history is documented there and
 * pinned by `components/layout/__tests__/sidebar-editing-nav.test.tsx`. Also
 * still reachable contextually from a live request's row slideout
 * (PostEditRequestPanel.tsx), which predates the nav entry.
 */
import { AutoEditPageView } from "@/components/auto-edit/AutoEditPageView";

export default function AutoEditPage() {
  return <AutoEditPageView />;
}
