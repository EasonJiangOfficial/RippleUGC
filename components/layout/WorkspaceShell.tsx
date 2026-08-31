"use client";

/**
 * Shared app-shell frame for the ORG-STAFF workspaces (/editor + /va).
 *
 * The chrome itself now lives in {@link AppShellFrame} — this file used to
 * carry its own copy of ~80 lines lifted from {@link AppLayout} (redesign plan
 * §3A #11), which is why the two shells drifted. What is left here is only what
 * is actually staff-specific: the MONEY-FREE {@link WorkspaceSidebar} instead of
 * the creator Sidebar, a workspace-scoped collapse key, and the notification
 * inbox. The creator-only pieces (help widget, trial/reconcile gates,
 * impersonation banners) stay absent by construction.
 *
 * The route stays shell-LESS at the AppLayout level (lib/route-classification
 * marks /editor + /va shell-less), so the creator Sidebar — with its Finances,
 * plan CTAs and onboarding redirects — is never mounted around a staff session.
 * This shell is the ONLY chrome they see.
 */

import React, { useCallback, useState, type ReactNode } from "react";
import { NotificationInbox } from "@/components/notifications/NotificationInbox";
import { useSidebarCollapse } from "@/components/layout/useSidebarCollapse";
import { AppShellFrame } from "./AppShellFrame";
import {
  WorkspaceSidebar,
  WorkspaceSidebarContent,
  type WorkspaceAssigneeNavConfig,
  type WorkspaceAssigneeNavPosition,
  type WorkspaceNavItem,
} from "./WorkspaceSidebar";

// Re-exported so the /editor + /va layouts can pull both the shell and its
// nav-item type from a single module.
export type {
  WorkspaceNavItem,
  WorkspaceAssigneeNavConfig,
  WorkspaceAssigneeNavPosition,
};

interface WorkspaceShellProps {
  /** Role indicator shown in the sidebar (e.g. "Editor", "VA"). */
  roleLabel: string;
  /** Landing route the logo links to (e.g. "/editor", "/va"). */
  homeHref: string;
  /** Role-scoped nav — MUST be money-free (no earnings/pay/handles/publish). */
  navItems: readonly WorkspaceNavItem[];
  /** Optional nested assignee list rendered above nav items. */
  assigneeNav?: WorkspaceAssigneeNavConfig;
  /**
   * Where the assignee list sits relative to `navItems`. Defaults to "top"
   * (unchanged, pre-existing behaviour — every caller that omits this,
   * currently VA, is byte-identical to before). Editor opts into "bottom":
   * the client list is reference material and the page links should not be
   * pushed down by it.
   */
  assigneeNavPosition?: WorkspaceAssigneeNavPosition;
  /**
   * Tag rendered beside the wordmark in the MOBILE top bar only (the desktop
   * sidebar already carries `roleLabel` as its own tag — see
   * `WorkspaceSidebar`'s `workspace-role-badge`). Omitted by every caller
   * except the editor layout's EDITOR pill, so VA's mobile bar is unchanged.
   */
  mobileBadge?: ReactNode;
  /**
   * Optional Settings route, rendered as the FIRST entry of the account menu
   * (beside Dark Mode and Sign out) rather than as a nav row.
   *
   * Owner, 2026-08-27: *"editor settings shoudl be in the [account] popup"*.
   * Omitted by every other caller, so a workspace with no settings page (VA)
   * is byte-identical to before.
   */
  settingsHref?: string;
  /**
   * A control rendered in the sidebar footer (desktop rail AND mobile drawer)
   * and, on mobile, in the top bar beside the notification bell.
   *
   * The editor passes its LANGUAGE SELECTOR here. Owner: *"Make sure there's a
   * language selector in the nav bar or something on the editor route."* It is
   * in the shell rather than on a page because an editor who cannot read
   * English has to be able to change the language from whatever screen they
   * landed on, including the very first one. Every other caller (VA) omits it
   * and is byte-identical to before.
   */
  navExtra?: ReactNode;
  children: React.ReactNode;
}

export const WorkspaceShell = ({
  roleLabel,
  homeHref,
  navItems,
  assigneeNav,
  assigneeNavPosition,
  mobileBadge,
  settingsHref,
  navExtra,
  children,
}: WorkspaceShellProps) => {
  const [mobileOpen, setMobileOpen] = useState(false);
  const closeMobile = useCallback(() => setMobileOpen(false), []);

  // Desktop sidebar icon-rail collapse — persisted under a workspace-scoped key
  // so it stays independent of the creator sidebar toggle (shared hook).
  const { collapsed: sidebarCollapsed, toggle: toggleSidebar } =
    useSidebarCollapse("ripple:workspace-sidebar-collapsed");

  return (
    <AppShellFrame
      homeHref={homeHref}
      mobileOpen={mobileOpen}
      onMobileOpenChange={setMobileOpen}
      sidebarCollapsed={sidebarCollapsed}
      badge={mobileBadge}
      /* MOBILE TOP BAR. The drawer below also carries `navExtra`, but the
         drawer is behind a hamburger, and "tap the three lines" is one more
         thing to work out than "the language is right there". So the mobile
         bar gets it too. */
      topBarActions={
        navExtra ? (
          <div className="flex items-center gap-1">
            {navExtra}
            <NotificationInbox />
          </div>
        ) : (
          <NotificationInbox />
        )
      }
      overlays={
        <div className="fixed right-3 top-2.5 z-40 hidden lg:block">
          <NotificationInbox />
        </div>
      }
      drawer={
        <WorkspaceSidebarContent
          roleLabel={roleLabel}
          homeHref={homeHref}
          navItems={navItems}
          assigneeNav={assigneeNav}
          assigneeNavPosition={assigneeNavPosition}
          settingsHref={settingsHref}
          navExtra={navExtra}
          onNavigate={closeMobile}
        />
      }
      sidebar={
        <WorkspaceSidebar
          roleLabel={roleLabel}
          homeHref={homeHref}
          navItems={navItems}
          assigneeNav={assigneeNav}
          assigneeNavPosition={assigneeNavPosition}
          settingsHref={settingsHref}
          navExtra={navExtra}
          collapsed={sidebarCollapsed}
          onToggleCollapse={toggleSidebar}
        />
      }
    >
      {children}
    </AppShellFrame>
  );
};
