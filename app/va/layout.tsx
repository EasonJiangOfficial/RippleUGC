"use client";

import { useEffect, useMemo } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { Flame, LayoutDashboard } from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";
import { WorkspaceShell } from "@/components/layout/WorkspaceShell";
import { sessionIsVa, type VaSessionUser } from "@/lib/va/session";

const VA_NAV = [
  { name: "Dashboard", href: "/va", icon: LayoutDashboard },
  { name: "Warmup", href: "/va/warmup", icon: Flame },
] as const;

export default function VaLayout({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession();
  const router = useRouter();
  const { impersonating: adminActingAs, loading: adminActAsLoading } = useAdminImpersonationStatus();
  const isVa = sessionIsVa(session?.user as VaSessionUser | undefined);
  const navItems = useMemo(() => [...VA_NAV], []);

  useEffect(() => {
    if (status === "unauthenticated") { router.replace("/login"); return; }
    if (adminActAsLoading || adminActingAs) return;
    if (status === "authenticated" && !isVa) router.replace("/dashboard");
  }, [status, isVa, router, adminActingAs, adminActAsLoading]);

  if (status === "loading" || (status === "authenticated" && adminActAsLoading) || (!isVa && !adminActingAs)) {
    return <div className="flex min-h-screen items-center justify-center bg-[var(--background)]"><Spinner /></div>;
  }

  return <WorkspaceShell roleLabel="VA" homeHref="/va" navItems={navItems}>{children}</WorkspaceShell>;
}
