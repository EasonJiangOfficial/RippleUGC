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
 *
 * COMMUNITY-home sessions (community org accounts, and members with
 * community memberships but NO brand membership) are bounced to the
 * community app; everyone else to the creator dashboard. The shared rule
 * lives in lib/team/workspace.ts. This is client-side defense in depth —
 * API routes re-verify membership server-side via `requireBrandSession`
 * (which reads BrandTeamMember rows from the DB).
 */
import { useEffect } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { Spinner } from "@/components/ui/Spinner";
import { BrandThemeInjector } from "@/components/brand/BrandThemeInjector";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";
import {
  sessionBelongsInCommunity,
  sessionHasBrandAccess,
  type WorkspaceSessionUser,
} from "@/lib/team/workspace";

export default function BrandLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { data: session, status } = useSession();
  const router = useRouter();

  // Admin "Log in as": the admin's OWN session carries no brand claims, so
  // this client guard would bounce them off /brand/* while acting as a brand.
  // While a live act-as session is in effect, admit and wait for the status
  // to resolve before deciding (avoids a redirect flicker). The server guards
  // (requireBrandSession) authorize the TARGET on every API call — this gate
  // stays UX-only defense in depth.
  const { impersonating: adminActingAs, loading: adminActAsLoading } =
    useAdminImpersonationStatus();

  useEffect(() => {
    if (status === "unauthenticated") {
      router.push("/login");
      return;
    }

    if (adminActAsLoading || adminActingAs) return;

    if (status === "authenticated") {
      const user = session?.user as WorkspaceSessionUser | undefined;
      if (sessionHasBrandAccess(user)) return;
      // COMMUNITY orgs/leaders are metrics-only — bounce any /brand/* hit
      // into the community app before the brand UI can render.
      router.push(
        sessionBelongsInCommunity(user) ? "/community/dashboard" : "/dashboard",
      );
    }
  }, [status, session, router, adminActingAs, adminActAsLoading]);

  if (
    status === "loading" ||
    (status === "authenticated" && adminActAsLoading)
  ) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  const user = session?.user as WorkspaceSessionUser | undefined;
  if (
    status === "unauthenticated" ||
    (!sessionHasBrandAccess(user) && !adminActingAs)
  ) {
    return null;
  }

  return (
    <>
      <BrandThemeInjector workspace="brand" />
      {children}
    </>
  );
}
