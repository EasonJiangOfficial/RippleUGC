"use client";

/**
 * Community route-group guard. A community leader is either the community org
 * account itself (BRAND role + COMMUNITY orgType) or a TEAM MEMBER (coaching
 * account / creator-who-also-coaches) with ≥1 membership claim for a
 * COMMUNITY org — the shared `sessionHasCommunityAccess` rule in
 * lib/team/workspace.ts. Claims with a missing `orgType` grant nothing
 * (fail closed; they refresh on sign-in and via the ~5-min role re-check).
 *
 * Server-side, `requireCommunityLeader()` resolves the SAME membership set —
 * it filters BrandTeamMember rows by the org's `orgType`, so a member who is
 * ALSO on a brand team still reaches the community APIs (Bugbot: the old
 * single-row resolution could 403 them while this layout admitted them).
 *
 * The nav already hides community pages from non-community orgs; this is the
 * client-side defense in depth. API routes re-verify membership + `orgType`
 * server-side via `requireCommunityLeader()` (the token may be stale). See
 * docs/plans/community-feature.md.
 *
 * Resilience: an admin acting-as a community carries no community claims and
 * is admitted SOLELY on a CONFIRMED impersonating status. When that check is
 * UNKNOWN (cold serverless start / transient latency) the guard must NOT blank
 * the surface and redirect — it shows a determinate "Verifying access…" screen
 * while unresolved and a Retry card on a terminal error. A redirect fires ONLY
 * on a CONFIRMED not-impersonating result for a session lacking community
 * access. (The old `return null` + redirect on an exhausted check was the
 * brand/community blank-page bug.)
 */
import { useEffect } from "react";
import { useSession } from "next-auth/react";
import { usePathname, useRouter } from "next/navigation";
import { BrandThemeInjector } from "@/components/brand/BrandThemeInjector";
import {
  AccessCheckFailedCard,
  VerifyingAccessScreen,
} from "@/components/access/ImpersonationGuardStates";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";
import {
  sessionHasCommunityAccess,
  type WorkspaceSessionUser,
} from "@/lib/team/workspace";
import { sessionSeesStaffNav } from "@/lib/org/hideable-nav-items";
import {
  isStaffRoadmapPath,
  staffNavKeyFromPath,
} from "@/lib/org/staff-nav-access";
import {
  staffNavHiddenForRole,
  staffRoadmapHiddenForRole,
  viewerStaffRoleFromMemberships,
} from "@/lib/org/staff-role-visibility";

export default function CommunityLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { data: session, status } = useSession();
  const router = useRouter();
  const pathname = usePathname();

  // /community/login is a PUBLIC sign-in entry point — it MUST render for
  // unauthenticated visitors, so it is exempt from the leader guard below
  // (which otherwise redirects unauthenticated users to /login and renders
  // null, making the branded community login page unreachable). Bugbot #211.
  const isPublicRoute = pathname === "/community/login";

  const { status: adminActAs, retry: retryAdminActAs } =
    useAdminImpersonationStatus();

  const user = session?.user as WorkspaceSessionUser | undefined;
  const hasCommunityAccess = sessionHasCommunityAccess(user);
  const confirmedImpersonating = adminActAs === "impersonating";

  useEffect(() => {
    if (isPublicRoute) return;
    if (status === "unauthenticated") {
      router.push("/login");
      return;
    }
    if (status !== "authenticated") return;

    // Session-carried access needs no act-as check.
    if (hasCommunityAccess) {
      const staffViewer = {
        role: user?.role,
        isCoachingAccount: (session?.user as { isCoachingAccount?: boolean })
          ?.isCoachingAccount,
        staffSeat: (
          session?.user as {
            teamMemberships?: { role: string; orgType?: string }[];
          }
        )?.teamMemberships?.find((row) => row.orgType === "COMMUNITY")?.role,
      };
      const staffRole = viewerStaffRoleFromMemberships(
        user?.role,
        (
          session?.user as {
            teamMemberships?: { role: string; orgType?: string }[];
          }
        )?.teamMemberships ?? [],
        "community",
      );
      const onStaffRoute = pathname.startsWith("/community/team");
      if (onStaffRoute && !sessionSeesStaffNav(staffViewer)) {
        router.push("/dashboard");
        return;
      }
      const staffKey = staffNavKeyFromPath(pathname);
      const staffRoadmap = isStaffRoadmapPath(pathname);
      // EVERY recognised seat is subject to the Team-members toggles, the org
      // owner included — they are inside the "Owners & Managers" group now, not
      // exempt from it. (`isCoachOnlyStaff` also used to miss a creator who
      // holds a real seat; that seam is unchanged.)
      if ((staffKey || staffRoadmap) && staffRole) {
        void fetch("/api/community/settings")
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => {
            if (!d) return;
            const hidden = Array.isArray(d.hiddenNavItems)
              ? d.hiddenNavItems
              : [];
            if (staffKey && staffNavHiddenForRole(staffKey, hidden, staffRole)) {
              router.push("/community/dashboard");
              return;
            }
            if (staffRoadmap && staffRoadmapHiddenForRole(hidden, staffRole)) {
              router.push("/community/dashboard");
            }
          })
          .catch(() => {
            /* fail open — never bounce on a settings read error */
          });
      }
      return;
    }

    // Redirect ONLY on a CONFIRMED not-impersonating result. "loading" and
    // terminal "error" leave the act-as state UNKNOWN — bouncing there is the
    // blank-redirect bug, so we wait / show a card instead.
    if (adminActAs !== "not-impersonating") return;

    router.push("/dashboard");
  }, [
    status,
    session,
    router,
    isPublicRoute,
    hasCommunityAccess,
    adminActAs,
    user,
    pathname,
  ]);

  if (isPublicRoute) {
    return <>{children}</>;
  }

  // Access confirmed — render the workspace.
  if (
    status === "authenticated" &&
    (hasCommunityAccess || confirmedImpersonating)
  ) {
    return (
      <>
        <BrandThemeInjector workspace="community" />
        {children}
      </>
    );
  }

  // Terminal act-as error for an admin mid-check (no session-carried access):
  // show a Retry card instead of blanking. NO redirect.
  if (
    status === "authenticated" &&
    !hasCommunityAccess &&
    adminActAs === "error"
  ) {
    return <AccessCheckFailedCard onRetry={retryAdminActAs} />;
  }

  // Everything still-deciding — session loading, act-as check loading, an
  // unauthenticated redirect in flight, or a confirmed-not-impersonating
  // bounce in flight — shows a determinate wait screen, NEVER a blank null.
  return <VerifyingAccessScreen />;
}
