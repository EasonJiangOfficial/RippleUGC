"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Sidebar, SidebarContent } from "./Sidebar";
import { TrialGate } from "./TrialGate";
import { ReconcileGate } from "./ReconcileGate";
import { useSession } from "next-auth/react";
import { useRouter, usePathname } from "next/navigation";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { ToastProvider } from "@/lib/toast-context";
import { PendingInviteResolver } from "@/components/invites/PendingInviteResolver";
import { isResolvingPendingInvite } from "@/lib/invites/pending-invite-storage";
import { ToastWrapper } from "@/components/ui/ToastWrapper";
import { Menu } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  Sheet,
  SheetContent,
  SheetTitle,
} from "@/components/shadcn/sheet";
import Link from "next/link";
import { HelpWidget } from "@/components/help/HelpWidget";
import { GlobalNotificationBell } from "@/components/layout/GlobalNotificationBell";
import { ImpersonationBanner } from "@/components/ImpersonationBanner";
import { AdminImpersonationBanner } from "@/components/AdminImpersonationBanner";
import { PreviewRoleBanner } from "@/components/PreviewRoleBanner";
import { StudentViewBanner } from "@/components/StudentViewBanner";
import { ReconnectAccountsBanner } from "@/components/ReconnectAccountsBanner";
import { TikTokBusinessReconnectBanner } from "@/components/TikTokBusinessReconnectBanner";
import { PostingPausedBanner } from "@/components/PostingPausedBanner";
import { PlatformDegradedBanner } from "@/components/PlatformDegradedBanner";
import { classifyRoute, isShellLessRoute } from "@/lib/route-classification";
import { safeInternalPath } from "@/lib/safe-redirect";
import { useSidebarCollapse } from "@/components/layout/useSidebarCollapse";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";
import { adminActAsWorkspaceRedirect } from "@/lib/admin/act-as-routing";
import { useImpersonationStatus } from "@/lib/community/use-impersonation";
import {
  resolveHomeWorkspace,
  workspaceDashboard,
} from "@/lib/team/workspace";
import { CREATOR_HOME } from "@/lib/onboarding/home";

export const AppLayout = ({
  children,
  postingPaused = false,
  platformDegraded = false,
}: {
  children: React.ReactNode;
  /** Server-read `POSTING_PAUSED` (app/layout.tsx). Drives the shell-wide
   * maintenance notice; see components/PostingPausedBanner.tsx. */
  postingPaused?: boolean;
  /** Server-read `PLATFORM_DEGRADED` (app/layout.tsx). Drives the advisory
   * TikTok/YouTube notice. NOT a kill switch and NOT the same thing as
   * `postingPaused`; see lib/posting/platform-degraded.ts. */
  platformDegraded?: boolean;
}) => {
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

  // Desktop sidebar icon-rail collapse — persisted to localStorage (shared hook).
  const { collapsed: sidebarCollapsed, toggle: toggleSidebar } =
    useSidebarCollapse("ripple:sidebar-collapsed");

  // Pathname classification lives in lib/route-classification.ts so the
  // rules are unit-testable without React/jsdom. The /portfolio/ relay
  // (`/portfolio/[id]/keep`) is treated as public + shell-less there —
  // adding it inline here previously meant unauthenticated visitors saw
  // only a loading spinner before being redirected to /login (the deployed
  // portfolio's "Keep this site live" button visitor is almost never
  // logged into Ripple).
  const { isPublicPage, isOnboarding, isPortfolioMaker, isPortfolioRelay, isMarketplace, isVaWorkspace, isEditor, isCommunityMemberView } =
    classifyRoute(pathname);

  useEffect(() => {
    if (status === "unauthenticated" && !isPublicPage) {
      // Preserve the destination across the login round-trip (e.g. a
      // community invite link deep-linking straight to
      // /community-view/[communityId]) instead of dropping it — app/login's
      // resolveLoginRedirect (lib/account-home.ts) already honors an explicit
      // callbackUrl over its default landing for a plain creator, so setting
      // it here is enough; safeInternalPath is reused (not a new validator)
      // as belt-and-suspenders even though `pathname` is router-derived, not
      // user input.
      const dest = safeInternalPath(pathname, "");
      router.push(dest ? `/login?callbackUrl=${encodeURIComponent(dest)}` : "/login");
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

    if (
      status === "authenticated" &&
      !isPublicPage &&
      !isOnboarding &&
      !isCommunityMemberView &&
      !isEditor &&
      !isVaWorkspace
    ) {
      // isCommunityMemberView (/community-view/[communityId]) is exempt: a
      // creator who joined a community via its invite link/code must be able
      // to browse it (leaderboard/courses/roadmap, no money/posting) even if
      // onboardingCompleted hasn't flipped yet — the invite is useless if it
      // just bounces them into a forced setup flow instead.
      //
      // isEditor / isVaWorkspace are exempt for the same class of reason: those
      // are shell-less staff seats. The BRAND-role bounce below sends the
      // viewer to /onboarding/brand, which is the ORG OWNER's driver.js tour.
      // A seat holder cannot finish it, so ejecting them there walls them out
      // of the only workspace they have. Classifiers already live in
      // lib/route-classification.ts — do not invent a third predicate.
      //
      // Creator model (2026-07-28): do NOT force the first-campaign wizard.
      // New creators auto-complete the legacy `onboardingCompleted` flag and
      // land on Auto Poster (`CREATOR_HOME`), where the Ripple setup roadmap
      // already unlocks nav as they connect campaign / drive / accounts.
      // `/onboarding` remains available for Settings "Replay Setup Guide"
      // (isOnboarding exempts this gate). Brand/community tours stay intact.
      //
      // Suppress while PendingInviteResolver is auto-accepting an invite:
      // joining an org completes onboarding server-side, but a stale profile
      // fetch can still read onboardingCompleted=false. The resolver (child
      // effect) sets this flag before this (parent) effect runs.
      if (isResolvingPendingInvite()) return;
      fetch("/api/user/profile")
        .then((r) => (r.ok ? r.json() : null))
        .then((profile) => {
          if (!profile || profile.onboardingCompleted) return;
          // Re-check: the invite may have started resolving after the fetch began.
          if (isResolvingPendingInvite()) return;
          // Admins are never forced through onboarding. An operator granting
          // themselves (or a teammate) admin is doing support/QA, not signing
          // up — bouncing them into the brand setup wizard on every page load
          // makes the account unusable for the thing it was granted for.
          //
          // `adminRole` ONLY — deliberately NOT `plan === "ADMIN"`.
          //
          // These look interchangeable and are not. `adminRole` is how admin
          // access is granted (app/api/admin/route.ts:5) and is what gates the
          // /admin panel. `plan: "ADMIN"` is the "admin-override sentinel"
          // (lib/trial-gate.ts:46) — a COMP: an operator-granted free unlimited
          // account, given to partners, friends and test users who have no
          // admin powers at all. They are ordinary users who genuinely need
          // onboarding, and the two are independent fields on the admin PATCH
          // so a comp never implies the role.
          //
          // An earlier version of this check ORed the two, copying the pair in
          // lib/portfolio/entitlement.ts#isFreePortfolioPlan. That was wrong:
          // that function answers a BILLING question ("is this portfolio
          // free?"), which both fields legitimately answer. This is an IDENTITY
          // question ("is this person staff?"), which only adminRole answers.
          // Do not re-add the plan arm.
          //
          // Deliberately does NOT write onboardingCompleted: the flag should
          // keep telling the truth about whether they actually onboarded, so
          // revoking admin restores normal behaviour rather than leaving a
          // permanently-skipped account behind.
          if (profile.adminRole === "ADMIN") return;
          if (profile.role === "BRAND") {
            // SAY WHY. An org row with `onboardingCompleted = false` ejects
            // EVERY workspace route to /onboarding/brand, silently — and the
            // route it ejects from is often mid-render, so the symptom that
            // reaches a developer is whatever that page does when it is torn
            // down. On /editor it surfaced as React's "Rendered more hooks
            // than during the previous render", which points at the editor
            // component and not at this line; the crash vanished the moment
            // the flag was flipped, after about an hour spent in the wrong
            // subsystem (report from PR #1477).
            //
            // One console line is the whole fix: the next person reads the
            // org state instead of re-deriving it. Deliberately NOT a toast —
            // this fires on a redirect the user is meant to follow, and the
            // audience for it is whoever is debugging, not the viewer.
            console.warn(
              `[onboarding] This account has onboardingCompleted = false, so ` +
                `${pathname} is being redirected to /onboarding/brand. Any ` +
                `render error you see on the route you just left is the ` +
                `teardown, not the cause — finish or skip onboarding first.`,
            );
            router.push("/onboarding/brand");
            return;
          }
          // Creators: mark the legacy flag done (idempotent) and land on Auto Poster.
          void fetch("/api/user/onboarding-complete", { method: "PATCH" }).catch(
            () => {},
          );
          if (pathname !== CREATOR_HOME) {
            router.push(CREATOR_HOME);
          }
        })
        .catch(() => {});
    }
  }, [
    status,
    isPublicPage,
    isOnboarding,
    isCommunityMemberView,
    isEditor,
    isVaWorkspace,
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
    return <RippleLoader variant="drop" />;
  }

  // Portfolio Maker is shell-less only for anonymous visitors (logged-in
  // creators see the public tool inside the normal sidebar). The
  // /portfolio/[id]/keep relay stays shell-less for EVERY visitor — see
  // lib/route-classification.ts for the full rule set.
  const isShellLessPage = isShellLessRoute(
    {
      isPublicPage,
      isOnboarding,
      isPortfolioMaker,
      isPortfolioRelay,
      isMarketplace,
      isVaWorkspace,
      isEditor,
      isCommunityMemberView,
    },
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
        {status === "authenticated" && <PreviewRoleBanner />}
        {status === "authenticated" && <StudentViewBanner />}
        {/* ⚠️ Product announcements are IN-APP ONLY. Owner, twice: "announcments
            should only be visible in the app not the landing page".

            Gating these on `status === "authenticated"` was NOT enough and is
            the bug that shipped: a SIGNED-IN owner browsing the marketing site
            is still authenticated, so the notice rendered over the landing
            page's own fixed header, on top of the logo and nav.

            The honest predicate is the ROUTE, not the session. `isPublicPage`
            covers the marketing and auth surfaces; the remaining shell-less
            routes (onboarding, /pricing, /admin) are genuinely in-app, so they
            keep both notices. The three banners above are deliberately NOT
            route-gated: they report who you are acting as, which must stay
            visible everywhere an act-as session can reach. */}
        {status === "authenticated" && !isPublicPage && (
          <PostingPausedBanner paused={postingPaused} />
        )}
        {status === "authenticated" && !isPublicPage && (
          <PlatformDegradedBanner degraded={platformDegraded} />
        )}
        {status === "authenticated" && !isPublicPage && (
          <ReconnectAccountsBanner />
        )}
        {status === "authenticated" && !isPublicPage && (
          <TikTokBusinessReconnectBanner />
        )}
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
      <div className="flex h-screen overflow-hidden flex-col">
        {/* ══ THE BANNER STACK ═════════════════════════════════════════════
            Every shell banner is IN FLOW here, in one priority order, sharing
            one row primitive (components/layout/BannerRow.tsx).

            Three of these used to be `fixed inset-x-0 top-0` with hand-picked
            z-indexes. That was not a stack: the rows sat ON TOP of each other
            at the same offset, so a second live banner HID the first, and all
            of them painted over the sidebar header and the mobile menu button.
            In flow they cost the content area their height instead of covering
            the nav, and `h-screen` on this column means the page still never
            grows a second scrollbar.

            HOW MANY CAN SHOW AT ONCE: four.
              1. ONE identity row. The four identity modes (admin act-as,
                 community view-as, org preview-role, student view) are started
                 by a POST, and middleware.ts 403s every non-GET /api/ request
                 while any read-only cookie is set, so a second mode cannot be
                 entered from inside the first.
              2. Posting paused.
              3. TikTok/YouTube degraded (advisory; a different env var and a
                 different message from row 2, and in practice the two are not
                 turned on together — one says posting is OFF, the other says
                 posting is on but two platforms are unreliable).
              4. Reconnect accounts.
            Nothing beyond four is reachable, so nothing is truncated or
            queued: at 1440px four rows cost about 130px of an 900px viewport.
            Below `sm` the two long system notices clamp to two lines with a
            Show more toggle (the full text stays in the DOM), which is what
            keeps three rows off a 390px screen's knees.

            ORDER is loudest-identity-first, then service state, then account
            state. Admin act-as leads because it is the only mode that can
            WRITE as somebody else. */}
        <AdminImpersonationBanner />
        <ImpersonationBanner>
        <PreviewRoleBanner />
        <StudentViewBanner />
        {/* OUTSIDE TrialGate — a notice must never sit behind a plan gate. */}
        <PostingPausedBanner paused={postingPaused} />
        {/* Advisory, and also OUTSIDE TrialGate: a lapsed-trial creator still
            needs to know why their TikTok/YouTube posts are failing. */}
        <PlatformDegradedBanner degraded={platformDegraded} />
        {/* States a different thing from the maintenance notice, never that
            posting is down. Renders nothing unless this creator actually has a
            dead connection. */}
        <ReconnectAccountsBanner />
        {/* The TikTok Business migration announcement. Its own row and its own
            permanent dismissal — see TikTokBusinessReconnectBanner.tsx.
            Renders nothing unless this creator actually has a TikTok account
            still on the old connection. */}
        <TikTokBusinessReconnectBanner />
        {/* Global notification bell — see GlobalNotificationBell.tsx for the
            visibility gate (org showNotificationBell preference). */}
        <GlobalNotificationBell />
        {/* Mobile top bar. `.glass-panel` carried the 12px CARD radius, which
            is wrong on a full-bleed bar: flat surface, one hairline, elevation
            from the border (spec §5). The button stays a 44px touch target. */}
        <div className="flex items-center gap-3 px-3 h-14 shrink-0 bg-[var(--surface)] border-b border-themed lg:hidden">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="inline-flex h-11 w-11 items-center justify-center rounded-md text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
            aria-label="Open menu"
          >
            <Menu className="h-[18px] w-[18px]" />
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

        {/* Mobile slide-out sidebar — shadcn Sheet drawer. Same nav entries and
            behavior as desktop (renders SidebarContent); closes on nav + route
            change (closeMobile / the pathname effect above). */}
        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
          <SheetContent
            side="left"
            className="w-60 max-w-[80vw] flex flex-col gap-0 p-0 bg-[var(--surface)] border-r border-themed lg:hidden"
          >
            <SheetTitle className="sr-only">Navigation menu</SheetTitle>
            <SidebarContent onNavigate={closeMobile} />
          </SheetContent>
        </Sheet>

        <div className="flex flex-1 overflow-hidden">
          {/* Desktop sidebar — hidden below lg. Width animates between
              w-60 (expanded) and the w-16 icon rail (collapsed); the rail keeps
              every nav item as an icon+tooltip (see Sidebar collapsed mode). */}
          <div
            className={cn(
              "hidden lg:flex shrink-0 transition-[width] duration-200 ease-out",
              sidebarCollapsed ? "w-16" : "w-60",
            )}
          >
            <Sidebar collapsed={sidebarCollapsed} onToggleCollapse={toggleSidebar} />
          </div>
          <main className="flex-1 overflow-y-auto relative z-10">
            <div className="mx-auto max-w-[1600px] px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 py-6 lg:py-8 2xl:py-10">
              <TrialGate>
                <ReconcileGate>{children}</ReconcileGate>
              </TrialGate>
            </div>
          </main>
        </div>

        <HelpWidget />
        </ImpersonationBanner>
      </div>
    </ToastProvider>
  );
};
