"use client";

/**
 * Editor route-group layout (mirrors app/va/layout.tsx).
 *
 * Renders the editor workspace chrome (a minimal top bar — NO creator/brand
 * sidebar; an editor's nav shows ONLY the editor workspace). Client-side
 * defense in depth: a non-editor session that somehow reaches /editor is
 * bounced to /login or /dashboard, mirroring the /va layout guard. The real
 * security boundary is server-side — middleware.ts gates every /editor +
 * /api/editor request by team-membership role, and lib/editor/auth.ts
 * `requireEditor()` re-asserts role + org + assignment scope from the DB on
 * every read.
 *
 * The route group is registered shell-less in lib/route-classification.ts
 * (`isEditor`), so AppLayout does not wrap it in the creator sidebar.
 */
import { useEffect } from "react";
import { useSession, signOut } from "next-auth/react";
import { useRouter } from "next/navigation";
import { LogOut } from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";
import { sessionIsEditor, type EditorSessionUser } from "@/lib/editor/session";

export default function EditorLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { data: session, status } = useSession();
  const router = useRouter();

  const { impersonating: adminActingAs, loading: adminActAsLoading } =
    useAdminImpersonationStatus();

  // An editor account is ORG TEAM STAFF: a team membership whose role is
  // "EDITOR" (NOT the global User.role). Read it from the session claims.
  const isEditor = sessionIsEditor(session?.user as EditorSessionUser | undefined);

  useEffect(() => {
    if (status === "unauthenticated") {
      router.replace("/login");
      return;
    }

    if (adminActAsLoading || adminActingAs) return;

    // A logged-in NON-editor landing here (shouldn't happen — middleware
    // bounces them first) is sent to the creator dashboard, where the
    // creator/brand guards take over.
    if (status === "authenticated" && !isEditor) {
      router.replace("/dashboard");
    }
  }, [status, isEditor, router, adminActingAs, adminActAsLoading]);

  if (
    status === "loading" ||
    (status === "authenticated" && adminActAsLoading) ||
    (!isEditor && !adminActingAs)
  ) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--background)]">
        <Spinner />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--background)]">
      <header className="sticky top-0 z-30 border-b border-[var(--glass-border)] bg-[var(--surface)]/80 backdrop-blur-md">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2">
            <span className="text-base font-semibold text-themed">Ripple</span>
            <span className="rounded-md bg-[var(--surface-secondary)] px-2 py-0.5 text-xs font-medium text-[var(--glass-text-muted)]">
              Editor Workspace
            </span>
          </div>
          <button
            type="button"
            onClick={() => signOut({ callbackUrl: "/login" })}
            className="flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-sm font-medium text-[var(--glass-text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-themed"
          >
            <LogOut className="h-4 w-4" />
            <span className="hidden sm:inline">Sign out</span>
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6 sm:py-8">
        {children}
      </main>
    </div>
  );
}
