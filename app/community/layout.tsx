"use client";

/**
 * Community route-group guard. A community leader is a brand-session user whose
 * org `orgType === "COMMUNITY"`. Mirrors `app/brand/layout.tsx` but additionally
 * requires the COMMUNITY org sub-type. `orgType` is cast at the read site
 * (no next-auth.d.ts augmentation exists — matches the repo convention).
 *
 * The nav already hides community pages from non-community orgs; this is the
 * client-side defense in depth. API routes re-verify `orgType` server-side via
 * `requireCommunityLeader()` (the token may be stale). See
 * docs/plans/community-feature.md.
 */
import { useEffect } from "react";
import { useSession } from "next-auth/react";
import { usePathname, useRouter } from "next/navigation";
import { Spinner } from "@/components/ui/Spinner";
import { BrandThemeInjector } from "@/components/brand/BrandThemeInjector";

interface SessionUserShape {
  role?: string;
  orgType?: string;
}

function isCommunityLeader(user: SessionUserShape | undefined): boolean {
  return user?.role === "BRAND" && user?.orgType === "COMMUNITY";
}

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

  useEffect(() => {
    if (isPublicRoute) return;
    if (status === "unauthenticated") {
      router.push("/login");
      return;
    }
    if (status === "authenticated") {
      const user = session?.user as SessionUserShape | undefined;
      if (!isCommunityLeader(user)) {
        router.push("/dashboard");
      }
    }
  }, [status, session, router, isPublicRoute]);

  if (isPublicRoute) {
    return <>{children}</>;
  }

  if (status === "loading") {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  const user = session?.user as SessionUserShape | undefined;
  if (status === "unauthenticated" || !isCommunityLeader(user)) {
    return null;
  }

  return (
    <>
      <BrandThemeInjector />
      {children}
    </>
  );
}
