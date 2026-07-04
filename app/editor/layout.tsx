"use client";

import { useEffect, useMemo } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { LayoutDashboard } from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";
import { WorkspaceShell } from "@/components/layout/WorkspaceShell";
import { sessionIsEditor, type EditorSessionUser } from "@/lib/editor/session";

const EDITOR_NAV = [
  { name: "Dashboard", href: "/editor", icon: LayoutDashboard },
] as const;

export default function EditorLayout({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession();
  const router = useRouter();
  const { impersonating: adminActingAs, loading: adminActAsLoading } = useAdminImpersonationStatus();
  const isEditor = sessionIsEditor(session?.user as EditorSessionUser | undefined);
  const navItems = useMemo(() => [...EDITOR_NAV], []);

  useEffect(() => {
    if (status === "unauthenticated") { router.replace("/login"); return; }
    if (adminActAsLoading || adminActingAs) return;
    if (status === "authenticated" && !isEditor) router.replace("/dashboard");
  }, [status, isEditor, router, adminActingAs, adminActAsLoading]);

  if (status === "loading" || (status === "authenticated" && adminActAsLoading) || (!isEditor && !adminActingAs)) {
    return <div className="flex min-h-screen items-center justify-center bg-[var(--background)]"><Spinner /></div>;
  }

  return <WorkspaceShell roleLabel="Editor" homeHref="/editor" navItems={navItems}>{children}</WorkspaceShell>;
}
