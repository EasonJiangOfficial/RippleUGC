"use client";

/**
 * Brand route-group guard.
 *
 * Admits:
 *  - BRAND-role org accounts whose `orgType !== "COMMUNITY"` (the owner), and
 *  - TEAM MEMBERS (coaching accounts / creators-who-also-coach): non-BRAND
 *    sessions carrying a `teamMemberships` entry whose `orgType` claim IS
 *    "BRAND". Claims with a MISSING `orgType` (stale pre-coaching token)
 *    grant NOTHING — fail closed (Bugbot: a stale token must not open the
 *    brand workspace). Claims refresh on every sign-in and via the ~5-min
 *    role re-check, so the lock-out window is minutes.
 *  - ADMIN act-as: an admin acting-as a brand carries NO brand claims of their
 *    own, so they are admitted SOLELY on a CONFIRMED impersonating status.
 *
 * COMMUNITY-home sessions (community org accounts, and members with
 * community memberships but NO brand membership) are bounced to the
 * community app; everyone else to the creator dashboard. The shared rule
 * lives in lib/team/workspace.ts. This is client-side defense in depth —
 * API routes re-verify membership server-side via `requireBrandSession`
 * (which reads BrandTeamMember rows from the DB).
 *
 * Resilience: the act-as check can be UNKNOWN (cold serverless start /
 * transient latency). The guard must NOT blank the surface and redirect on an
 * UNKNOWN result — that is the blank-page bug (an admin mid-check would be
 * bounced to /community/dashboard). It renders a determinate "Verifying
 * access…" screen while the check is unresolved, and an error card with Retry
 * on a terminal error. A redirect fires ONLY on a CONFIRMED not-impersonating
 * result for a session that also lacks brand access.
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
  sessionBelongsInCommunity,
  sessionHasBrandAccess,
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

export default function BrandLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { data: session, status } = useSession();
  const router = useRouter();
  const pathname = usePathname();

  const { status: adminActAs, retry: retryAdminActAs } =
    useAdminImpersonationStatus();

  const user = session?.user as WorkspaceSessionUser | undefined;
  const hasBrandAccess = sessionHasBrandAccess(user);
  const confirmedImpersonating = adminActAs === "impersonating";

  useEffect(() => {
    if (status === "unauthenticated") {
      router.push("/login");
      return;
    }
    if (status !== "authenticated") return;

    // Session-carried access needs no act-as check.
    if (hasBrandAccess) {
      const staffViewer = {
        role: user?.role,
        isCoachingAccount: (session?.user as { isCoachingAccount?: boolean })
          ?.isCoachingAccount,
        // The BRAND-org seat this viewer holds, if any. Without it a brand
        // OWNER whose primary role is CREATOR fails sessionSeesStaffNav and
        // gets bounced off /brand/team — the same seam as the sidebar's.
        staffSeat: (
          session?.user as {
            teamMemberships?: { role: string; orgType?: string }[];
          }
        )?.teamMemberships?.find((row) => row.orgType === "BRAND")?.role,
      };
      const staffRole = viewerStaffRoleFromMemberships(
        user?.role,
        (
          session?.user as {
            teamMemberships?: { role: string; orgType?: string }[];
          }
        )?.teamMemberships ?? [],
        "brand",
      );
      const onStaffRoute = pathname.startsWith("/brand/team");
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
        void fetch("/api/brand/settings")
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => {
            if (!d) return;
            const hidden = Array.isArray(d.hiddenNavItems)
              ? d.hiddenNavItems
              : [];
            if (staffKey && staffNavHiddenForRole(staffKey, hidden, staffRole)) {
              router.push("/brand/dashboard");
              return;
            }
            if (staffRoadmap && staffRoadmapHiddenForRole(hidden, staffRole)) {
              router.push("/brand/dashboard");
            }
          })
          .catch(() => {
            /* fail open — never bounce on a settings read error */
          });
      }
      return;
    }

    // Redirect ONLY on a CONFIRMED not-impersonating result. While the act-as
    // check is still "loading" or has terminally "error"-ed, we do NOT know
    // whether a live act-as cookie is in effect — bouncing here is exactly the
    // blank-redirect bug, so we wait/show a card instead.
    if (adminActAs !== "not-impersonating") return;

    // COMMUNITY orgs/leaders are metrics-only — bounce any /brand/* hit into
    // the community app before the brand UI can render.
    router.push(
      sessionBelongsInCommunity(user) ? "/community/dashboard" : "/dashboard",
    );
  }, [status, session, router, hasBrandAccess, adminActAs, user, pathname]);

  // Access confirmed — render the workspace.
  if (
    status === "authenticated" &&
    (hasBrandAccess || confirmedImpersonating)
  ) {
    return (
      <>
        <BrandThemeInjector workspace="brand" />
        {children}
      </>
    );
  }

  // Terminal act-as error for an admin mid-check (no session-carried access):
  // show a Retry card instead of blanking. NO redirect.
  if (
    status === "authenticated" &&
    !hasBrandAccess &&
    adminActAs === "error"
  ) {
    return <AccessCheckFailedCard onRetry={retryAdminActAs} />;
  }

  // Everything still-deciding — session loading, act-as check loading, an
  // unauthenticated redirect in flight, or a confirmed-not-impersonating
  // bounce in flight — shows a determinate wait screen, NEVER a blank null.
  return <VerifyingAccessScreen />;
}
