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
import Link from "next/link";
import { Menu } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  Sheet,
  SheetContent,
  SheetTitle,
} from "@/components/shadcn/sheet";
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
  /** "bottom" puts the assignee list after page links (editor). Default "top". */
  assigneeNavPosition?: "top" | "bottom";
  /** Optional role tag on the mobile top bar (editor EDITOR pill). */
  mobileBadge?: ReactNode;
  children: React.ReactNode;
}

export const WorkspaceShell = ({
  roleLabel,
  homeHref,
  navItems,
  assigneeNav,
  assigneeNavPosition,
  mobileBadge,
  children,
}: WorkspaceShellProps) => {
  const [mobileOpen, setMobileOpen] = useState(false);
  const closeMobile = useCallback(() => setMobileOpen(false), []);

  // Desktop sidebar icon-rail collapse — persisted under a workspace-scoped key
  // so it stays independent of the creator sidebar toggle (shared hook).
  const { collapsed: sidebarCollapsed, toggle: toggleSidebar } =
    useSidebarCollapse("ripple:workspace-sidebar-collapsed");

  return (
    <div className="flex h-screen overflow-hidden flex-col">
      {/* Mobile top bar. `.glass-panel` carried the 12px CARD radius, which is
          wrong on a full-bleed bar: flat surface, one hairline, elevation from
          the border (spec §5). Matches AppLayout's bar exactly. */}
      <div className="flex items-center gap-3 px-3 h-14 shrink-0 bg-[var(--surface)] border-b border-themed lg:hidden">
        <button
          type="button"
          onClick={() => setMobileOpen(true)}
          className="inline-flex h-11 w-11 items-center justify-center rounded-md text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
          aria-label="Open menu"
        >
          <Menu className="h-[18px] w-[18px]" />
        </button>
        <Link href={homeHref} className="flex items-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/logo-black.webp"
            alt="RippleUGC logo"
            data-logo-variant="dark"
            className="h-7 dark:hidden"
          />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/logo-white.webp"
            alt="RippleUGC logo"
            data-logo-variant="light"
            className="h-7 hidden dark:block"
          />
        </Link>
        {mobileBadge}
        <div className="ml-auto">
          <NotificationInbox />
        </div>
      </div>

      {/* Mobile slide-out sidebar — shadcn Sheet drawer. Same nav entries and
          behavior as desktop (renders WorkspaceSidebarContent); closes on nav. */}
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent
          side="left"
          className="w-60 max-w-[80vw] flex flex-col gap-0 p-0 bg-[var(--surface)] border-r border-themed lg:hidden"
        >
          <SheetTitle className="sr-only">Navigation menu</SheetTitle>
          <WorkspaceSidebarContent
            roleLabel={roleLabel}
            homeHref={homeHref}
            navItems={navItems}
            assigneeNav={assigneeNav}
            assigneeNavPosition={assigneeNavPosition}
            onNavigate={closeMobile}
          />
        </SheetContent>
      </Sheet>

      <div className="hidden lg:block fixed top-2.5 right-3 z-40">
        <NotificationInbox />
      </div>
      <div className="flex flex-1 overflow-hidden">
        {/* Desktop sidebar — hidden below lg. Width animates between
            w-60 (expanded) and the w-16 icon rail (collapsed). */}
        <div
          className={cn(
            "hidden lg:flex shrink-0 transition-[width] duration-200 ease-out",
            sidebarCollapsed ? "w-16" : "w-60",
          )}
        >
          <WorkspaceSidebar
            roleLabel={roleLabel}
            homeHref={homeHref}
            navItems={navItems}
            assigneeNav={assigneeNav}
            assigneeNavPosition={assigneeNavPosition}
            collapsed={sidebarCollapsed}
            onToggleCollapse={toggleSidebar}
          />
        </div>
        <main className="flex-1 overflow-y-auto relative z-10">
          <div className="mx-auto max-w-[1600px] px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 py-6 lg:py-8 2xl:py-10">
            {children}
          </div>
        </main>
      </div>

    </div>
  );
};
