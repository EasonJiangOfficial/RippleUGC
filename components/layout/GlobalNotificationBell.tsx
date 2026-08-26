"use client";

/**
 * Global notification bell — pinned top-right so it appears on EVERY
 * authenticated, non-shell-less page (owner 2026-07-02). z-40 sits above
 * page content but below the mobile slide-out menu (z-50). Mounted by
 * AppLayout.tsx in the authenticated-shell branch.
 *
 * ═══ IT IS PINNED TO THE SHELL, NOT TO THE VIEWPORT ════════════════════════
 * Owner, 2026-08-23: *"announcment bar is messing up notifaction icon"*. It
 * was `fixed top-2.5 right-3`, i.e. 10px from the top of the WINDOW — which
 * assumed the top of the window is always page chrome. It is not: the shell's
 * banner stack (AppLayout's "BANNER STACK") is IN FLOW at the top of the same
 * column and spans the full width, so the bell landed inside the reconnect
 * notice, 4px from its dismiss X, both fighting for the same row. Measured at
 * 1440 (banner 1440x48, bell at y=10) and at 390 (banner 390x61, bell y=10).
 *
 * The fix takes no measurement and no JS. This component is rendered AFTER the
 * banner stack in that flex column, so a zero-height `relative` wrapper puts
 * its own top edge exactly below the last banner, whatever the banner count —
 * and an `absolute` child then offsets from there. `h-0` means it costs the
 * layout nothing, so with no banners showing the bell sits exactly where it
 * always did.
 *
 * ⚠️ Do NOT put this back to `fixed`, and do NOT hand it a hard-coded top
 * offset for the banner height. Up to THREE banners can stack (see AppLayout),
 * their heights differ by breakpoint, and two of them clamp/expand on a Show
 * more toggle — any constant is wrong for most of those states.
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
    <div className="relative h-0 z-40">
      <div className="absolute top-2.5 right-3">
        <NotificationInbox />
      </div>
    </div>
  );
}
