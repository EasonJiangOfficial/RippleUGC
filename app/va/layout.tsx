"use client";

/**
 * VA (virtual-assistant) route-group layout.
 *
 * Renders the VA workspace chrome (a minimal top bar — NO creator/brand
 * sidebar; a VA's nav shows only the VA workspace). Client-side defense in
 * depth: a non-VA session that somehow reaches /va is bounced to /login,
 * mirroring the /brand + /community layout guards. The real security boundary
 * is server-side — middleware.ts gates every /va + /api/va request by role,
 * and lib/va/auth.ts `requireVa()` re-asserts role + assignment scope from the
 * DB on every read.
 *
 * The route group is registered shell-less in lib/route-classification.ts
 * (`isVaWorkspace`), so AppLayout does not wrap it in the creator sidebar.
 */
import { useEffect } from "react";
import { useSession, signOut } from "next-auth/react";
import { useRouter } from "next/navigation";
import { LogOut } from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";
import { sessionIsVa, type VaSessionUser } from "@/lib/va/session";

export default function VaLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { data: session, status } = useSession();
  const router = useRouter();

  const { impersonating: adminActingAs, loading: adminActAsLoading } =
    useAdminImpersonationStatus();

  // A VA account is ORG TEAM STAFF: a team membership whose role is "VA"
  // (NOT the global User.role). Read it from the session claims.
  const isVa = sessionIsVa(session?.user as VaSessionUser | undefined);

  useEffect(() => {
    if (status === "unauthenticated") {
      router.replace("/login");
      return;
    }

    if (adminActAsLoading || adminActingAs) return;

    // A logged-in NON-VA landing here (shouldn't happen — middleware bounces
    // them first) is sent to the creator dashboard, where the creator/brand
    // guards take over.
    if (status === "authenticated" && !isVa) {
      router.replace("/dashboard");
    }
  }, [status, isVa, router, adminActingAs, adminActAsLoading]);

  if (
    status === "loading" ||
    (status === "authenticated" && adminActAsLoading) ||
    (!isVa && !adminActingAs)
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
              VA Workspace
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
