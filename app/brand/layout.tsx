"use client";

import { useEffect } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { Spinner } from "@/components/ui/Spinner";
import { BrandThemeInjector } from "@/components/brand/BrandThemeInjector";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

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
      const user = session?.user as
        | { role?: string; orgType?: string }
        | undefined;
      // COMMUNITY orgs are BRAND-role but metrics-only — bounce any /brand/*
      // hit into the community app before the brand UI can render.
      if (user?.role === "BRAND" && user?.orgType === COMMUNITY_ORG_TYPE) {
        router.push("/community/dashboard");
        return;
      }
      if (user?.role !== "BRAND") {
        router.push("/dashboard");
      }
    }
  }, [status, session, router]);

  if (status === "loading") {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  const user = session?.user as
    | { role?: string; orgType?: string }
    | undefined;
  const isCommunity =
    user?.role === "BRAND" && user?.orgType === COMMUNITY_ORG_TYPE;
  if (status === "unauthenticated" || user?.role !== "BRAND" || isCommunity) {
    return null;
  }

  return (
    <>
      <BrandThemeInjector />
      {children}
    </>
  );
}
