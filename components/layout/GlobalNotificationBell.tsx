"use client";

/**
 * Global notification bell — fixed top-right so it appears on EVERY
 * authenticated, non-shell-less page (owner 2026-07-02). z-40 sits above
 * page content but below the mobile slide-out menu (z-50). Mounted by
 * AppLayout.tsx in the authenticated-shell branch.
 *
 * Gated on the org's `showNotificationBell` preference (Settings →
 * Visibility, brand/community orgs only) — hidden when an org owner has
 * explicitly turned it off. Extracted from AppLayout.tsx into its own
 * component so the gate is unit-testable without rendering the full
 * authenticated shell (Sidebar, TrialGate, ReconcileGate, the impersonation
 * status hooks, ...).
 *
 * Toggle latency: the preference rides the JWT/session claim (lib/auth.ts),
 * re-checked on the same ~5-min cadence as `role`/`orgType`
 * (ROLE_REFRESH_INTERVAL_MS). A session already signed in when the owner
 * flips the toggle can keep (or lose) the bell for up to ~5 minutes —
 * acceptable, documented staleness. The bell is the only entry point to the
 * notifications inbox, so turning it off intentionally removes inbox access
 * for that org's sessions (owner's explicit call).
 */
import { useSession } from "next-auth/react";
import { NotificationInbox } from "@/components/notifications/NotificationInbox";
import {
  shouldShowNotificationBell,
  type BellVisibilitySession,
} from "@/lib/notification-bell-visibility";

export function GlobalNotificationBell() {
  const { data: session } = useSession();
  // next-auth's built-in Session.user type only declares name/email/image —
  // showNotificationBell is a repo-added JWT/session claim with no global
  // module augmentation (matches the inline-cast convention used throughout
  // this codebase for role/orgType/teamMemberships, e.g. Sidebar.tsx).
  if (!shouldShowNotificationBell(session as BellVisibilitySession | null)) {
    return null;
  }

  return (
    <div className="fixed top-2.5 right-3 z-40">
      <NotificationInbox />
    </div>
  );
}
