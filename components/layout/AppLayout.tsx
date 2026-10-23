"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Sidebar, SidebarContent, RippleWordmark } from "./Sidebar";
import { TrialGate } from "./TrialGate";
import { ReconcileGate } from "./ReconcileGate";
import { useSession } from "next-auth/react";
import { hasAnyAdminGrant } from "@/lib/admin/surfaces";
import { useRouter, usePathname } from "next/navigation";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { ToastProvider } from "@/lib/toast-context";
import { PendingInviteResolver } from "@/components/invites/PendingInviteResolver";
import { isResolvingPendingInvite } from "@/lib/invites/pending-invite-storage";
import { ToastWrapper } from "@/components/ui/ToastWrapper";
import { TopupReturnCelebration } from "@/components/credits/TopupReturnCelebration";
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
import { YouTubeDirectReconnectBanner } from "@/components/YouTubeDirectReconnectBanner";
import { PostingPausedBanner } from "@/components/PostingPausedBanner";
import { CommunityFundingBanner } from "@/components/CommunityFundingBanner";
import { PlatformDegradedBanner } from "@/components/PlatformDegradedBanner";
import { V2LaunchBanner } from "@/components/V2LaunchBanner";
import { DiscordLinkDeadlineBanner } from "@/components/DiscordLinkDeadlineBanner";
import { DiscordRejoinBanner } from "@/components/DiscordRejoinBanner";
import { TimezoneSync } from "@/components/layout/TimezoneSync";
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
import {
  creatorOnboardingBounce,
  creatorOnboardingUnfinished,
  CREATOR_ROADMAP_PATH,
  type CreatorOnboardingRoadmap,
  type CreatorWelcomeVideo,
} from "@/lib/creator/onboarding-roadmap-shared";
import { V1MigrationNotice } from "@/components/plan/V1MigrationNotice";
import { WelcomeVideoModal } from "@/components/creator/WelcomeVideoModal";
import { sessionIsEditor } from "@/lib/editor/session";

export const AppLayout = ({
  children,
  postingPaused = false,
  platformDegraded = false,
  youtubeDirectRollout = false,
}: {
  children: React.ReactNode;
  /** Server-read `POSTING_PAUSED` (app/layout.tsx). Drives the shell-wide
   * maintenance notice; see components/PostingPausedBanner.tsx. */
  postingPaused?: boolean;
  /** Server-read `PLATFORM_DEGRADED` (app/layout.tsx). Drives the advisory
   * TikTok/YouTube notice. NOT a kill switch and NOT the same thing as
   * `postingPaused`; see lib/posting/platform-degraded.ts. */
  platformDegraded?: boolean;
  /** Server-read `YOUTUBE_DIRECT_ROLLOUT !== "off"` (app/layout.tsx). Off, the
   * YouTube reconnect prompt renders nothing and fetches nothing; see
   * components/YouTubeDirectReconnectBanner.tsx. */
  youtubeDirectRollout?: boolean;
}) => {
  const { data: session, status, update: updateSession } = useSession();
  const adminCapabilities = (
    session?.user as { adminCapabilities?: string[] } | undefined
  )?.adminCapabilities;
  const router = useRouter();
  const pathname = usePathname();

  // Read-only "View as" status. A community leader is role=BRAND; while a live
  // impersonation session is in effect they browse the creator's pages, so the
  // brand-onboarding redirect below must NOT fire (it would eject them off the
  // creator dashboard). The httpOnly cookie can't be read client-side, so this
  // hook consults the status endpoint. Fails open to "not impersonating".
  const { impersonating, loading: impersonationLoading } =
    useImpersonationStatus();

  /**
   * Latched the first time this session sees a FINISHED creator roadmap, which
   * stops the onboarding gate re-fetching `/api/creator/onboarding-roadmap` on
   * every navigation. Safe because the roadmap only ever moves toward done —
   * see the settle site below. Only the FINISHED answer latches.
   */
  const onboardingSettledRef = useRef(false);

  /**
   * THE FIRST-VISIT WELCOME POPUP's two inputs, from the roadmap this layout
   * already fetches for the onboarding gate — one request, not a second one.
   * `null` until that answer arrives, so nothing flashes on a slow network.
   */
  const [welcome, setWelcome] = useState<{
    video: CreatorWelcomeVideo | null;
    seen: boolean | undefined;
  } | null>(null);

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
      !isVaWorkspace &&
      !sessionIsEditor(session?.user as { role?: string; teamMemberships?: { role?: string }[] } | undefined)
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
      // Creator model (REVISED 2026-08-26): a creator whose SIX ROADMAP
      // PREDICATES are not all satisfied is sent to the roadmap page
      // (`CREATOR_ROADMAP_PATH`). The 2026-07-28 "do NOT force the
      // first-campaign wizard" rule still holds for the thing it was about —
      // the six-screen wizard at `/onboarding` is still not forced on anyone,
      // and `isOnboarding` still exempts it so Settings → "Replay Setup Guide"
      // works. Brand/community tours stay intact.
      //
      // Suppress while PendingInviteResolver is auto-accepting an invite:
      // joining an org completes onboarding server-side, but a stale profile
      // fetch can still read onboardingCompleted=false. The resolver (child
      // effect) sets this flag before this (parent) effect runs.
      if (isResolvingPendingInvite()) return;
      // Nothing left to decide: this session already saw a FINISHED roadmap.
      // See `settleOnboarding` below for why one answer is enough.
      if (onboardingSettledRef.current) return;
      let cancelled = false;
      fetch("/api/user/profile")
        .then((r) => (r.ok ? r.json() : null))
        .then((profile) => {
          if (cancelled) return;
          if (!profile) return;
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
          // ⚠️ AND A SCOPED ADMIN, WHICH `adminRole` CANNOT SEE. There is
          // deliberately no `UserRole` member for one: "is a scoped admin" is
          // `adminCapabilities` being non-empty (lib/admin/surfaces.ts), and
          // such an account carries `adminRole = "USER"`. So the partner
          // accounts the owner asked for on 2026-08-26 fell straight through
          // this exemption into the creator roadmap bounce, and could not
          // reach /admin at all — the other half of the same defect that hid
          // their /admin sidebar row.
          //
          // Read off the SESSION, exactly like components/layout/Sidebar.tsx,
          // and through the SAME sanitiser the server wall runs, so a stale or
          // unrecognised grant string exempts nobody. Identity only: /admin and
          // every route under it re-check for themselves.
          if (hasAnyAdminGrant(adminCapabilities)) return;
          if (profile.role === "BRAND") {
            // The brand tour is still driven by the STORED flag, deliberately.
            // It is a driver.js walkthrough with no live predicate behind it —
            // "has this org owner been shown the tour" genuinely is a flag, and
            // there is no six-step org roadmap for it to drift from. Only the
            // CREATOR half moved to live data below.
            if (profile.onboardingCompleted) return;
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
          // ═══ CREATORS: THE LANDING RULE, FROM LIVE DATA ═════════════════
          //
          // Owner, 2026-08-26: *"when the user whos not onboarded yet or hasnt
          // completed it yet logs in they should land on onboarding page"*.
          //
          // ⛔ THIS REPLACES `router.push(CREATOR_HOME)` — the 2026-07-28
          // "creators are never forced into onboarding" rule. That decision is
          // the one the owner has now reversed. What it got RIGHT is kept: the
          // thing creators are no longer forced into is the six-screen
          // first-campaign WIZARD at `/onboarding`, which still is not forced
          // on anyone. They are sent to the roadmap PAGE instead.
          //
          // ⚠️ THE FLAG IS WRITTEN BUT NEVER READ FOR THIS DECISION, and that
          // separation is the entire fix. `onboardingCompleted` is PATCHed
          // below exactly as before (other surfaces still read it, and leaving
          // it false ejects some of them), but the redirect is decided by
          // `creatorOnboardingBounce` over the SIX LIVE PREDICATES. Keying the
          // redirect off the flag would re-create the bug the owner hit: an
          // account flagged complete with no campaign and no account, waved
          // straight past the checklist it had not started.
          void fetch("/api/creator/onboarding-roadmap")
            .then((r) => {
              if (r.status === 403) {
                setWelcome(null);
                void updateSession?.().then((fresh) => {
                  if (!cancelled && sessionIsEditor(fresh?.user as { role?: string; teamMemberships?: { role?: string }[] } | undefined)) router.replace("/editor");
                }).catch(() => {});
              }
              return r.ok ? r.json() : null;
            })
            .then((roadmap: CreatorOnboardingRoadmap | null) => {
              if (cancelled) return;
              // FAIL OPEN. A failed/403 roadmap fetch must never bounce
              // somebody — the same direction `navLockStep` fails, and the
              // reason a slow request cannot flash a wall.
              if (!roadmap) return;
              // The API checks current editor seats, including ones missing
              // from a stale JWT. Only an admitted creator may flip this flag.
              if (!profile.onboardingCompleted) {
                void fetch("/api/user/onboarding-complete", {
                  method: "PATCH",
                }).catch(() => {});
              }
              // ⛳ SET BEFORE EVERY EARLY RETURN BELOW. Owner, 2026-09-16:
              // *"have that be the first thing they see"* — a creator the
              // rollout push or the onboarding bounce is about to move must
              // still get the popup, and it overlays wherever they land.
              setWelcome({
                video: roadmap.welcomeVideo ?? null,
                seen: roadmap.display?.welcomeVideoSeen,
              });
              if (roadmap.display?.rolloutPending && pathname !== "/roadmap") {
                router.push("/roadmap");
                return;
              }
              if (!creatorOnboardingUnfinished(roadmap)) {
                // Settled for this session: the roadmap is a monotonic
                // checklist, so "finished" cannot become "unfinished" while
                // they browse. Latching it stops a per-navigation refetch of a
                // query that runs a dozen counts. An UNFINISHED answer is NOT
                // latched — that one changes the moment they connect
                // something, and it must be seen on the next navigation.
                onboardingSettledRef.current = true;
                return;
              }
              const dest = creatorOnboardingBounce(pathname, roadmap);
              // ⛳ SAY WHY (2026-09-06). The bounce itself is correct and stays
              // — the argument is in `CREATOR_ONBOARDING_BOUNCE_EXEMPT`'s
              // docblock: /roadmap always works, so this is a redirect and not
              // a lockout. What was wrong is that it was SILENT. Measured on
              // the QA lanes: `goto /credits` landed on /roadmap with no
              // message, no toast and no explanation, and the same for
              // /posts/create — two sidebar rows that carry no "Locked:"
              // caption either, because `/posts/create` is in
              // CREATOR_UNGATEABLE_PATHS and so can never be padlocked. A
              // creator clicks a live-looking link and the app silently puts
              // them back where they were.
              //
              // The origin rides along so /roadmap can name the page they
              // wanted. Done HERE, at the one production caller, rather than
              // inside `creatorOnboardingBounce`: that function is pure and
              // returns a pathname that several tests compare by equality, and
              // the query is presentation.
              //
              // `replace`, not `push`: an un-onboarded creator must not be able
              // to hit Back into the surface they were just bounced off.
              if (dest !== null) {
                router.replace(
                  dest === CREATOR_ROADMAP_PATH
                    ? `${dest}?from=${encodeURIComponent(pathname)}`
                    : dest,
                );
              }
            })
            .catch(() => {});
        })
        .catch(() => {});
      return () => { cancelled = true; };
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
    adminCapabilities,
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

  /**
   * PRODUCT ANNOUNCEMENTS ARE ADDRESSED TO THE PERSON WHOSE ACCOUNT THIS IS,
   * so they are suppressed while somebody is acting as somebody else.
   *
   * The reason is the DISMISSAL, not the news. Dismissal is permanent and
   * server-side (lib/hooks/useBannerDismissal.ts), and under admin act-as the
   * PATCH lands on the ACTED-AS creator's row: an admin tidying the row out of
   * their way would silently spend that creator's one and only viewing of the
   * announcement. The V2 launch row also tells the reader to message us in
   * "your private Discord channel", which is a sentence that is simply not
   * addressed to an admin looking through somebody else's account.
   *
   * The other two read-only modes (org preview-role, student view) need no flag
   * here: middleware.ts 403s every non-GET /api/ request while either cookie is
   * set, so the dismissal PATCH cannot reach anyone's row from inside them.
   * These two booleans are already resolved for the invite resolver above, so
   * this gate costs no extra request.
   *
   * SCOPED TO THIS ROW ON PURPOSE. The service and account notices (posting
   * paused, degraded, reconnect) stay visible while acting as someone else: an
   * admin diagnosing a creator's account needs to see why their posts fail.
   */
  /**
   * ⛳ AND NOT ON THE COMMUNITY MEMBER VIEW. That route is shell-FULL, so it
   * reaches this branch, but a member looking at a brand's community space is
   * not using the creator product — and the banner's whole message is "message
   * us in YOUR private Discord channel", which is a creator's channel.
   *
   * It is also the one surface where the cost was measurable rather than
   * theoretical: `V2LaunchBanner` fetches `/api/user/profile` to resolve that
   * channel, and `AppLayout.onboarding-gate.test.tsx` asserts community-view
   * never calls that endpoint. That test caught this, which is exactly what it
   * is for.
   */
  const showAnnouncements =
    !impersonating && !adminActingAs && !isCommunityMemberView;
  const sessionUserId = (session?.user as { id?: string } | undefined)?.id;

  // If on public/auth/onboarding page or unauthenticated, don't show sidebar
  if (isShellLessPage) {
    return (
      <ToastProvider>
        <ToastWrapper />
        {/* The Stripe credit top-up return (`?topup=success|cancelled`).
            Mounted next to the toaster, not on a page, because the return
            path is a server-owned map that can name any surface. */}
        <TopupReturnCelebration />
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
        {/* Creator Catalyst wind-down. In-app only, same as the two notices
            above it, and it renders nothing for everybody else. */}
        {status === "authenticated" && !isPublicPage && (
          <CommunityFundingBanner />
        )}
        {/* The TikTok Business migration announcement. Renders nothing unless
            this creator actually has a TikTok account on the old connection. */}
        {status === "authenticated" && !isPublicPage && (
          <TikTokBusinessReconnectBanner />
        )}
        {/* Move YouTube onto Ripple's own daily upload limit. Renders nothing
            unless the rollout is on AND this creator has a flagged channel. */}
        {status === "authenticated" && !isPublicPage && (
          <YouTubeDirectReconnectBanner enabled={youtubeDirectRollout} />
        )}
        {/* ⛔ NO LAUNCH BANNER ON THIS BRANCH. This is the SHELL-LESS tree, and
            `isShellLessRoute` covers /editor, /va, the marketplace, /onboarding
            and every public page — staff surfaces and a creator who is still
            mid-setup. "Ripple V2 is now live, message us in your private Discord
            channel" is addressed to a SIGNED-IN CREATOR USING THE PRODUCT, so it
            mounts in the app shell below and nowhere else.

            It was mounted here too on the first cut, and the cost was not
            cosmetic: the banner fetches `/api/user/profile` to resolve the
            Discord channel, so an editor, a VA and a brand seat each spent a
            profile request on a row that had nothing to say to them.
            `AppLayout.onboarding-gate.test.tsx` already asserted those surfaces
            never call that endpoint, and it caught this. */}
        <main className="min-h-screen w-full relative z-10">{children}</main>
      </ToastProvider>
    );
  }

  // Authenticated layout — always show creator sidebar
  return (
    <ToastProvider>
      <ToastWrapper />
      {/* See the shell-less branch above: one mount per ToastProvider. */}
      <TopupReturnCelebration />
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

            HOW MANY CAN SHOW AT ONCE: five.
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
              5. The V2 launch announcement. Gated on `showAnnouncements`, so
                 it never appears beside an admin act-as identity row, which
                 removes the tallest five-row combination.
            Nothing beyond five is reachable, so nothing is truncated or
            queued: at 1440px five rows cost about 165px of an 900px viewport,
            and the fifth is the one a creator can dismiss for good.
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
        {/* Advance warning for the Creator Catalyst cohort, whose community
            stops paying for their plan on a fixed date. ABOVE TrialGate for the
            same reason the two rows above it are: the whole point is that they
            hear it BEFORE the wall, and after the wall the wall is what they
            see. Renders nothing for anybody outside that cohort. */}
        <CommunityFundingBanner />
        {/* The TikTok Business migration announcement. Its own row and its own
            permanent dismissal — see TikTokBusinessReconnectBanner.tsx.
            Renders nothing unless this creator actually has a TikTok account
            still on the old connection. */}
        <TikTokBusinessReconnectBanner />
        {/* Move YouTube onto Ripple's own daily upload limit. Its own row and
            its own per-account snooze. Renders nothing unless the rollout is
            on AND this creator has a flagged channel. */}
        <YouTubeDirectReconnectBanner enabled={youtubeDirectRollout} />
        {/* THE LAUNCH ANNOUNCEMENT, LAST. Below every service and account
            notice on purpose: a creator whose posting is paused or whose TikTok
            is dead needs that row first, and this one still. Dismissible, and
            permanently so, which is why it is the only row in this stack gated
            on `showAnnouncements` (see the comment on that predicate). */}
        {showAnnouncements && <V2LaunchBanner />}
        {/* Unlinked creators only; the banner decides that from the profile and
            the deadline. Scoped admins are excluded here because only the
            session carries their grants. */}
        {showAnnouncements && !hasAnyAdminGrant(adminCapabilities) && (
          <DiscordLinkDeadlineBanner />
        )}
        {/* Removed Discord members: reconnect to rejoin. Never together with the
            deadline row above (its predicate enforces that). Same gates. */}
        {showAnnouncements && !hasAnyAdminGrant(adminCapabilities) && (
          <DiscordRejoinBanner />
        )}
        {/* THE WELCOME POPUP. Owner, 2026-09-16: *"when they get into ripple
            for the first time, there should be a popup that has this video ...
            have that be the first thing they see"*. It is a portalled modal, so
            its place in this list is not its place on screen: it covers
            whatever page the creator landed on, including /roadmap after the
            rollout push. Gated on `showAnnouncements` like the launch banner —
            an admin acting as a creator must not spend that creator's one
            first-visit, and a student-view session is not the creator at all. */}
        {showAnnouncements && !sessionIsEditor(session?.user as { role?: string; teamMemberships?: { role?: string }[] } | undefined) && welcome !== null && (
          <WelcomeVideoModal video={welcome.video} seen={welcome.seen} />
        )}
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
            <RippleWordmark className="h-8" />
          </Link>
        </div>

        {/* Mobile slide-out sidebar — shadcn Sheet drawer. Same nav entries and
            behavior as desktop (renders SidebarContent); closes on nav + route
            change (closeMobile / the pathname effect above). */}
        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
          <SheetContent
            side="left"
            className="w-60 max-w-[80vw] flex flex-col gap-0 p-0 bg-[var(--surface)] border-r border-[var(--hairline)] lg:hidden"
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
              "hidden lg:flex shrink-0 transition-[width] duration-reveal ease-state",
              sidebarCollapsed ? "w-16" : "w-60",
            )}
          >
            <Sidebar collapsed={sidebarCollapsed} onToggleCollapse={toggleSidebar} />
          </div>
          <main className="flex-1 overflow-y-auto relative z-10">
            <div className="mx-auto max-w-[1600px] px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 py-6 lg:py-8 2xl:py-10">
              {/* The V1 → V2 explanation, INSIDE the content column and ABOVE
                  the page, so a migrated user meets it on whichever
                  authenticated page they land on first rather than on a
                  settings page they may never open. It renders for exactly one
                  cohort (migrated, not yet dismissed) and returns null for
                  everyone else.

                  ⚠️ NOT ON /community-view/[communityId]. That route renders the
                  full shell but is the ONE authenticated surface where this
                  layout deliberately issues NO `/api/user/profile` call at all
                  (see the onboarding gate above, and its guard
                  `AppLayout.onboarding-gate.test.tsx` — "does NOT redirect an
                  authenticated community-view visitor to onboarding"). That
                  test asserts the FETCH, not just the redirect, because the
                  fetch is the mechanism. Mounting a component that fetches the
                  profile here would re-arm exactly what it pins. Nothing is
                  lost: a migrated creator sees this on /dashboard and every
                  other page, and the email reaches them regardless. */}
              {!isCommunityMemberView && <V1MigrationNotice />}
              <TrialGate>
                <ReconcileGate>{children}</ReconcileGate>
              </TrialGate>
            </div>
          </main>
        </div>

        <HelpWidget />
        {/* The creator's own clock for the daily target reminders. Only once
            both act-as statuses have RESOLVED to "no" (they fail open while
            loading), and never on the community view (which must not call
            /api/user/profile). Preview-role / student view: TimezoneSync
            stops itself on the read-only 403. */}
        {canResolvePendingInvite && !isCommunityMemberView && sessionUserId && (
          <TimezoneSync userId={sessionUserId} />
        )}
        </ImpersonationBanner>
      </div>
    </ToastProvider>
  );
};
