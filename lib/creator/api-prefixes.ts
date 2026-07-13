/**
 * CREATOR_API_PREFIXES — the EXACT allowlist of creator data-API namespaces a
 * FLAGGED (`isCreatorEnabled === true`) editor/VA team member may reach IN
 * ADDITION to their own /editor|/va surface.
 *
 * Round 1 gave a flagged editor/VA the creator PAGES but left every creator
 * DATA call 403'd by the editor/VA confinement gate (isCreatorPage covers pages
 * only), so their creator side was a dead shell. This allowlist closes that gap
 * — but deliberately as an EXPLICIT, NAMED set, never a broad `/api/*` pass.
 *
 * SAFETY CONTRACT (pinned by __tests__/middleware-creator-dual-account.test.ts):
 *   - UNFLAGGED editors/VAs: byte-identical to today — 403 on ALL of it.
 *   - FLAGGED editors/VAs: pass ONLY the prefixes below; still 403 on
 *     brand/admin/VA-management APIs and on ANY unlisted /api/*.
 *   - Plain CREATOR sessions and BRAND owners: zero behavior change (these gates
 *     never applied to them).
 *
 * EVERY listed prefix was verified to be a creator-EXCLUSIVE namespace whose
 * handlers derive their acting user from the SESSION (`requireSession` / the
 * session-first `resolveActingUserId`, which only ever widens to a signed,
 * org-matched, DB-validated "View as" cookie — never a body/query id) and scope
 * their queries to that user id. None shares a top-level name with a
 * brand/admin/editor/VA-management tree.
 *
 *   /api/dashboard   creator dashboard aggregates — every query userId-scoped.
 *   /api/campaigns   the creator's campaigns + joins; [id] routes ownership/
 *                    membership-checked; leaderboards are a joined-campaign view.
 *   /api/posts       the creator's scheduled posts; [id] routes userId-owned.
 *   /api/accounts    the creator's connected accounts; where:{userId}.
 *   /api/finances    the creator's earnings/payouts; userId-scoped.
 *   /api/videos      the creator's uploads; /serve enforces path.startsWith(id).
 *   /api/user        profile / plan / avatar / delete / onboarding-complete /
 *                    enable-creator — every handler keys id: session userId
 *                    (enable-creator is the caller's OWN flag = the disable path).
 *   /api/creator     payout-account / referrals / editors / inquiries /
 *                    onboarding-roadmap — all requireSession, creator's own rows.
 *   /api/targets     [id] PATCH ownership-checked via scheduledPost.userId.
 *   /api/drive       folders — requireProUser (session plan gate), userId-scoped.
 *   /api/sapient     video-feedback — requireSapientAccess wraps requireSession.
 *   /api/tutorial    cleanup — requireSession, deletes only the caller's state.
 *
 * DELIBERATELY EXCLUDED (fail closed — see the round-2 PR body / CONCERNS):
 *   /api/community   MIXED: the creator dashboard's member widgets
 *                    (member/todos, member/weekly-goals, member/roadmap-summaries,
 *                    self-todos, weekly-goals) ARE self-scoped, but sibling
 *                    routes under the SAME top-level prefix (dashboard, team,
 *                    invites, impersonate, member/course, member/roadmap) are
 *                    leader/org-scoped or query-`communityId`-keyed. A prefix
 *                    allowlist can't include the safe ones without opening the
 *                    dangerous ones, so we exclude the whole tree. Consequence:
 *                    CreatorWorkspaceHub's community widgets 403 for a flagged
 *                    editor/VA and degrade to their empty state (the component
 *                    already `r.ok ? … : {…}`-guards every one) — not a crash.
 *   /api/ultra       VA-MANAGEMENT (va-invites) + Ultra application — explicitly
 *                    out of scope (the brief bars VA-management APIs).
 *   /api/stripe      checkout / portal / connect — money surface; keeping it 403
 *                    preserves the staff money-safety boundary.
 *   /api/portfolio   ships dark behind PORTFOLIO_MAKER_ENABLED (middleware 404s
 *                    it already).
 *
 * (/api/auth is already exempt from the editor/VA gates via their `isAuthApi`
 * carve-out, so /api/auth/change-password on the settings page keeps working
 * without being listed here.)
 *
 * Client-safe: a plain string array + a pure matcher, no server imports — the
 * Edge-runtime middleware and its tests share ONE source of truth.
 */

/** Creator-exclusive, session-self-scoped API namespaces (see module header). */
export const CREATOR_API_PREFIXES = [
  "/api/dashboard",
  "/api/campaigns",
  "/api/posts",
  "/api/accounts",
  "/api/finances",
  "/api/videos",
  "/api/user",
  "/api/creator",
  "/api/targets",
  "/api/drive",
  "/api/sapient",
  "/api/tutorial",
] as const;

/**
 * True when `pathname` is inside an allowlisted creator API namespace.
 *
 * Matches an EXACT prefix or a `${prefix}/…` child — the trailing-slash boundary
 * stops `/api/users` or `/api/user-admin` from matching `/api/user` (mirrors the
 * isCreatorPage boundary in middleware.ts).
 */
export function isCreatorApiPath(pathname: string): boolean {
  return CREATOR_API_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}
