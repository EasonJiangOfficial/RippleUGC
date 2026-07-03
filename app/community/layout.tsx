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
 */
import { useEffect } from "react";
import { useSession } from "next-auth/react";
import { usePathname, useRouter } from "next/navigation";
import { Spinner } from "@/components/ui/Spinner";
import { BrandThemeInjector } from "@/components/brand/BrandThemeInjector";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";
import {
  sessionHasCommunityAccess,
  type WorkspaceSessionUser,
} from "@/lib/team/workspace";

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

  // Admin "Log in as": the admin's OWN session carries no community claims,
  // so this client guard would bounce them off /community/* while acting as a
  // community. While a live act-as session is in effect, admit — the server
  // guards (requireCommunityLeader) authorize the TARGET on every API call,
  // so this gate stays UX-only defense in depth.
  const { impersonating: adminActingAs, loading: adminActAsLoading } =
    useAdminImpersonationStatus();

  useEffect(() => {
    if (isPublicRoute) return;
    if (status === "unauthenticated") {
      router.push("/login");
      return;
    }
    if (adminActAsLoading || adminActingAs) return;
    if (status === "authenticated") {
      const user = session?.user as WorkspaceSessionUser | undefined;
      if (!sessionHasCommunityAccess(user)) {
        router.push("/dashboard");
      }
    }
  }, [status, session, router, isPublicRoute, adminActingAs, adminActAsLoading]);

  if (isPublicRoute) {
    return <>{children}</>;
  }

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
    (!sessionHasCommunityAccess(user) && !adminActingAs)
  ) {
    return null;
  }

  return (
    <>
      <BrandThemeInjector workspace="community" />
      {children}
    </>
  );
}
