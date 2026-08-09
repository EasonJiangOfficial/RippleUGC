"use client";

/**
 * VA route-group guard.
 *
 * Session-carried access: any session with a VA team-membership claim
 * (`sessionIsVa`). An admin "Log in as" act-as carries NO such claim of its
 * own, so it is admitted SOLELY on a CONFIRMED impersonating status from
 * `useAdminImpersonationStatus` — the SAME hook and `/api/admin/impersonate/status`
 * endpoint the brand/community layouts use (middleware.ts:415-436 is where
 * that endpoint's `isAdminApi` gate returns the DEFINITIVE 403 for a
 * non-admin session; the hook treats that 403 as a confirmed
 * "not-impersonating", never the loading/error UNKNOWN state).
 *
 * Resilience: the act-as check can be UNKNOWN (cold serverless start /
 * transient latency). The guard must NOT blank the surface and bounce a
 * non-VA-role admin mid-check off to /dashboard — that is the blank/bounce
 * bug (see app/brand/layout.tsx, app/community/layout.tsx, PR #770). It
 * renders a determinate "Verifying access…" screen while the check is
 * unresolved, and an error card with Retry on a terminal error. A redirect
 * fires ONLY on a CONFIRMED not-impersonating result for a session that also
 * lacks VA access.
 */
import { useEffect, useMemo } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { LayoutDashboard, CheckCircle } from "lucide-react";
import {
  AccessCheckFailedCard,
  VerifyingAccessScreen,
} from "@/components/access/ImpersonationGuardStates";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";
import {
  WorkspaceShell,
  type WorkspaceAssigneeNavConfig,
} from "@/components/layout/WorkspaceShell";
import { sessionIsVa, type VaSessionUser } from "@/lib/va/session";

// Brand approvals are the VA home.
//
// TOMBSTONE (2026-08-08): the home used to be `/va/today` — the per-post WARMUP
// runsheet (plan §3: "VA = 2 screens — /va/approvals + /va/today"). `/va/today`,
// `/va/warmup` and `/va/overall` rendered nothing but `WarmupTask` /
// `VaWarmupTask` rows and went with the in-app warmup product; approvals is what
// is left of the VA's day. See the tombstone in lib/posts/warmup-gate.ts.
const VA_HOME = "/va/approvals";

const VA_NAV = [
  { name: "Approvals", href: VA_HOME, icon: CheckCircle },
  { name: "Dashboard", href: "/va/dashboard", icon: LayoutDashboard },
] as const;

export default function VaLayout({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession();
  const router = useRouter();
  const { status: adminActAs, retry: retryAdminActAs } =
    useAdminImpersonationStatus();
  const isVa = sessionIsVa(session?.user as VaSessionUser | undefined);
  const confirmedImpersonating = adminActAs === "impersonating";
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
    if (status === "unauthenticated") {
      router.replace("/login");
      return;
    }
    if (status !== "authenticated") return;

    // Session-carried access needs no act-as check.
    if (isVa) return;

    // Redirect ONLY on a CONFIRMED not-impersonating result. "loading" and
    // terminal "error" leave the act-as state UNKNOWN — bouncing there is the
    // blank/bounce bug, so we wait / show a card instead.
    if (adminActAs !== "not-impersonating") return;

    router.replace("/dashboard");
  }, [status, isVa, router, adminActAs]);

  // Access confirmed — render the workspace.
  if (status === "authenticated" && (isVa || confirmedImpersonating)) {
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

  // Terminal act-as error for a non-VA session mid-check (no session-carried
  // access): show a Retry card instead of blanking/bouncing. NO redirect.
  if (status === "authenticated" && !isVa && adminActAs === "error") {
    return <AccessCheckFailedCard onRetry={retryAdminActAs} />;
  }

  // Everything still-deciding — session loading, act-as check loading, an
  // unauthenticated redirect in flight, or a confirmed-not-impersonating
  // bounce in flight — shows a determinate wait screen, NEVER a blank null.
  return <VerifyingAccessScreen />;
}
