"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Sidebar, SidebarContent } from "./Sidebar";
import { TrialGate } from "./TrialGate";
import { useSession } from "next-auth/react";
import { useRouter, usePathname } from "next/navigation";
import { Spinner } from "@/components/ui/Spinner";
import { ToastProvider } from "@/lib/toast-context";
import { ToastWrapper } from "@/components/ui/ToastWrapper";
import { Menu, X } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import Link from "next/link";
import { HelpWidget } from "@/components/help/HelpWidget";

export const AppLayout = ({ children }: { children: React.ReactNode }) => {
  const { data: session, status } = useSession();
  const router = useRouter();
  const pathname = usePathname();

  // Mobile sidebar state — must be declared before early returns (React hooks rules)
  const [mobileOpen, setMobileOpen] = useState(false);
  const closeMobile = useCallback(() => setMobileOpen(false), []);

  const isAuthPage = pathname.startsWith("/login") || pathname.startsWith("/register") || pathname === "/forgot-password";
  const isPreviewPage = pathname.startsWith("/preview");
  const isLegalPage = pathname === "/privacy" || pathname === "/terms";
  const isInvitePage = pathname.startsWith("/invites");
  // /pricing and /pricing/decide both render without the app shell. The
  // decision page is a full-screen trial gate — keeping the sidebar off it
  // means an expired-trial user cannot navigate away without deciding.
  const isPricingPage = pathname === "/pricing" || pathname.startsWith("/pricing/");
  // Portfolio Maker is a hybrid route: anonymous visitors use it as a public,
  // no-login tool, but a logged-in creator should see it inside the normal
  // app shell (sidebar + nav). So it never forces a login redirect, yet it
  // is NOT treated as shell-less when the user is authenticated.
  const isPortfolioMaker = pathname.startsWith("/portfolio-maker");
  const isPublicPage = pathname === "/" || pathname === "/admin" || isAuthPage || isPreviewPage || isLegalPage || isInvitePage || isPricingPage || isPortfolioMaker;
  const isOnboarding = pathname === "/onboarding" || pathname === "/onboarding/brand";

  useEffect(() => {
    if (status === "unauthenticated" && !isPublicPage) {
      router.push("/login");
      return;
    }

    if (status === "authenticated" && !isPublicPage && !isOnboarding) {
      // Check onboarding from DB — redirect to /onboarding if not completed
      fetch("/api/user/profile")
        .then((r) => r.ok ? r.json() : null)
        .then((profile) => {
          if (!profile || profile.onboardingCompleted) return;
          // User has NOT completed onboarding — brands get the brand tour, creators get the creator tour
          const onboardingPath = profile.role === "BRAND" ? "/onboarding/brand" : "/onboarding";
          router.push(onboardingPath);
        })
        .catch(() => {});
    }
  }, [status, isPublicPage, isOnboarding, router, pathname, session]);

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

  // Portfolio Maker is shell-less only for anonymous visitors. An
  // authenticated creator on /portfolio-maker falls through to the full app
  // shell below so the sidebar/nav render around it.
  const isShellLessPage =
    (isPublicPage && !(isPortfolioMaker && status === "authenticated")) ||
    isOnboarding ||
    status === "unauthenticated";

  // If on public/auth/onboarding page or unauthenticated, don't show sidebar
  if (isShellLessPage) {
    return (
      <ToastProvider>
        <ToastWrapper />
        <main className="min-h-screen w-full relative z-10">{children}</main>
      </ToastProvider>
    );
  }

  // Authenticated layout — always show creator sidebar
  return (
    <ToastProvider>
      <ToastWrapper />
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
          <Link href="/dashboard" className="flex items-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo-black.webp"
              alt="RippleUGC logo"
              className="h-8 dark:hidden"
            />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo-white.webp"
              alt="RippleUGC logo"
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
          {/* Desktop sidebar — hidden below lg */}
          <div className="hidden lg:flex">
            <Sidebar />
          </div>
          <main className="flex-1 overflow-y-auto relative z-10">
            <div className="mx-auto max-w-[1600px] px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 py-6 lg:py-8 2xl:py-10">
              <TrialGate>{children}</TrialGate>
            </div>
          </main>
        </div>
        <HelpWidget />
      </div>
    </ToastProvider>
  );
};
