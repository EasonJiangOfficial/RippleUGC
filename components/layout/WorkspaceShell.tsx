"use client";

/**
 * Shared app-shell frame for the ORG-STAFF workspaces (/editor + /va).
 *
 * Mirrors the authenticated {@link AppLayout} chrome — mobile top bar with the
 * Ripple logo + hamburger, a mobile slide-out sidebar, a collapsible desktop
 * sidebar, and the same max-width content container / design tokens — but wraps
 * the MONEY-FREE {@link WorkspaceSidebar} instead of the creator Sidebar, and
 * drops the creator-only pieces (notification bell, help widget, trial/
 * reconcile gates, impersonation banners). Editors/VAs now get the real app
 * shell instead of a bare "Ripple · Workspace" header.
 *
 * The route stays shell-LESS at the AppLayout level (lib/route-classification
 * marks /editor + /va shell-less), so the creator Sidebar — with its Finances,
 * plan CTAs and onboarding redirects — is never mounted around a staff session.
 * This shell is the ONLY chrome they see.
 */

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { Menu, PanelLeft, X } from "lucide-react";
import { NotificationInbox } from "@/components/notifications/NotificationInbox";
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

  // Desktop sidebar collapse — persisted so the choice survives reloads. A
  // workspace-scoped key keeps it independent of the creator sidebar toggle.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const stored = window.localStorage.getItem(
        "ripple:workspace-sidebar-collapsed",
      );
      if (stored === "1") setSidebarCollapsed(true);
    } catch {
      // localStorage unavailable — fall back to default (expanded)
    }
  }, []);
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(
        "ripple:workspace-sidebar-collapsed",
        sidebarCollapsed ? "1" : "0",
      );
    } catch {
      // ignore
    }
  }, [sidebarCollapsed]);
  const collapseSidebar = useCallback(() => setSidebarCollapsed(true), []);
  const expandSidebar = useCallback(() => setSidebarCollapsed(false), []);

  return (
    <div className="flex h-screen overflow-hidden flex-col">
      {/* Mobile top bar — visible below lg */}
      <div className="flex items-center gap-3 px-4 h-14 shrink-0 glass-panel border-b border-themed lg:hidden">
        <button
          type="button"
          onClick={() => setMobileOpen(true)}
          className="p-2 rounded-lg text-themed-muted hover:bg-themed-hover hover:text-themed transition-colors"
          aria-label="Open menu"
        >
          <Menu className="h-5 w-5" />
        </button>
        <Link href={homeHref} className="flex items-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/logo-black.webp"
            alt="RippleUGC logo"
            data-logo-variant="dark"
            className="h-8 dark:hidden"
          />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/logo-white.webp"
            alt="RippleUGC logo"
            data-logo-variant="light"
            className="h-8 hidden dark:block"
          />
        </Link>
        <div className="ml-auto">
          <NotificationInbox />
        </div>
      </div>

      {/* Mobile slide-out sidebar */}
      <AnimatePresence>
        {mobileOpen && (
          <>
            {/* Backdrop */}
            <motion.div
              className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm lg:hidden"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              onClick={closeMobile}
            />

            {/* Panel — slides from left */}
            <motion.div
              className="fixed inset-y-0 left-0 z-50 w-60 flex flex-col bg-[var(--surface)] border-r border-themed lg:hidden"
              initial={{ x: "-100%" }}
              animate={{ x: 0 }}
              exit={{ x: "-100%" }}
              transition={{ type: "spring", damping: 30, stiffness: 300 }}
            >
              {/* Close button */}
              <div className="absolute top-4 right-4 z-10">
                <button
                  type="button"
                  onClick={closeMobile}
                  className="p-2 rounded-lg bg-black/5 dark:bg-white/5 text-themed-muted hover:text-themed hover:bg-black/10 dark:hover:bg-white/10 transition-colors"
                  aria-label="Close menu"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <WorkspaceSidebarContent
                roleLabel={roleLabel}
                homeHref={homeHref}
                navItems={navItems}
                assigneeNav={assigneeNav}
                onNavigate={closeMobile}
              />
            </motion.div>
          </>
        )}
      </AnimatePresence>

      <div className="hidden lg:block fixed top-2.5 right-3 z-40">
        <NotificationInbox />
      </div>
      <div className="flex flex-1 overflow-hidden">
        {/* Desktop sidebar — hidden below lg. Width animates between
            w-60 (expanded) and w-0 (collapsed). */}
        <div
          className={
            "hidden lg:flex overflow-hidden transition-[width] duration-200 ease-out " +
            (sidebarCollapsed ? "w-0" : "w-60")
          }
          aria-hidden={sidebarCollapsed}
        >
          <WorkspaceSidebar
            roleLabel={roleLabel}
            homeHref={homeHref}
            navItems={navItems}
            assigneeNav={assigneeNav}
            onCollapse={collapseSidebar}
          />
        </div>
        <main className="flex-1 overflow-y-auto relative z-10">
          <div className="mx-auto max-w-[1600px] px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 py-6 lg:py-8 2xl:py-10">
            {children}
          </div>
        </main>
      </div>

      {/* Floating expand button — only when the desktop sidebar is collapsed. */}
      {sidebarCollapsed && (
        <button
          type="button"
          onClick={expandSidebar}
          aria-label="Open sidebar"
          className="hidden lg:inline-flex fixed top-4 left-4 z-30 items-center justify-center h-9 w-9 rounded-lg bg-[var(--surface)] border border-themed text-themed-muted hover:bg-[var(--surface-hover)] hover:text-themed shadow-sm transition-colors"
        >
          <PanelLeft className="h-5 w-5" />
        </button>
      )}
    </div>
  );
};
