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
import { useEffect, useMemo } from "react";
import { useSession } from "next-auth/react";
import { usePathname, useRouter } from "next/navigation";
import {
  Building2,
  FolderOpen,
  LayoutDashboard,
  ListChecks,
  Map as MapIcon,
  Store,
  UserCog,
  Wallet,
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
import {
  EditorDirection,
  EditorLocaleProvider,
  useEditorT,
} from "@/lib/i18n/useEditorLocale";
import {
  navRowVisible,
  useHiddenNavKeys,
} from "@/lib/org/use-nav-visibility";
import { EditorLanguageSelect } from "@/components/editor/EditorLanguageSelect";
import { useEditorOnboardingRoadmap } from "@/components/editor/useEditorOnboardingRoadmap";
import {
  editorOnboardingPutAway,
  editorWorkspaceOnboarded,
} from "@/lib/editor/onboarding-roadmap-shared";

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

/**
 * ⚠️ MERGE REPAIR (v2/catchup). Production's nav (Dashboard / Jobs / Resources
 * / Group calls) replaced V2's wholesale, which ORPHANED six routes that the
 * merge kept on disk. This was the UNION of both navs. It is no longer: the
 * owner cut it back on 2026-08-27 (see the tombstones below).
 *
 * ═══ TOMBSTONES — REMOVED ROWS, AND THE DIRECTIVES THEY REVERSE ════════════
 * Every entry below was added on an explicit owner directive, and every one of
 * those directives was OVERRULED on 2026-08-27, verbatim: *"why si the editor
 * seeing roadmap, course, resources, group calls, and settings, all these
 * things are org side"*. They are listed here so that reading the ORIGINAL
 * directive in git history does not read as a reason to put the row back.
 *
 *  · "Roadmap" (`/editor/roadmap`) — added on *"For the roadmap allow me to
 *    change the editor roadmap and admin ... this is for ripple editors
 *    obviously"*. REVERSED 2026-08-27.
 *  · "Course" (`/editor/course`) — reference/onboarding material for a new
 *    editor. REVERSED 2026-08-27.
 *  · "Resources" (`/editor/resources`) — REMOVED then PUT BACK, and the row
 *    below is the live one. It was added on the owner directive of
 *    2026-08-19, *"org content the editor maintains for the org that employs
 *    them"*, the SAME library and builder the leader uses; the 2026-08-27 nav
 *    cut swept it up with the chrome; the owner then reversed that same day,
 *    verbatim: *"editor resoruces keep, recorded calls get rid of"*. So the
 *    "all these things are org side" ruling above does NOT cover Resources —
 *    do not cut this row citing it. It is a working surface, and the
 *    middleware confinement makes this row the only door to it.
 *  · "Group calls" (`/editor/recorded-calls`) — RETIRED, not just hidden.
 *    Owner, 2026-08-27: *"recorded calls get rid of"*. `app/editor/
 *    recorded-calls/page.tsx` is DELETED; the route 404s now. The shared
 *    builder it wrapped (`app/community/course/page.tsx`, kind=RECORDED_CALLS)
 *    is untouched — /va, /brand and /community still use it — and no recorded
 *    call DATA was dropped. Do not recreate this page.
 *  · "Settings" (`/editor/settings`) — NOT removed, MOVED. Owner, same day:
 *    *"editor settings shoudl be in the [account] popup"*. It is now the first
 *    entry of the account menu (`settingsHref` on `WorkspaceShell`), beside
 *    Dark Mode and Sign out, matching how the creator sidebar presents it.
 *
 * ⚠️ `/editor/roadmap` and `/editor/course` ARE STILL ON DISK AND STILL SERVE.
 * For those two the change is VISIBILITY ONLY — `requireEditor` still admits
 * an editor who types the URL. They have no other way in, because the
 * middleware confinement (middleware.ts:553) bounces an editor off every page
 * outside this route group. That was also true of Resources, which is exactly
 * why the owner put its row back rather than leaving a maintained surface with
 * no door.
 *
 * TOMBSTONE — "Queue" (`/editor/queue`, the ULTRA EditTask pool) is NOT here
 * and must not come back. It was deleted with the Ultra plan in #1376
 * ("Remove the ULTRA plan and the Ultra editor pool"); `lib/editor/pool.ts`
 * went with it. Same for "Overall" (`/editor/overall` is a redirect only).
 *
 * ⚠️ THIS ARRAY IS GATED NOW, AND ONLY THROUGH `navKey`. Settings → What
 * people see → Team members can hide "Resources" from the Editor role; the ORG
 * sidebar has always honoured that (components/layout/Sidebar.tsx →
 * `staffNavHiddenForRole`) and so have the routes
 * (lib/org/nav-feature-guard.ts). This shell did not — the row rendered and
 * the click landed on a page the server refused with `resources_hidden`.
 *
 * ⚠️ ONBOARDING IS NOT IN THIS ARRAY. It is prepended in `EditorWorkspace`
 * because it is the ONE row whose presence depends on a per-editor DISPLAY
 * stamp (`editorOnboardingPutAway`), and this array is a module constant. See
 * the comment at the prepend for why it goes FIRST and why it renders only on a
 * CONFIRMED answer.
 *
 * A row carrying a `navKey` is filtered by `useHiddenNavKeys()`
 * (GET /api/org/nav-visibility, added for exactly this: the brand/community
 * settings routes are leader-only, so a confined seat had nothing it was
 * allowed to read `hiddenNavItems` from). A row with NO `navKey` is not
 * gateable and always renders.
 *
 * ⚠️ IT FAILS OPEN, on purpose. An unanswered or failed read hides nothing —
 * a nav row is not a permission, the ROUTES are, and blanking a staffer's
 * workspace on a cold start would be the worse bug. The page-level "turned
 * off" state in components/org/OrgResourcesPage.tsx therefore stays: it is
 * what a direct URL still meets.
 */
const EDITOR_NAV = [
  { labelKey: "shell.nav.dashboard", href: EDITOR_HOME, icon: LayoutDashboard },
  // The editor's half of the shared editing jobs list (owner, 2026-08-23). It
  // sits second because it is the work, and the dashboard is the report.
  { labelKey: "shell.nav.jobs", href: "/editor/jobs", icon: ListChecks },
  // The charged EditRequest pool an editor claims from.
  {
    labelKey: "shell.nav.marketplace",
    href: "/editor/marketplace",
    icon: Store,
  },
  // Editor-initiated "join a brand or community" — the mirror of the
  // org-initiated invite link. See app/editor/orgs/page.tsx.
  { labelKey: "shell.nav.joinTeam", href: "/editor/orgs", icon: Building2 },
  // Owner 2026-08-09 ("have them input their paypal email though"): the
  // editor's own balance + payout destination + withdrawal ask.
  { labelKey: "shell.nav.earnings", href: "/editor/earnings", icon: Wallet },
  // Org content the editor maintains for the org that employs them — the SAME
  // library and builder the leader uses. Owner, 2026-08-27: *"editor resoruces
  // keep"*. Last, like the VA seat's own Resources row (app/va/layout.tsx), so
  // the daily editing work stays at the top.
  {
    labelKey: "shell.nav.resources",
    href: "/editor/resources",
    icon: FolderOpen,
    navKey: "resources",
  },
] as const;

/**
 * ⚠️ THE CHROME IS INSIDE THE PROVIDER, NOT BESIDE IT. `useEditorT` reads a
 * React context, so a call in `EditorLayout` itself would sit ABOVE
 * `EditorLocaleProvider` (which that same component RENDERS) and silently
 * resolve to English for every reader. The nav labels, the role tag and the
 * clients section are exactly the chrome the owner meant by "translates
 * everything", so they are rendered by this inner component, which is a child
 * of the provider and therefore reads the editor's language.
 */
function EditorWorkspace({
  isHeadEditor,
  showOnboarding,
  children,
}: {
  isHeadEditor: boolean;
  /** See the prepend below — a CONFIRMED "not put away", never a default. */
  showOnboarding: boolean;
  children: React.ReactNode;
}) {
  const t = useEditorT("workspace");
  const roleLabel = isHeadEditor
    ? t("shell.role.headEditor")
    : t("shell.role.editor");
  const hiddenNavKeys = useHiddenNavKeys();
  const navItems = useMemo(
    () => [
      /* ═══ ONBOARDING — FIRST, AND ONLY UNTIL IT IS PUT AWAY ═════════════
         Owner, 2026-08-29: *"it should be in the nav bar"*, and *"After the
         editor completes the onboarding they should be able to dismiss the
         page and it should disappear"*.

         FIRST for the same reason the creator sidebar puts it first: a setup
         checklist at the bottom of a nav is not a setup checklist. Until this
         row existed `/editor/onboarding` had NO door at all — an editor
         reached it only by being bounced there.

         ⚠️ CONFIRMED-ONLY, and that is the opposite of `creatorRoadmapPutAway`'s
         fail-open. The creator sidebar already HOLDS the roadmap object; this
         one fetches it, so "fail open to visible" would flash the row on every
         page load for an editor who has explicitly put it away — which is the
         one thing the dismissal is for. Loading and error therefore render no
         row. Nothing is lost: the page still resolves at its URL, the workspace
         lock still bounces an unfinished editor to it, and Settings still
         brings it back.

         ⛔ `editorOnboardingPutAway` IS A DISPLAY PREFERENCE, NOT PROGRESS.
         It reads `display.dismissed`, a stamp the editor set. The onboarding
         LOCK below is computed separately from `editorWorkspaceOnboarded`
         over the live predicates AND the brief's acknowledgement, so an editor
         who dismisses this row and then unlinks their Discord is still locked
         out of the workspace and still sent here — they simply were not being
         shown a nav row. */
      ...(showOnboarding
        ? [
            {
              name: t("onboarding.title"),
              href: "/editor/onboarding",
              icon: MapIcon,
            },
          ]
        : []),
      ...EDITOR_NAV.filter((item) =>
        navRowVisible(hiddenNavKeys, "navKey" in item ? item.navKey : undefined),
      ).map((item) => ({
        name: t(item.labelKey),
        href: item.href,
        icon: item.icon,
      })),
      ...(isHeadEditor
        ? [
            {
              name: t("shell.nav.assignments"),
              href: "/editor/assignments",
              icon: UserCog,
            },
          ]
        : []),
    ],
    [hiddenNavKeys, isHeadEditor, showOnboarding, t],
  );
  const assigneeNav = useMemo<WorkspaceAssigneeNavConfig>(
    () => ({
      sectionLabel: t("shell.nav.clients"),
      listEndpoint: "/api/editor/videos",
      responseKey: "students",
      hrefFor: (id) => `/editor/${id}`,
      shouldShow: (json) => json.hasOrgRelationship === true,
    }),
    [t],
  );

  return (
    <WorkspaceShell
      roleLabel={roleLabel}
      homeHref={EDITOR_HOME}
      // Owner, 2026-08-27: *"editor settings shoudl be in the [account]
      // popup"*. Not removed from the product, moved out of the nav — see
      // the tombstone block above EDITOR_NAV.
      settingsHref="/editor/settings"
      /* ═══ THE LANGUAGE SELECTOR LIVES IN THE NAV ═══════════════════════
         Owner: *"Make sure there's a language selector in the nav bar or
         something on the editor route."*, and the reason: *"A lot of these
         editors are going to be from Pakistan, India, and Indonesia."*

         It was ALREADY in Settings (components/settings/EditorLanguageCard),
         and that was the bug — Settings is the first entry of the ACCOUNT
         MENU, behind an avatar, reached by reading the English word
         "Settings". An editor who cannot read English cannot navigate an
         English nav to find the control that stops the nav being in English.

         Same context, same setter, so the two controls cannot disagree. See
         the docblock in EditorLanguageSelect.tsx. */
      navExtra={<EditorLanguageSelect />}
      navItems={navItems}
      assigneeNav={assigneeNav}
      assigneeNavPosition="bottom"
      mobileBadge={
        <span
          data-testid="editor-mobile-role-badge"
          className="shrink-0 rounded-sm border border-current px-1.5 py-0.5 font-mono text-micro uppercase text-themed-muted"
        >
          {roleLabel}
        </span>
      }
    >
      {children}
    </WorkspaceShell>
  );
}

export default function EditorLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { data: session, status } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const { status: adminActAs, retry: retryAdminActAs } =
    useAdminImpersonationStatus();
  const user = session?.user as EditorSessionUser | undefined;
  const isEditor = sessionIsEditor(user);
  const sessionHeadEditor = sessionIsHeadEditor(user);
  const confirmedImpersonating = adminActAs === "impersonating";
  // ⚠️ ONLY for a session-carried editor, and ONLY off an exempt path — an
  // admin act-as session never needs its own onboarding (there is no editor
  // account of the admin's own to onboard), and there is no point fetching
  // the roadmap for a page the lock would never touch anyway.
  const onboardingExempt = isOnboardingLockExempt(pathname);
  // ⚠️ NO LONGER GATED ON `!onboardingExempt`. The NAV ROW needs this answer on
  // every editor page — including /editor/onboarding itself, where the row must
  // still render — so the fetch runs wherever an editor is. The LOCK below is
  // what stays exempt-gated, in its own effect.
  const { status: onboardingStatus, roadmap: onboardingRoadmap } =
    useEditorOnboardingRoadmap({ enabled: isEditor });
  // A CONFIRMED "not put away". See the prepend in `EditorWorkspace`.
  const showOnboardingNav =
    onboardingStatus === "ready" &&
    onboardingRoadmap !== null &&
    !editorOnboardingPutAway(onboardingRoadmap);
  // ⚠️ BOTH FACTS, NOT JUST THE STEPS (QA editing-assignment-09). This used to
  // ask `isEditorOnboardingComplete` alone — the three LIVE predicates — while
  // `requireEditor` gates every /api/editor route on the BRIEF'S
  // ACKNOWLEDGEMENT instead. An APPROVED editor who had done Discord, PayPal
  // and tax but never pressed confirm therefore satisfied the lock, was let
  // all the way in, and was then 403'd by every request the workspace made:
  // "Dashboard failed (403)", "Could not load the marketplace", and a
  // FABRICATED "6 OF 6 ACTIVE JOBS" strip from the board's fetch-failure
  // fallback — with nothing on screen naming the confirm button that would
  // have fixed it. `editorWorkspaceOnboarded` is the conjunction, so the lock
  // and the API can no longer disagree, and the bounce below lands on the very
  // page that button is on.
  const onboardingConfirmedIncomplete =
    onboardingStatus === "ready" &&
    onboardingRoadmap !== null &&
    !editorWorkspaceOnboarded(onboardingRoadmap);
  // An org owner previewing one of their EDITOR/HEAD_EDITOR seats carries no
  // editor JWT claim and is not an admin acting-as, so without this they were
  // bounced to /dashboard the instant middleware let them in. Same three-valued
  // discipline as the act-as check: admit only on a CONFIRMED preview, and
  // never bounce while the answer is loading or errored.
  const previewRole = usePreviewRoleStatus();
  const previewingEditorSeat = isPreviewingRole(
    previewRole,
    EDITOR_STAFF_ROLES,
  );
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
      /**
       * ═══ THE EDITOR'S LANGUAGE WRAPS THE WHOLE WORKSPACE ═══════════════
       * Owner, 2026-08-27: *"a language selector in settings ... that
       * trnaslates everythign to their lagnguage on editing side"*. The
       * provider is OUTSIDE `WorkspaceShell` on purpose: the nav, the role
       * label and the settings link are as much "everything" as the page
       * body, and a provider inside the shell would leave the chrome in
       * English. `EditorDirection` is what makes Urdu read right to left.
       */
      <EditorLocaleProvider>
        <EditorDirection>
          <EditorWorkspace
            isHeadEditor={isHeadEditor}
            showOnboarding={showOnboardingNav}
          >
            {children}
          </EditorWorkspace>
        </EditorDirection>
      </EditorLocaleProvider>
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
