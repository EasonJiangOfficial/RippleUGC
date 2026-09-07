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
import {
  Flame,
  LayoutDashboard,
  CheckCircle,
  FolderOpen,
  Video,
} from "lucide-react";
import {
  AccessCheckFailedCard,
  VerifyingAccessScreen,
} from "@/components/access/ImpersonationGuardStates";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";
import {
  usePreviewRoleStatus,
  isPreviewingRole,
} from "@/lib/org/use-preview-role";
import {
  WorkspaceShell,
  type WorkspaceAssigneeNavConfig,
} from "@/components/layout/WorkspaceShell";
import { sessionIsVa, type VaSessionUser } from "@/lib/va/session";
import {
  navRowVisible,
  useHiddenNavKeys,
} from "@/lib/org/use-nav-visibility";

// Brand approvals are the VA home.
//
// TOMBSTONE (2026-08-08): the home used to be `/va/today` — the per-post WARMUP
// runsheet (plan §3: "VA = 2 screens — /va/approvals + /va/today"). `/va/today`,
// `/va/warmup` and `/va/overall` rendered nothing but `WarmupTask` /
// `VaWarmupTask` rows and went with the in-app warmup product; approvals is what
// is left of the VA's day. See the tombstone in lib/posts/warmup-gate.ts.
const VA_HOME = "/va/approvals";

/**
 * ⚠️ THIS ARRAY GOES THROUGH THE PER-ROLE VISIBILITY
 * SEAM, THROUGH `navKey`. Settings → What people see → Team members can hide
 * "Resources" and "Group calls" from the VA role; the ORG sidebar has always
 * honoured that (components/layout/Sidebar.tsx → `staffNavHiddenForRole`) and
 * so have the routes (lib/org/nav-feature-guard.ts). This shell did not — the
 * row rendered and the click landed on a page the server refused.
 *
 * A row carrying a `navKey` is filtered by `useHiddenNavKeys()`
 * (GET /api/org/nav-visibility, added for exactly this: the brand/community
 * settings routes are leader-only, so a confined seat had nothing it was
 * allowed to read `hiddenNavItems` from). A row with NO `navKey` always
 * renders.
 *
 * ⚠️ IT FAILS OPEN, on purpose. An unanswered or failed read hides nothing —
 * a nav row is not a permission, the ROUTES are. The page-level "turned off"
 * state in components/org/OrgResourcesPage.tsx therefore stays: it is what a
 * direct URL still meets. Same wiring in app/editor/layout.tsx.
 */
const VA_NAV = [
  { name: "Approvals", href: VA_HOME, icon: CheckCircle },
  { name: "Dashboard", href: "/va/dashboard", icon: LayoutDashboard },
  // ⚠️ NO "Overall" ROW. It went with the warmup product in the same
  // 2026-08-08 deletion the tombstone above describes, and this file was left
  // half-migrated by the v2/catchup merge — the tombstone and `VA_HOME`
  // landed, this one row did not. It is not merely cosmetic: the merge already
  // removed `app/api/va/today`, `app/api/va/warmup-task`, `app/api/va/warmup`
  // and `app/api/va/calendar*`, so `/va/overall` is a page whose every fetch
  // now 404s. A nav row to a surface that cannot load is worse than no row.
  // Org content the VA maintains for the org that employs them (owner
  // directive 2026-08-19) — the SAME library and builder the leader uses.
  { name: "Resources", href: "/va/resources", icon: FolderOpen, navKey: "resources" },
  {
    name: "Group calls",
    href: "/va/recorded-calls",
    icon: Video,
    navKey: "recorded-calls",
  },
] as const;

export default function VaLayout({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession();
  const router = useRouter();
  const { status: adminActAs, retry: retryAdminActAs } =
    useAdminImpersonationStatus();
  const isVa = sessionIsVa(session?.user as VaSessionUser | undefined);
  const confirmedImpersonating = adminActAs === "impersonating";
  // An org owner previewing one of their VA seats carries no VA JWT claim and
  // is not an admin acting-as, so without this they were bounced to /dashboard
  // the instant middleware let them in. Same three-valued discipline as the
  // act-as check: admit only on a CONFIRMED preview, never bounce on an
  // unresolved one.
  const previewRole = usePreviewRoleStatus();
  const previewingVaSeat = isPreviewingRole(previewRole, ["VA"]);
  const previewUndecided = previewRole.status === "loading";
  const hiddenNavKeys = useHiddenNavKeys();
  const navItems = useMemo(
    () =>
      VA_NAV.filter((item) =>
        navRowVisible(hiddenNavKeys, "navKey" in item ? item.navKey : undefined),
      ).map((item) => ({ name: item.name, href: item.href, icon: item.icon })),
    [hiddenNavKeys],
  );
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

    // A confirmed seat preview is access. An undecided one is UNKNOWN — same
    // rule as the act-as check below: never bounce on an unresolved answer.
    if (previewingVaSeat || previewUndecided) return;

    // Redirect ONLY on a CONFIRMED not-impersonating result. "loading" and
    // terminal "error" leave the act-as state UNKNOWN — bouncing there is the
    // blank/bounce bug, so we wait / show a card instead.
    if (adminActAs !== "not-impersonating") return;

    router.replace("/dashboard");
  }, [status, isVa, router, adminActAs, previewingVaSeat, previewUndecided]);

  // Access confirmed — render the workspace.
  if (
    status === "authenticated" &&
    (isVa || confirmedImpersonating || previewingVaSeat)
  ) {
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
  if (
    status === "authenticated" &&
    !isVa &&
    !previewingVaSeat &&
    !previewUndecided &&
    adminActAs === "error"
  ) {
    return <AccessCheckFailedCard onRetry={retryAdminActAs} />;
  }

  // Everything still-deciding — session loading, act-as check loading, an
  // unauthenticated redirect in flight, or a confirmed-not-impersonating
  // bounce in flight — shows a determinate wait screen, NEVER a blank null.
  return <VerifyingAccessScreen />;
}
