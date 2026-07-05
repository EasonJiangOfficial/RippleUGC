"use client";

import { useEffect, useMemo } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { LayoutDashboard, LayoutGrid } from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";
import {
  WorkspaceShell,
  type WorkspaceAssigneeNavConfig,
} from "@/components/layout/WorkspaceShell";
import { sessionIsEditor, type EditorSessionUser } from "@/lib/editor/session";

const EDITOR_HOME = "/editor/dashboard";

const EDITOR_NAV = [
  { name: "Dashboard", href: EDITOR_HOME, icon: LayoutDashboard },
  { name: "Overall", href: "/editor/overall", icon: LayoutGrid },
] as const;

export default function EditorLayout({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession();
  const router = useRouter();
  const { impersonating: adminActingAs, loading: adminActAsLoading } = useAdminImpersonationStatus();
  const isEditor = sessionIsEditor(session?.user as EditorSessionUser | undefined);
  const navItems = useMemo(() => [...EDITOR_NAV], []);
  const assigneeNav = useMemo<WorkspaceAssigneeNavConfig>(
    () => ({
      sectionLabel: "Your students",
      listEndpoint: "/api/editor/videos",
      responseKey: "students",
      hrefFor: (id) => `/editor/${id}`,
    }),
    [],
  );

  useEffect(() => {
    if (status === "unauthenticated") { router.replace("/login"); return; }
    if (adminActAsLoading || adminActingAs) return;
    if (status === "authenticated" && !isEditor) router.replace("/dashboard");
  }, [status, isEditor, router, adminActingAs, adminActAsLoading]);

  if (status === "loading" || (status === "authenticated" && adminActAsLoading) || (!isEditor && !adminActingAs)) {
    return <div className="flex min-h-screen items-center justify-center bg-[var(--background)]"><Spinner /></div>;
  }

  return (
    <WorkspaceShell
      roleLabel="Editor"
      homeHref={EDITOR_HOME}
      navItems={navItems}
      assigneeNav={assigneeNav}
    >
      {children}
    </WorkspaceShell>
  );
}
