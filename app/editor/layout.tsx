"use client";

/**
 * Editor route-group layout — WorkspaceShell chrome with session guard.
 */
import { useEffect, useMemo } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { LayoutDashboard } from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { WorkspaceShell } from "@/components/layout/WorkspaceShell";
import { sessionIsEditor, type EditorSessionUser } from "@/lib/editor/session";

const EDITOR_NAV = [
  { name: "Dashboard", href: "/editor", icon: LayoutDashboard },
] as const;

export default function EditorLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { data: session, status } = useSession();
  const router = useRouter();
  const isEditor = sessionIsEditor(session?.user as EditorSessionUser | undefined);
  const navItems = useMemo(() => [...EDITOR_NAV], []);

  useEffect(() => {
    if (status === "unauthenticated") {
      router.replace("/login");
      return;
    }
    if (status === "authenticated" && !isEditor) {
      router.replace("/dashboard");
    }
  }, [status, isEditor, router]);

  if (status === "loading" || !isEditor) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--background)]">
        <Spinner />
      </div>
    );
  }

  return (
    <WorkspaceShell roleLabel="Editor" homeHref="/editor" navItems={navItems}>
      {children}
    </WorkspaceShell>
  );
}
