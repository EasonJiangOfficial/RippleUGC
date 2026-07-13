"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Sidebar, SidebarContent } from "./Sidebar";
import { TrialGate } from "./TrialGate";
import { ReconcileGate } from "./ReconcileGate";
import { useSession } from "next-auth/react";
import { useRouter, usePathname } from "next/navigation";
import { Spinner } from "@/components/ui/Spinner";
import { ToastProvider } from "@/lib/toast-context";
import { PendingInviteResolver } from "@/components/invites/PendingInviteResolver";
import { isResolvingPendingInvite } from "@/lib/invites/pending-invite-storage";
import { ToastWrapper } from "@/components/ui/ToastWrapper";
import { Menu, X, PanelLeft } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import Link from "next/link";
import { HelpWidget } from "@/components/help/HelpWidget";
import { GlobalNotificationBell } from "@/components/layout/GlobalNotificationBell";
import { ImpersonationBanner } from "@/components/ImpersonationBanner";
import { AdminImpersonationBanner } from "@/components/AdminImpersonationBanner";
import { classifyRoute, isShellLessRoute } from "@/lib/route-classification";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";
import { adminActAsWorkspaceRedirect } from "@/lib/admin/act-as-routing";
import { useImpersonationStatus } from "@/lib/community/use-impersonation";
import {
  resolveHomeWorkspace,
  workspaceDashboard,
} from "@/lib/team/workspace";

export const AppLayout = ({ children }: { children: React.ReactNode }) => {
  const { data: session, status } = useSession();
  const router = useRouter();
  const pathname = usePathname();

  // Read-only "View as" status. A community leader is role=BRAND; while a live
  // impersonation session is in effect they browse the creator's pages, so the
  // brand-onboarding redirect below must NOT fire (it would eject them off the
  // creator dashboard). The httpOnly cookie can't be read client-side, so this
  // hook consults the status endpoint. Fails open to "not impersonating".
  const { impersonating, loading: impersonationLoading } =
    useImpersonationStatus();

  // Admin "Log in as" status — same problem as View-as, opposite direction:
  // while acting as a creator, the NextAuth JWT still belongs to the REAL
  // admin, so the coaching-home + onboarding redirects below would read the
  // ADMIN's claims and eject the session off the target's creator pages.
  // Wait for the status to resolve, then skip all redirect logic while live.
  const {
    impersonating: adminActingAs,
    target: adminActAsTarget,
    loading: adminActAsLoading,
  } = useAdminImpersonationStatus();

  // Mobile sidebar state — must be declared before early returns (React hooks rules)
  const [mobileOpen, setMobileOpen] = useState(false);
  const closeMobile = useCallback(() => setMobileOpen(false), []);

  // Desktop sidebar collapse state — persists to localStorage so the
  // user's choice survives reloads. Defaults to expanded. Reads on mount
  // (in useEffect) to avoid SSR/client hydration mismatches.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const stored = window.localStorage.getItem("ripple:sidebar-collapsed");
      if (stored === "1") setSidebarCollapsed(true);
    } catch {
      // localStorage unavailable — fall back to default (expanded)
    }
  }, []);
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(
        "ripple:sidebar-collapsed",
        sidebarCollapsed ? "1" : "0",
      );
    } catch {
      // ignore
    }
  }, [sidebarCollapsed]);
  const collapseSidebar = useCallback(() => setSidebarCollapsed(true), []);
  const expandSidebar = useCallback(() => setSidebarCollapsed(false), []);

  // Pathname classification lives in lib/route-classification.ts so the
  // rules are unit-testable without React/jsdom. The /portfolio/ relay
  // (`/portfolio/[id]/keep`) is treated as public + shell-less there —
  // adding it inline here previously meant unauthenticated visitors saw
  // only a loading spinner before being redirected to /login (the deployed
  // portfolio's "Keep this site live" button visitor is almost never
  // logged into Ripple).
  const { isPublicPage, isOnboarding, isPortfolioMaker, isPortfolioRelay, isMarketplace, isVaWorkspace, isEditor } =
    classifyRoute(pathname);

  useEffect(() => {
    if (status === "unauthenticated" && !isPublicPage) {
      router.push("/login");
      return;
    }

    // While impersonating, the BRAND-role leader is browsing the creator's app
    // read-only — never push them into brand onboarding. Wait for the status to
    // resolve before deciding (avoids a redirect flicker on first paint).
    // Same for an admin act-as session: the JWT belongs to the real admin,
    // so the coaching-home/onboarding logic below must never run on it.
    if (impersonationLoading || impersonating) return;
    if (adminActAsLoading) return;

    // Admin act-as: the JWT is still the real admin, so route by the TARGET
    // identity (status endpoint) — otherwise EDITOR/VA staff land on the
    // creator /dashboard with the student sidebar.
    if (adminActingAs && adminActAsTarget) {
      const staffRedirect = adminActAsWorkspaceRedirect(pathname, adminActAsTarget);
      if (staffRedirect) {
        router.replace(staffRedirect);
        return;
      }
      return;
    }

    // Coaching accounts (auto-provisioned by a brand/community TEAM invite)
    // home in their org workspace. Any path that drops them on the CREATOR
    // dashboard (e.g. a Google sign-in's default callbackUrl) is rerouted —
    // only the /dashboard landing is intercepted, so a coach who deliberately
    // browses other creator pages is never trapped. Hybrid creator+coach
    // accounts have isCoachingAccount=false and are unaffected. The
    // workspace pick is the SAME deterministic home rule as the /login
    // landing (lib/team/workspace.ts): brand over community, claims with a
    // missing orgType pick nothing until they refresh.
    if (status === "authenticated" && pathname === "/dashboard") {
      const u = session?.user as
        | {
            isCoachingAccount?: boolean;
            isCreatorEnabled?: boolean;
            teamMemberships?: { orgType?: string }[];
          }
        | undefined;
      // Dual-account: a coaching staffer (editor/VA) who opted INTO a creator
      // account came here deliberately (their WorkspaceSidebar "Creator" jump,
      // or a direct visit) — do NOT bounce them back to their org home. The
      // creator opt-in ADDS this surface on top of /editor|/va. A coaching
      // account WITHOUT the flag is still auto-homed as before.
      const homeKind =
        u?.isCoachingAccount && u?.isCreatorEnabled !== true
          ? resolveHomeWorkspace(u.teamMemberships ?? [])
          : null;
      if (homeKind) {
        router.replace(workspaceDashboard(homeKind));
        return;
      }
    }

    if (status === "authenticated" && !isPublicPage && !isOnboarding) {
      // Suppress the onboarding bounce while PendingInviteResolver is auto-
      // accepting an invite: joining an org completes onboarding, but our own
      // profile fetch can read a stale onboardingCompleted=false and push the
      // creator to /onboarding → /posts/create instead of the dashboard where
      // both roadmaps co-render. The resolver (child effect) sets this flag
      // before this (parent) effect runs, and navigates to /dashboard itself.
      if (isResolvingPendingInvite()) return;
      // Check onboarding from DB — redirect to /onboarding if not completed
      fetch("/api/user/profile")
        .then((r) => r.ok ? r.json() : null)
        .then((profile) => {
          if (!profile || profile.onboardingCompleted) return;
          // Re-check: the invite may have started resolving after the fetch began.
          if (isResolvingPendingInvite()) return;
          // User has NOT completed onboarding — brands get the brand tour, creators get the creator tour
          const onboardingPath = profile.role === "BRAND" ? "/onboarding/brand" : "/onboarding";
          router.push(onboardingPath);
        })
        .catch(() => {});
    }
  }, [
    status,
    isPublicPage,
    isOnboarding,
    router,
    pathname,
    session,
    impersonating,
    impersonationLoading,
    adminActingAs,
    adminActAsLoading,
    adminActAsTarget,
  ]);

  // Close mobile sidebar on route change
  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  if (status === "loading" && !isPublicPage) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  // Portfolio Maker is shell-less only for anonymous visitors (logged-in
  // creators see the public tool inside the normal sidebar). The
  // /portfolio/[id]/keep relay stays shell-less for EVERY visitor — see
  // lib/route-classification.ts for the full rule set.
  const isShellLessPage = isShellLessRoute(
    { isPublicPage, isOnboarding, isPortfolioMaker, isPortfolioRelay, isMarketplace, isVaWorkspace, isEditor },
    status,
  );

  // Only auto-consume a pending invite for the user's OWN session — never while
  // an admin is "logged in as" (writes resolve to the target) or a leader is
  // "viewing as" someone. A stale invite in the admin/leader's localStorage
  // must not join the impersonated creator to an org. Wait for both statuses to
  // resolve before deciding (Codex HIGH).
  const canResolvePendingInvite =
    status === "authenticated" &&
    !impersonationLoading &&
    !impersonating &&
    !adminActAsLoading &&
    !adminActingAs;

  // If on public/auth/onboarding page or unauthenticated, don't show sidebar
  if (isShellLessPage) {
    return (
      <ToastProvider>
        <ToastWrapper />
        {/* Auto-join a pending brand/community invite once signed in (covers
            shell-less surfaces the register redirect lands on: onboarding, and
            the invite pages themselves). */}
        {canResolvePendingInvite && <PendingInviteResolver />}
        {/* Admin "Log in as" must stay visible on authenticated shell-less
            surfaces too (onboarding, /pricing, /admin) so the admin always
            sees who they are acting as and can exit. Anonymous visitors never
            mount it (no session → no act-as session possible). */}
        {status === "authenticated" && <AdminImpersonationBanner />}
        <main className="min-h-screen w-full relative z-10">{children}</main>
      </ToastProvider>
    );
  }

  // Authenticated layout — always show creator sidebar
  return (
    <ToastProvider>
      <ToastWrapper />
      {/* Auto-join a pending brand/community invite once signed in (the
          shell-full path, e.g. /dashboard where the register redirect lands). */}
      {canResolvePendingInvite && <PendingInviteResolver />}
      <AdminImpersonationBanner />
      <ImpersonationBanner>
      <div className="flex h-screen overflow-hidden flex-col">
        {/* Global notification bell — see GlobalNotificationBell.tsx for the
            visibility gate (org showNotificationBell preference). */}
        <GlobalNotificationBell />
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
          <Link href="/dashboard" className="flex items-center">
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

                <SidebarContent onNavigate={closeMobile} />
              </motion.div>
            </>
          )}
        </AnimatePresence>

        <div className="flex flex-1 overflow-hidden">
          {/* Desktop sidebar — hidden below lg. Width animates between
              w-60 (expanded) and w-0 (collapsed). overflow-hidden clips
              the inner sidebar content while it animates away. */}
          <div
            className={
              "hidden lg:flex overflow-hidden transition-[width] duration-200 ease-out " +
              (sidebarCollapsed ? "w-0" : "w-60")
            }
            aria-hidden={sidebarCollapsed}
          >
            <Sidebar onCollapse={collapseSidebar} />
          </div>
          <main className="flex-1 overflow-y-auto relative z-10">
            <div className="mx-auto max-w-[1600px] px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 py-6 lg:py-8 2xl:py-10">
              <TrialGate>
                <ReconcileGate>{children}</ReconcileGate>
              </TrialGate>
            </div>
          </main>
        </div>

        {/* Floating expand button — only when desktop sidebar is
            collapsed. Hidden below lg so mobile keeps its hamburger. */}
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
        <HelpWidget />
      </div>
      </ImpersonationBanner>
    </ToastProvider>
  );
};
