"use client";

import { useEffect } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { LayoutDashboard } from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { WorkspaceShell, type WorkspaceNavItem } from "@/components/layout/WorkspaceShell";
import { sessionIsEditor, type EditorSessionUser } from "@/lib/editor/session";

const EDITOR_NAV: readonly WorkspaceNavItem[] = [
  { name: "Dashboard", href: "/editor", icon: LayoutDashboard },
];

export default function EditorLayout({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession();
  const router = useRouter();
  const isEditor = sessionIsEditor(session?.user as EditorSessionUser | undefined);

  useEffect(() => {
    if (status === "unauthenticated") router.replace("/login");
    else if (status === "authenticated" && !isEditor) router.replace("/dashboard");
  }, [status, isEditor, router]);

  if (status === "loading" || !isEditor) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--background)]">
        <Spinner />
      </div>
    );
  }

  return (
    <WorkspaceShell roleLabel="Editor" homeHref="/editor" navItems={EDITOR_NAV}>
      {children}
    </WorkspaceShell>
  );
}
