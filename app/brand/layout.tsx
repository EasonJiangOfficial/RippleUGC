"use client";

/**
 * Brand route-group guard.
 *
 * Admits:
 *  - BRAND-role org accounts whose `orgType !== "COMMUNITY"` (the owner), and
 *  - TEAM MEMBERS (coaching accounts / creators-who-also-coach): non-BRAND
 *    sessions carrying a `teamMemberships` entry for a non-community org.
 *    Membership entries minted before `orgType` existed on the token read as
 *    BRAND until the ~5-min role re-check refreshes them (documented
 *    staleness lag — mirrors the Sidebar's orgType note).
 *
 * COMMUNITY orgs (and members whose ONLY memberships are community orgs) are
 * bounced to the community app; everyone else to the creator dashboard. This
 * is client-side defense in depth — API routes re-verify membership
 * server-side via `requireBrandSession` (which reads BrandTeamMember rows).
 */
import { useEffect } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { Spinner } from "@/components/ui/Spinner";
import { BrandThemeInjector } from "@/components/brand/BrandThemeInjector";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

interface TeamMembershipShape {
  brandId: string;
  role: string;
  orgType?: string;
}

interface SessionUserShape {
  role?: string;
  orgType?: string;
  teamMemberships?: TeamMembershipShape[];
}

/** True when this session may use the /brand/* workspace. */
function hasBrandAccess(user: SessionUserShape | undefined): boolean {
  if (user?.role === "BRAND") {
    return user.orgType !== COMMUNITY_ORG_TYPE;
  }
  return (user?.teamMemberships ?? []).some(
    (m) => (m.orgType ?? "BRAND") !== COMMUNITY_ORG_TYPE,
  );
}

/** True when this session belongs in the /community/* workspace instead. */
function belongsInCommunity(user: SessionUserShape | undefined): boolean {
  if (user?.role === "BRAND") {
    return user.orgType === COMMUNITY_ORG_TYPE;
  }
  const memberships = user?.teamMemberships ?? [];
  return (
    memberships.length > 0 &&
    memberships.every((m) => m.orgType === COMMUNITY_ORG_TYPE)
  );
}

export default function BrandLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { data: session, status } = useSession();
  const router = useRouter();

  useEffect(() => {
    if (status === "unauthenticated") {
      router.push("/login");
      return;
    }

    if (status === "authenticated") {
      const user = session?.user as SessionUserShape | undefined;
      if (hasBrandAccess(user)) return;
      // COMMUNITY orgs/leaders are metrics-only — bounce any /brand/* hit
      // into the community app before the brand UI can render.
      router.push(
        belongsInCommunity(user) ? "/community/dashboard" : "/dashboard",
      );
    }
  }, [status, session, router]);

  if (status === "loading") {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  const user = session?.user as SessionUserShape | undefined;
  if (status === "unauthenticated" || !hasBrandAccess(user)) {
    return null;
  }

  return (
    <>
      <BrandThemeInjector />
      {children}
    </>
  );
}
