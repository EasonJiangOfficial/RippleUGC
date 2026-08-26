"use client";

/**
 * Editor route-group guard.
 *
 * Session-carried access: any session with an EDITOR/HEAD_EDITOR team
 * membership claim (`sessionIsEditor`). An admin "Log in as" act-as carries
 * NO such claim of its own, so it is admitted SOLELY on a CONFIRMED
 * impersonating status from `useAdminImpersonationStatus` — the SAME hook and
 * `/api/admin/impersonate/status` endpoint the brand/community layouts use
 * (middleware.ts:415-436 is where that endpoint's `isAdminApi` gate returns
 * the DEFINITIVE 403 for a non-admin session; the hook treats that 403 as a
 * confirmed "not-impersonating", never the loading/error UNKNOWN state).
 *
 * Resilience: the act-as check can be UNKNOWN (cold serverless start /
 * transient latency). The guard must NOT blank the surface and bounce a
 * non-editor admin mid-check off to /dashboard — that is the blank/bounce bug
 * (see app/brand/layout.tsx, app/community/layout.tsx, PR #770). It renders a
 * determinate "Verifying access…" screen while the check is unresolved, and
 * an error card with Retry on a terminal error. A redirect fires ONLY on a
 * CONFIRMED not-impersonating result for a session that also lacks editor
 * access.
 *
 * ═══ THE ONBOARDING NUDGE (NOT THE GATE) ═══════════════════════════════════
 * `requireEditor` (lib/editor/auth.ts) is the ONE enforcement point: it 403s an
 * APPROVED self-serve editor who has not finished onboarding. This layout only
 * SENDS them to the screen that clears it, so they land on the brief instead of
 * on a dashboard whose every call is refused.
 *
 * ⚠️ IT REDIRECTS ONLY ON A DEFINITE `complete: false`. A loading, failed or
 * absent answer renders the workspace exactly as before — the entire existing
 * editor roster has NO `EditorProfile` row and must never see a spinner, let
 * alone a bounce, because of a feature they were never part of.
 */
import { useEffect, useMemo, useState } from "react";
import { useSession } from "next-auth/react";
import { usePathname, useRouter } from "next/navigation";
import {
  LayoutDashboard,
  ListChecks,
  UserCog,
  FolderOpen,
  Video,
} from "lucide-react";
import {
  AccessCheckFailedCard,
  VerifyingAccessScreen,
} from "@/components/access/ImpersonationGuardStates";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";
import { useImpersonationStatus } from "@/lib/community/use-impersonation";
import {
  usePreviewRoleStatus,
  isPreviewingRole,
} from "@/lib/org/use-preview-role";
import { EDITOR_STAFF_ROLES } from "@/lib/editor/session";
import {
  WorkspaceShell,
  type WorkspaceAssigneeNavConfig,
} from "@/components/layout/WorkspaceShell";
import {
  HEAD_EDITOR_TEAM_ROLE,
  sessionIsEditor,
  sessionIsHeadEditor,
  type EditorSessionUser,
} from "@/lib/editor/session";
import { useEditorOnboardingRoadmap } from "@/components/editor/useEditorOnboardingRoadmap";
import { isEditorOnboardingComplete } from "@/lib/editor/onboarding-roadmap-shared";

/**
 * Reachable regardless of onboarding state. The onboarding page itself,
 * obviously (or nobody could ever finish it). Course stays reachable too —
 * OWNER DECISION (v2/editor-discord-join): its own nav comment already calls
 * it "reference/onboarding material, not daily work", and gating training
 * content behind a tax form upload would block the thing most likely to help
 * a brand-new editor get UNSTUCK. Sign-out is a WorkspaceShell action, not a
 * route, so it needs no entry here.
 */
const ONBOARDING_LOCK_EXEMPT_PATHS = ["/editor/onboarding", "/editor/course"];

function isOnboardingLockExempt(pathname: string | null): boolean {
  if (!pathname) return true; // fail open — see the docblock above
  return ONBOARDING_LOCK_EXEMPT_PATHS.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}

const EDITOR_HOME = "/editor/dashboard";
const EDITOR_ONBOARDING = "/editor/onboarding";

const EDITOR_NAV = [
  { name: "Dashboard", href: EDITOR_HOME, icon: LayoutDashboard },
  // The editor's half of the shared editing jobs list (owner, 2026-08-23). It
  // sits second because it is the work, and the dashboard is the report.
  { name: "Jobs", href: "/editor/jobs", icon: ListChecks },
  // Org content the editor maintains for the org that employs them (owner
  // directive 2026-08-19) — the SAME library and builder the leader uses.
  { name: "Resources", href: "/editor/resources", icon: FolderOpen },
  { name: "Group calls", href: "/editor/recorded-calls", icon: Video },
] as const;

export default function EditorLayout({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const { status: adminActAs, retry: retryAdminActAs } =
    useAdminImpersonationStatus();
  const user = session?.user as EditorSessionUser | undefined;
  const isEditor = sessionIsEditor(user);
  const sessionHeadEditor = sessionIsHeadEditor(user);
  const confirmedImpersonating = adminActAs === "impersonating";
  // An org owner previewing one of their EDITOR/HEAD_EDITOR seats carries no
  // editor JWT claim and is not an admin acting-as, so without this they were
  // bounced to /dashboard the instant middleware let them in. Same three-valued
  // discipline as the act-as check: admit only on a CONFIRMED preview, and
  // never bounce while the answer is loading or errored.
  const previewRole = usePreviewRoleStatus();
  const previewingEditorSeat = isPreviewingRole(previewRole, EDITOR_STAFF_ROLES);
  const previewUndecided = previewRole.status === "loading";
  // Read-only "View as": a leader viewing one of their own members who holds an
  // editor seat IN THE BOUND ORG (owner, 2026-08-23 — "he cant see editor side
  // for student"). Same three-valued discipline as the two checks above: admit
  // only on a CONFIRMED seat, never bounce while the status fetch is loading.
  // The server still decides — requireEditor() 403s a member with no seat in
  // that org, and the non-GET wall keeps the whole workspace read-only.
  const viewAs = useImpersonationStatus();
  const viewingAsEditorMember =
    viewAs.impersonating && viewAs.editorRole !== null;
  const viewAsUndecided = viewAs.loading;
  // The label + the Assignments row follow the identity actually being served.
  // While viewing as a member, that is the MEMBER's seat role, not the leader's
  // (the leader carries no editor claim at all), so a head editor's workspace
  // shows as a head editor's. requireHeadEditor() re-checks it server-side.
  const isHeadEditor =
    sessionHeadEditor ||
    (viewAs.impersonating && viewAs.editorRole === HEAD_EDITOR_TEAM_ROLE);
  const navItems = useMemo(
    () => [
      ...EDITOR_NAV,
      ...(isHeadEditor
        ? [{ name: "Assignments" as const, href: "/editor/assignments" as const, icon: UserCog }]
        : []),
    ],
    [isHeadEditor],
  );
  const assigneeNav = useMemo<WorkspaceAssigneeNavConfig>(
    () => ({
      sectionLabel: "Your clients",
      listEndpoint: "/api/editor/videos",
      responseKey: "students",
      hrefFor: (id) => `/editor/${id}`,
      shouldShow: (json) => json.hasOrgRelationship === true,
    }),
    [],
  );

  // null = not answered yet (loading, failed, or never asked). Only `false`
  // moves anybody. See the docblock.
  const [onboardingComplete, setOnboardingComplete] = useState<boolean | null>(
    null,
  );

  useEffect(() => {
    // The previewing OWNER is not the editor being onboarded — never send them
    // to the editor onboarding brief.
    if (status !== "authenticated" || !isEditor) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/editor/onboarding");
        if (!res.ok) return;
        const body = (await res.json()) as { complete?: boolean };
        if (!cancelled && typeof body.complete === "boolean") {
          setOnboardingComplete(body.complete);
        }
      } catch {
        // Unanswered. The workspace renders; requireEditor is still the gate.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [status, isEditor]);

  useEffect(() => {
    if (onboardingComplete !== false) return;
    if (pathname === EDITOR_ONBOARDING) return;
    router.replace(EDITOR_ONBOARDING);
  }, [onboardingComplete, pathname, router]);

  useEffect(() => {
    if (status === "unauthenticated") {
      router.replace("/login");
      return;
    }
    if (status !== "authenticated") return;

    // Session-carried access needs no act-as check.
    if (isEditor) return;

    // A confirmed seat preview is access. An undecided one is UNKNOWN — same
    // rule as the act-as check below: never bounce on an unresolved answer.
    if (previewingEditorSeat || previewUndecided) return;
    if (viewingAsEditorMember || viewAsUndecided) return;

    // Redirect ONLY on a CONFIRMED not-impersonating result. "loading" and
    // terminal "error" leave the act-as state UNKNOWN — bouncing there is the
    // blank/bounce bug, so we wait / show a card instead.
    if (adminActAs !== "not-impersonating") return;

    router.replace("/dashboard");
  }, [
    status,
    isEditor,
    router,
    adminActAs,
    previewingEditorSeat,
    previewUndecided,
    viewingAsEditorMember,
    viewAsUndecided,
  ]);

  // ═══ THE ONBOARDING LOCK — effect-only, see the docblock at the top. ═════
  useEffect(() => {
    if (!isEditor || onboardingExempt) return;
    // Only act on a CONFIRMED incomplete roadmap — loading/idle/error all
    // leave it unresolved, and an unresolved check must never bounce.
    if (!onboardingConfirmedIncomplete) return;
    router.replace("/editor/onboarding");
  }, [isEditor, onboardingExempt, onboardingConfirmedIncomplete, router]);

  // Access confirmed — render the workspace.
  if (
    status === "authenticated" &&
    (isEditor ||
      confirmedImpersonating ||
      previewingEditorSeat ||
      viewingAsEditorMember)
  ) {
    return (
      <WorkspaceShell
        roleLabel={isHeadEditor ? "Head editor" : "Editor"}
        homeHref={EDITOR_HOME}
        navItems={navItems}
        assigneeNav={assigneeNav}
        assigneeNavPosition="bottom"
        mobileBadge={
          <span
            data-testid="editor-mobile-role-badge"
            className="shrink-0 rounded-sm border border-current px-1.5 py-0.5 font-mono text-micro uppercase text-themed-muted"
          >
            {isHeadEditor ? "Head editor" : "Editor"}
          </span>
        }
      >
        {children}
      </WorkspaceShell>
    );
  }

  // Terminal act-as error for a non-editor session mid-check (no
  // session-carried access): show a Retry card instead of blanking/bouncing.
  // NO redirect.
  if (
    status === "authenticated" &&
    !isEditor &&
    !previewingEditorSeat &&
    !previewUndecided &&
    !viewingAsEditorMember &&
    !viewAsUndecided &&
    adminActAs === "error"
  ) {
    return <AccessCheckFailedCard onRetry={retryAdminActAs} />;
  }

  // Everything still-deciding — session loading, act-as check loading, an
  // unauthenticated redirect in flight, or a confirmed-not-impersonating
  // bounce in flight — shows a determinate wait screen, NEVER a blank null.
  return <VerifyingAccessScreen />;
}
