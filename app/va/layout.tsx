"use client";

import { useEffect, useMemo } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { Flame, LayoutDashboard, LayoutGrid, CheckCircle } from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";
import {
  WorkspaceShell,
  type WorkspaceAssigneeNavConfig,
} from "@/components/layout/WorkspaceShell";
import { sessionIsVa, type VaSessionUser } from "@/lib/va/session";

// The runsheet is the VA home (plan §3: VA = 2 screens — /va/approvals + /va/today).
const VA_HOME = "/va/today";

const VA_NAV = [
  // Front-loaded at shift start (plan §3): brand approvals are the VA's first
  // pass of the day, before the posting runsheet.
  { name: "Approvals", href: "/va/approvals", icon: CheckCircle },
  { name: "Today", href: VA_HOME, icon: Flame },
  { name: "Dashboard", href: "/va/dashboard", icon: LayoutDashboard },
  { name: "Overall", href: "/va/overall", icon: LayoutGrid },
] as const;

export default function VaLayout({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession();
  const router = useRouter();
  const { impersonating: adminActingAs, loading: adminActAsLoading } = useAdminImpersonationStatus();
  const isVa = sessionIsVa(session?.user as VaSessionUser | undefined);
  const navItems = useMemo(() => [...VA_NAV], []);
  const assigneeNav = useMemo<WorkspaceAssigneeNavConfig>(
    () => ({
      sectionLabel: "Your students",
      listEndpoint: "/api/va/creators",
      responseKey: "creators",
      hrefFor: (id) => `/va/${id}`,
    }),
    [],
  );

  useEffect(() => {
    if (status === "unauthenticated") { router.replace("/login"); return; }
    if (adminActAsLoading || adminActingAs) return;
    if (status === "authenticated" && !isVa) router.replace("/dashboard");
  }, [status, isVa, router, adminActingAs, adminActAsLoading]);

  if (status === "loading" || (status === "authenticated" && adminActAsLoading) || (!isVa && !adminActingAs)) {
    return <div className="flex min-h-screen items-center justify-center bg-[var(--background)]"><Spinner /></div>;
  }

  return (
    <WorkspaceShell
      roleLabel="VA"
      homeHref={VA_HOME}
      navItems={navItems}
      assigneeNav={assigneeNav}
    >
      {children}
    </WorkspaceShell>
  );
}
