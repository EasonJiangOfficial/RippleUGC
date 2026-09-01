"use client";

/**
 * Visual harness for the APP CHROME — the frame every signed-in page wears.
 *
 * The chrome is the one surface the existing harness could not reach: it only
 * renders inside `AppLayout`'s authenticated branch, and `/review/*` is
 * classified public + shell-less (lib/route-classification.ts), which is
 * exactly what makes the harness reachable in the first place. So the shell
 * COLUMN here is a faithful recreation of that branch (fidelity level 2, see
 * e2e/visual/README.md) while every part actually under review is the REAL
 * component: `components/layout/Sidebar.tsx`, and all six shell banners.
 *
 * What it exists to show, which nothing else can:
 *   - the banner stack at 0, 1 and 3 rows, in both tones an identity row can
 *     take, with the notification bell floating over it;
 *   - the sidebar's nav, footer plan card and profile menu in both themes;
 *   - the mobile drawer open and closed at 390px.
 *
 * Every fetch the chrome fires on mount is stubbed (never a query, never a
 * credential) — same contract as SidebarReferralsMenu.tsx, which this follows.
 */

import { useState } from "react";
import Link from "next/link";
import { Menu } from "lucide-react";
import { SessionProvider } from "next-auth/react";
// Next only resolves `usePathname()` from its own router context, which does
// not exist on a harness route mounted outside the app tree. Providing it is
// the only way to render the sidebar's ACTIVE row here — otherwise every
// screenshot of the nav would show four inactive items and prove nothing about
// the accent indicator.
import {
  PathnameContext,
  NavigationPromisesContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { ToastProvider } from "@/lib/toast-context";
import { cn } from "@/lib/utils";
import { Sheet, SheetContent, SheetTitle } from "@/components/shadcn/sheet";
import { Sidebar, SidebarContent } from "@/components/layout/Sidebar";
import { GlobalNotificationBell } from "@/components/layout/GlobalNotificationBell";
import { ImpersonationBanner } from "@/components/ImpersonationBanner";
import { AdminImpersonationBanner } from "@/components/AdminImpersonationBanner";
import { PreviewRoleBanner } from "@/components/PreviewRoleBanner";
import { StudentViewBanner } from "@/components/StudentViewBanner";
import { ReconnectAccountsBanner } from "@/components/ReconnectAccountsBanner";
import { PostingPausedBanner } from "@/components/PostingPausedBanner";
import { PlatformDegradedBanner } from "@/components/PlatformDegradedBanner";

/** Which banners the case puts on screen. */
export type ChromeBanners =
  | "none"
  /** One system notice. */
  | "paused"
  /** The advisory TikTok/YouTube notice on its own (PLATFORM_DEGRADED). */
  | "degraded"
  /** The worst reachable stack: one DANGER identity row + both notices. */
  | "three-danger"
  /** The same depth with a WARNING identity row, so both tones get judged. */
  | "three-warning";

export interface AppChromeCase {
  banners: ChromeBanners;
  /** Force the mobile drawer open (it is a click-only state otherwise). */
  drawerOpen: boolean;
  /** "trial" renders the sidebar's trial progress card; "pro" renders none. */
  plan: "trial" | "pro";
  /** Collapse the desktop sidebar to its icon rail. */
  rail: boolean;
}

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function installStubFetch(kase: AppChromeCase) {
  const real = window.fetch;
  const identity = kase.banners;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );

    if (url.includes("/api/admin/impersonate/status")) {
      return jsonResponse(
        identity === "three-danger"
          ? {
              impersonating: true,
              target: {
                id: "target-1",
                name: "Jomar Delacruz",
                email: "jomar@example.invalid",
                image: null,
                role: "CREATOR",
                orgType: "BRAND",
                brandName: null,
                isCoachingAccount: false,
                teamMemberships: [],
              },
            }
          : { impersonating: false, target: null },
      );
    }
    if (url.includes("/api/community/impersonate/status")) {
      return jsonResponse(
        identity === "three-warning"
          ? { impersonating: true, name: "Priya Raman", home: "/community/dashboard" }
          : { impersonating: false, name: null, home: null },
      );
    }
    if (url.includes("/api/org/preview-role/status")) {
      return jsonResponse({ previewing: false, role: null, name: null, home: null });
    }
    if (url.includes("/api/community/student-view/status")) {
      return jsonResponse({ previewing: false, communityName: null });
    }
    if (url.includes("/api/accounts")) {
      return jsonResponse(
        identity === "three-danger" || identity === "three-warning"
          ? [
              { id: "a1", platform: "INSTAGRAM", tokenExpired: true },
              { id: "a2", platform: "TIKTOK", tokenExpired: true },
            ]
          : [],
      );
    }
    if (url.includes("/api/user/plan")) {
      return jsonResponse(
        kase.plan === "trial"
          ? {
              plan: "FREE",
              trialUser: true,
              trialPostsUsed: 2,
              trial: { isTrialing: true, trialExpired: false, daysLeft: 0 },
            }
          : {
              plan: "PRO",
              trialUser: false,
              trial: { isTrialing: false, trialExpired: false, daysLeft: 0 },
            },
      );
    }
    if (url.includes("/api/user/profile")) {
      return jsonResponse({ image: null, joinDiscordDismissed: false });
    }
    if (url.includes("/api/creator/onboarding-roadmap")) {
      return jsonResponse({
        steps: [
          { id: "campaign", title: "Set up your campaign", description: "d", href: "/campaigns", completed: true, skipped: false },
          { id: "drive", title: "Connect posting source", description: "d", href: "/posts/create", completed: true, skipped: false },
          { id: "accounts", title: "Connect your accounts", description: "d", href: "/accounts", completed: true, skipped: false },
          { id: "plan", title: "Plan your first week", description: "d", href: "/posts/create", completed: true, skipped: false },
          { id: "publish", title: "Publish your first video", description: "d", href: "/posts/create", completed: true, skipped: false },
        ],
        nextStep: null,
      });
    }
    if (url.includes("/api/")) return jsonResponse({});
    return real(input as RequestInfo, init);
  }) as typeof fetch;
}

export function AppChromeShell({ kase }: { kase: AppChromeCase }) {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(kase);
    return null;
  });
  const [drawerOpen, setDrawerOpen] = useState(kase.drawerOpen);

  const session = {
    user: {
      id: "creator-fixture",
      name: "Jamie Rivera",
      email: "jamie@example.invalid",
      role: "CREATOR",
    },
    expires: "2099-01-01T00:00:00.000Z",
  };

  return (
    /* In DEV, usePathname() prefers NavigationPromisesContext over
       PathnameContext, and the app tree supplies one — so it has to be blanked
       here or the override below is ignored. */
    <NavigationPromisesContext.Provider value={null}>
    <PathnameContext.Provider value="/posts/create">
    <SessionProvider session={session as never}>
      <ToastProvider>
        {/* The shell column, copied from AppLayout's authenticated branch. */}
        <div className="flex h-screen overflow-hidden flex-col">
          <AdminImpersonationBanner />
          <ImpersonationBanner>
            <PreviewRoleBanner />
            <StudentViewBanner />
            <PostingPausedBanner
              paused={kase.banners !== "none" && kase.banners !== "degraded"}
            />
            <PlatformDegradedBanner degraded={kase.banners === "degraded"} />
            <ReconnectAccountsBanner />
            <GlobalNotificationBell />

            <div className="flex items-center gap-3 px-3 h-14 shrink-0 bg-[var(--surface)] border-b border-themed lg:hidden">
              <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                className="inline-flex h-11 w-11 items-center justify-center rounded-md text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed"
                aria-label="Open menu"
              >
                <Menu className="h-[18px] w-[18px]" />
              </button>
              <Link href="#" className="flex items-center">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/logo-black.webp" alt="RippleUGC logo" className="h-7 dark:hidden" />
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/logo-white.webp" alt="RippleUGC logo" className="h-7 hidden dark:block" />
              </Link>
            </div>

            <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
              <SheetContent
                side="left"
                className="w-60 max-w-[80vw] flex flex-col gap-0 p-0 bg-[var(--surface)] border-r border-themed lg:hidden"
              >
                <SheetTitle className="sr-only">Navigation menu</SheetTitle>
                <SidebarContent onNavigate={() => setDrawerOpen(false)} />
              </SheetContent>
            </Sheet>

            <div className="flex flex-1 overflow-hidden">
              <div className={cn("hidden lg:flex shrink-0", kase.rail ? "w-16" : "w-60")}>
                <Sidebar collapsed={kase.rail} onToggleCollapse={() => {}} />
              </div>
              <main className="flex-1 overflow-y-auto relative z-10">
                <div className="mx-auto max-w-[1600px] px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 py-6 lg:py-8 2xl:py-10">
                  <h1 className="text-heading-3 text-themed">Auto Poster</h1>
                  <p className="mt-2 text-body-sm text-themed-muted">
                    Page content sits here. It is deliberately plain: this
                    harness is evidence about the frame, not about a page.
                  </p>
                  <div className="mt-6 grid gap-3 sm:grid-cols-2">
                    {["Scheduled", "Published", "Drafts", "Needs review"].map((label) => (
                      <div key={label} className="surface-card p-4">
                        <p className="text-label text-themed-muted">{label}</p>
                        <p className="nums mt-1 text-heading-3 text-themed">12</p>
                      </div>
                    ))}
                  </div>
                </div>
              </main>
            </div>
          </ImpersonationBanner>
        </div>
      </ToastProvider>
    </SessionProvider>
    </PathnameContext.Provider>
    </NavigationPromisesContext.Provider>
  );
}
