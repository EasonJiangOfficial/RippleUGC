"use client";

/**
 * `/auto-edit` — the deliveries library. See
 * components/auto-edit/AutoEditPageView.tsx for the full design rationale
 * (route choice, why LITE sees nothing, why this is not `/editing`).
 *
 * Deliberately NOT linked from `components/layout/Sidebar.tsx` — that file
 * pins, verbatim, the owner's 2026-08-08 ruling that editing has no nav
 * destination of its own (`components/layout/__tests__/sidebar-editing-nav.
 * test.tsx`). This page is reached the same way the rest of the editing
 * surface is: contextually, from where a creator is already looking at a
 * request's state (see the link added to PostEditRequestPanel.tsx).
 */
import { AutoEditPageView } from "@/components/auto-edit/AutoEditPageView";

export default function AutoEditPage() {
  return <AutoEditPageView />;
}
