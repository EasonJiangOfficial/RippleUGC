"use client";

import React, { useEffect, useState } from "react";
import { Sidebar } from "./Sidebar";
import { useSession } from "next-auth/react";
import { useRouter, usePathname } from "next/navigation";
import { Spinner } from "@/components/ui/Spinner";
import { ToastProvider } from "@/lib/toast-context";
import { ToastWrapper } from "@/components/ui/ToastWrapper";

export const AppLayout = ({ children }: { children: React.ReactNode }) => {
  const { data: session, status } = useSession();
  const router = useRouter();
  const pathname = usePathname();

  const isAuthPage = pathname === "/login" || pathname === "/register" || pathname === "/forgot-password";
  const isPreviewPage = pathname.startsWith("/preview");
  const isLegalPage = pathname === "/privacy" || pathname === "/terms";
  const isPublicPage = pathname === "/" || pathname === "/admin" || isAuthPage || isPreviewPage || isLegalPage;
  const isOnboarding = pathname === "/onboarding";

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
          // User has NOT completed onboarding — redirect to demo tutorial
          router.push("/onboarding");
        })
        .catch(() => {});
    }
  }, [status, isPublicPage, isOnboarding, router, pathname, session]);

  if (status === "loading" && !isPublicPage) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  // If on public/auth/onboarding page or unauthenticated, don't show sidebar
  if (isPublicPage || isOnboarding || status === "unauthenticated") {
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
        <div className="flex flex-1 overflow-hidden">
          <Sidebar />
          <main className="flex-1 overflow-y-auto relative z-10">
            <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
              {children}
            </div>
          </main>
        </div>
      </div>
    </ToastProvider>
  );
};
