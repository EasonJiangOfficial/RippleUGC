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

import React, { useCallback, useState } from "react";
import { NotificationInbox } from "@/components/notifications/NotificationInbox";
import { useSidebarCollapse } from "@/components/layout/useSidebarCollapse";
import { AppShellFrame } from "./AppShellFrame";
import {
  WorkspaceSidebar,
  WorkspaceSidebarContent,
  type WorkspaceAssigneeNavConfig,
  type WorkspaceNavItem,
} from "./WorkspaceSidebar";

// Re-exported so the /editor + /va layouts can pull both the shell and its
// nav-item type from a single module.
export type { WorkspaceNavItem, WorkspaceAssigneeNavConfig };

interface WorkspaceShellProps {
  /** Role indicator shown in the sidebar (e.g. "Editor", "VA"). */
  roleLabel: string;
  /** Landing route the logo links to (e.g. "/editor", "/va"). */
  homeHref: string;
  /** Role-scoped nav — MUST be money-free (no earnings/pay/handles/publish). */
  navItems: readonly WorkspaceNavItem[];
  /** Optional nested assignee list rendered above nav items. */
  assigneeNav?: WorkspaceAssigneeNavConfig;
  children: React.ReactNode;
}

export const WorkspaceShell = ({
  roleLabel,
  homeHref,
  navItems,
  assigneeNav,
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
      topBarActions={<NotificationInbox />}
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
          onNavigate={closeMobile}
        />
      }
      sidebar={
        <WorkspaceSidebar
          roleLabel={roleLabel}
          homeHref={homeHref}
          navItems={navItems}
          assigneeNav={assigneeNav}
          collapsed={sidebarCollapsed}
          onToggleCollapse={toggleSidebar}
        />
      }
    >
      {children}
    </AppShellFrame>
  );
};
