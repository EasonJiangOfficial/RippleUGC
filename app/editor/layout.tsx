"use client";

/**
 * Editor route-group guard.
 *
 * Session-carried access: any session with an EDITOR/HEAD_EDITOR team
 * membership claim (`sessionIsEditor`). An admin "Log in as" act-as carries
 * NO such claim of its own, so it is admitted SOLELY on a CONFIRMED
 * impersonating status from `useAdminImpersonationStatus` — the SAME hook and
 * `/api/admin/impersonate/status` endpoint the brand/community layouts use
 * (middleware.ts:415-436 is where that endpoint's `isAdminApi` gate returns
 * the DEFINITIVE 403 for a non-admin session; the hook treats that 403 as a
 * confirmed "not-impersonating", never the loading/error UNKNOWN state).
 *
 * Resilience: the act-as check can be UNKNOWN (cold serverless start /
 * transient latency). The guard must NOT blank the surface and bounce a
 * non-editor admin mid-check off to /dashboard — that is the blank/bounce bug
 * (see app/brand/layout.tsx, app/community/layout.tsx, PR #770). It renders a
 * determinate "Verifying access…" screen while the check is unresolved, and
 * an error card with Retry on a terminal error. A redirect fires ONLY on a
 * CONFIRMED not-impersonating result for a session that also lacks editor
 * access.
 *
 * ═══ THE ONBOARDING LOCK (owner, 2026-08-14) ═══════════════════════════════
 * *"and if the editor isnt onboarded they shouldnt be able to access the
 * pages, they should be locked"*. A SEPARATE gate from the access check
 * above, layered the SAME way: never bounce on an unresolved
 * (loading/idle/error) roadmap fetch, only on a CONFIRMED incomplete one — a
 * transient network blip must not lock out an editor who has already
 * finished onboarding, which is exactly why `status === "error"` FAILS OPEN
 * here (render normally; the real gate is server-side — see below).
 *
 * Unlike the access check, this does NOT block the initial render: doing so
 * would mean every editor sees a "Verifying…" flash on first load while the
 * roadmap fetch is in flight, and the existing resilience suite
 * (`layout-resilience.component.test.tsx`) already pins that a session-carried
 * editor's children render IMMEDIATELY, with no waiting screen, regardless of
 * ANY other check's state. So this is an EFFECT-ONLY redirect: children render
 * as before, and a not-yet-onboarded editor on a locked page is bounced to
 * `/editor/onboarding` the moment the roadmap confirms it. That is a real,
 * accepted gap — a one-frame flash of a locked page before the redirect fires
 * — and it is why this is explicitly NOT the enforcement boundary:
 * `lib/editor/requests.ts`'s `claimEditRequest` refuses server-side
 * regardless of what this layout does or does not render.
 *
 * `isEditorOnboardingComplete` is imported from the CLIENT-SAFE shared module
 * (no Prisma) — the same predicate `app/api/editor/onboarding/route.ts` and
 * `claimEditRequest` apply server-side, so the three surfaces cannot disagree
 * about what "onboarded" means.
 */
import { useEffect, useMemo } from "react";
import { useSession } from "next-auth/react";
import { useRouter, usePathname } from "next/navigation";
import {
  Building2,
  GraduationCap,
  LayoutDashboard,
  ListChecks,
  Map as MapIcon,
  Settings as SettingsIcon,
  Store,
  UserCog,
  Wallet,
} from "lucide-react";
import {
  AccessCheckFailedCard,
  VerifyingAccessScreen,
} from "@/components/access/ImpersonationGuardStates";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";
import {
  WorkspaceShell,
  type WorkspaceAssigneeNavConfig,
} from "@/components/layout/WorkspaceShell";
import {
  sessionIsEditor,
  sessionIsHeadEditor,
  type EditorSessionUser,
} from "@/lib/editor/session";
import { useEditorOnboardingRoadmap } from "@/components/editor/useEditorOnboardingRoadmap";
import { isEditorOnboardingComplete } from "@/lib/editor/onboarding-roadmap-shared";

/**
 * Reachable regardless of onboarding state. The onboarding page itself,
 * obviously (or nobody could ever finish it). Course stays reachable too —
 * OWNER DECISION (v2/editor-discord-join): its own nav comment already calls
 * it "reference/onboarding material, not daily work", and gating training
 * content behind a tax form upload would block the thing most likely to help
 * a brand-new editor get UNSTUCK. Sign-out is a WorkspaceShell action, not a
 * route, so it needs no entry here.
 */
const ONBOARDING_LOCK_EXEMPT_PATHS = ["/editor/onboarding", "/editor/course"];

function isOnboardingLockExempt(pathname: string | null): boolean {
  if (!pathname) return true; // fail open — see the docblock above
  return ONBOARDING_LOCK_EXEMPT_PATHS.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}

const EDITOR_HOME = "/editor/dashboard";

const EDITOR_NAV = [
  { name: "Dashboard", href: EDITOR_HOME, icon: LayoutDashboard },
  // Q12 marketplace. Deliberately a SEPARATE entry from "Queue": Queue is the
  // ULTRA EditTask pool (planner-minted, Drive-delivered, money-free);
  // Marketplace is the charged EditRequest pool with Q14 refund timers. Same
  // verb, different subsystems — see app/editor/marketplace/page.tsx.
  { name: "Marketplace", href: "/editor/marketplace", icon: Store },
  { name: "Queue", href: "/editor/queue", icon: ListChecks },
  // "Overall" was removed 2026-08-14 — its content (four stat tiles +
  // PlannerViewerBoard) is now merged into the Dashboard page itself
  // (components/workspace/dashboard/EditorDashboardView.tsx); the route
  // still resolves as a redirect (app/editor/overall/page.tsx) so nothing
  // that already links there 404s.
  // Editor-initiated "join a brand or community" (the mirror of the
  // org-initiated invite link) — browse orgs open to applications and apply.
  // See app/editor/orgs/page.tsx + lib/editor/org-applications.ts.
  { name: "Join a team", href: "/editor/orgs", icon: Building2 },
  // Owner 2026-08-09 ("have them input their paypal email though"): the
  // editor's own balance + payout destination + withdrawal ask. A SEPARATE
  // entry from the job board on purpose — see app/editor/earnings/page.tsx.
  { name: "Earnings", href: "/editor/earnings", icon: Wallet },
  // Owner, verbatim: "For the roadmap allow me to change the editor roadmap
  // and admin... this is for ripple editors obviously" — the same weeks/steps
  // checklist brand/community leaders build, pointed at the platform org. See
  // app/editor/roadmap/page.tsx.
  { name: "Roadmap", href: "/editor/roadmap", icon: MapIcon },
  // Reference/onboarding material, not daily work — after every
  // job-board/money entry (and after Roadmap, another reference entry), but
  // still before Settings and the clients block. Built on v2/editor-course
  // (commit 45372477) — that agent was correctly forbidden from touching
  // this file, so the route existed with no nav entry until now.
  { name: "Course", href: "/editor/course", icon: GraduationCap },
  // LAST page link, deliberately: settings is meta to the workspace, not
  // reference material for it, so it goes after even Course — but still
  // before the clients block (assigneeNavPosition="bottom" below renders that
  // after ALL of EDITOR_NAV, so being last here already puts Settings right
  // above it). Owner, verbatim: "Also there should be a settings page for the
  // editor side... Have notification settings in there." See
  // app/editor/settings/page.tsx.
  { name: "Settings", href: "/editor/settings", icon: SettingsIcon },
] as const;

export default function EditorLayout({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const { status: adminActAs, retry: retryAdminActAs } =
    useAdminImpersonationStatus();
  const user = session?.user as EditorSessionUser | undefined;
  const isEditor = sessionIsEditor(user);
  const isHeadEditor = sessionIsHeadEditor(user);
  const confirmedImpersonating = adminActAs === "impersonating";
  // ⚠️ ONLY for a session-carried editor, and ONLY off an exempt path — an
  // admin act-as session never needs its own onboarding (there is no editor
  // account of the admin's own to onboard), and there is no point fetching
  // the roadmap for a page the lock would never touch anyway.
  const onboardingExempt = isOnboardingLockExempt(pathname);
  const { status: onboardingStatus, roadmap: onboardingRoadmap } =
    useEditorOnboardingRoadmap({ enabled: isEditor && !onboardingExempt });
  const onboardingConfirmedIncomplete =
    onboardingStatus === "ready" &&
    onboardingRoadmap !== null &&
    !isEditorOnboardingComplete(onboardingRoadmap);
  const navItems = useMemo(
    () => [
      ...EDITOR_NAV,
      ...(isHeadEditor
        ? [{ name: "Assignments" as const, href: "/editor/assignments" as const, icon: UserCog }]
        : []),
    ],
    [isHeadEditor],
  );
  const assigneeNav = useMemo<WorkspaceAssigneeNavConfig>(
    () => ({
      // Owner, verbatim: "it should be your clients not students" — this is
      // the NAV section label specifically (distinct from the dashboard
      // card's "Assigned clients" heading, which is a separate string).
      sectionLabel: "Your clients",
      listEndpoint: "/api/editor/videos",
      responseKey: "students",
      hrefFor: (id) => `/editor/${id}`,
      // Same shared gate as the dashboard card + overview tile
      // (lib/editor/auth.ts `hasOrgRelationship`, carried on this same
      // endpoint's response) — hidden entirely for an editor with no
      // brand/community relationship, not shown with "None assigned".
      shouldShow: (json) => json.hasOrgRelationship === true,
    }),
    [],
  );

  useEffect(() => {
    if (status === "unauthenticated") {
      router.replace("/login");
      return;
    }
    if (status !== "authenticated") return;

    // Session-carried access needs no act-as check.
    if (isEditor) return;

    // Redirect ONLY on a CONFIRMED not-impersonating result. "loading" and
    // terminal "error" leave the act-as state UNKNOWN — bouncing there is the
    // blank/bounce bug, so we wait / show a card instead.
    if (adminActAs !== "not-impersonating") return;

    router.replace("/dashboard");
  }, [status, isEditor, router, adminActAs]);

  // ═══ THE ONBOARDING LOCK — effect-only, see the docblock at the top. ═════
  useEffect(() => {
    if (!isEditor || onboardingExempt) return;
    // Only act on a CONFIRMED incomplete roadmap — loading/idle/error all
    // leave it unresolved, and an unresolved check must never bounce.
    if (!onboardingConfirmedIncomplete) return;
    router.replace("/editor/onboarding");
  }, [isEditor, onboardingExempt, onboardingConfirmedIncomplete, router]);

  // Access confirmed — render the workspace.
  if (status === "authenticated" && (isEditor || confirmedImpersonating)) {
    return (
      <WorkspaceShell
        roleLabel={isHeadEditor ? "Head editor" : "Editor"}
        homeHref={EDITOR_HOME}
        navItems={navItems}
        assigneeNav={assigneeNav}
        // Owner: the client list is reference material and belongs after the
        // page links, not above them. EDITOR-ONLY — the prop defaults to
        // "top" so VA (app/va/layout.tsx, which does not pass this) is
        // unaffected.
        assigneeNavPosition="bottom"
        // Owner, verbatim: "for the editor tag in nav bar it's on mobile view
        // with the hamburger menu where it's not showing up" — the desktop
        // sidebar already carries this as `roleLabel`'s own tag
        // (`workspace-role-badge`); this is the SAME tag, same tokens, for the
        // mobile top bar the owner was actually looking at. EDITOR-ONLY — VA
        // (app/va/layout.tsx, which does not pass `mobileBadge`) is unaffected.
        mobileBadge={
          <span
            data-testid="editor-mobile-role-badge"
            className="shrink-0 rounded-sm border border-current px-1.5 py-0.5 font-mono text-micro uppercase text-themed-muted"
          >
            {isHeadEditor ? "Head editor" : "Editor"}
          </span>
        }
      >
        {children}
      </WorkspaceShell>
    );
  }

  // Terminal act-as error for a non-editor session mid-check (no
  // session-carried access): show a Retry card instead of blanking/bouncing.
  // NO redirect.
  if (status === "authenticated" && !isEditor && adminActAs === "error") {
    return <AccessCheckFailedCard onRetry={retryAdminActAs} />;
  }

  // Everything still-deciding — session loading, act-as check loading, an
  // unauthenticated redirect in flight, or a confirmed-not-impersonating
  // bounce in flight — shows a determinate wait screen, NEVER a blank null.
  return <VerifyingAccessScreen />;
}
