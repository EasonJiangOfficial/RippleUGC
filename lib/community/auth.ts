/**
 * Community leader authentication.
 *
 * A community leader = an authenticated org-session user (owner OR
 * BrandTeamMember) whose org `orgType === "COMMUNITY"`. The org is resolved
 * via `requireOrgSession("COMMUNITY")`, which for team members considers
 * ONLY memberships of COMMUNITY orgs — so a user who sits on BOTH a brand
 * team and a community team still resolves their community org here
 * (Bugbot: the old delegation to `requireBrandSession`'s single arbitrary
 * row could pick the brand membership and 403 every community API while the
 * community layout admitted them). The org sub-type is then re-asserted
 * from the DB (the token may be stale; this also covers the BRAND-role
 * owner case, which `requireOrgSession` does not sub-type-check). Mirrors
 * the discriminated success/error union shape of lib/brand-auth.ts. See
 * docs/plans/community-feature.md.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOrgSession, requireOrgStaffSession } from "@/lib/brand-auth";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/gating";
import { canManageTeamInvites } from "@/lib/team/invite-link-http";
import {
  STAFF_TEAM_ROLE,
  PLATFORM_STAFF_TEAM_ROLE,
} from "@/lib/org/staff-content-access";
import { requireAdmin } from "@/lib/admin-auth";
import { getOrCreatePlatformOrg, isPlatformOrgId } from "@/lib/platform-org";
import { ADMIN_PLATFORM_SCOPE_HEADER } from "@/lib/community/admin-platform-scope";

type TeamRole = "OWNER" | "MANAGER";
/**
 * Org-content seat — see lib/org/staff-content-access.ts.
 *
 * `PLATFORM_STAFF` is the READ-ONLY half: a pool editor whose only seat is on
 * the Ripple platform org. Every write verb refuses it (`refusePlatformStaffWrite`).
 */
type OrgContentRole =
  | TeamRole
  | typeof STAFF_TEAM_ROLE
  | typeof PLATFORM_STAFF_TEAM_ROLE;

export interface CommunityLeaderSuccess {
  userId: string;
  communityId: string;
  communityName: string | null;
  teamRole: TeamRole;
  /**
   * The community org's Opportunities MASTER toggle (Settings → Features).
   * Only meaningful to the Opportunities routes — every other community route
   * ignores it. Opportunity routes MUST 404 when this is false (nav gone +
   * routes unreachable, plan §3.2/§3.3). Fail OPEN (`!== false`) so a missing
   * flag never hides Opportunities. A missing org row is rejected above.
   */
  opportunitiesEnabled: boolean;
  error: null;
}

export interface CommunityLeaderError {
  userId: null;
  communityId: null;
  communityName: null;
  teamRole: null;
  opportunitiesEnabled: false;
  error: NextResponse;
}

export type CommunityLeaderResult =
  | CommunityLeaderSuccess
  | CommunityLeaderError;

function leaderError(error: NextResponse): CommunityLeaderError {
  return {
    userId: null,
    communityId: null,
    communityName: null,
    teamRole: null,
    opportunitiesEnabled: false,
    error,
  };
}

/**
 * Resolve the acting community-leader org from the current session.
 *
 * - Unauthenticated → 401 (propagated from requireOrgSession).
 * - Authenticated but neither a BRAND-role org nor a member of any
 *   COMMUNITY org → 403 (propagated).
 * - Resolved org whose `orgType !== "COMMUNITY"` (DB truth, covers the
 *   BRAND-role owner case) → 403 "Community access required".
 * - Otherwise → success with the resolved `communityId` (the org user id),
 *   deterministically the OLDEST community membership for multi-community
 *   members.
 */
export async function requireCommunityLeader(): Promise<CommunityLeaderResult> {
  const brand = await requireOrgSession(COMMUNITY_ORG_TYPE);
  if (brand.error) {
    return leaderError(brand.error);
  }

  const org = await prisma.user.findUnique({
    where: { id: brand.brandId },
    select: { role: true, orgType: true, brandName: true, opportunitiesEnabled: true },
  });

  // Fail-safe DB re-check (codex CX-6). `requireOrgSession(COMMUNITY)` trusts a
  // BRAND-role token for the owner case (userId===orgId) and only filters
  // team-member memberships by `brand.orgType`; it never asserts the org row's
  // `role === "BRAND"`. Leader GET read surfaces (roster/list/settings) gate on
  // this guard alone (mutation locks recheck role later). So a stale token or an
  // inconsistent `role != BRAND, orgType = COMMUNITY` row would pass. Require
  // BOTH — a real community org is always role=BRAND + orgType=COMMUNITY, so a
  // legitimate leader is never regressed; anything else 403s.
  if (org?.role !== "BRAND" || org?.orgType !== COMMUNITY_ORG_TYPE) {
    return leaderError(
      NextResponse.json(
        { error: "Community access required" },
        { status: 403 },
      ),
    );
  }

  return {
    userId: brand.userId,
    communityId: brand.brandId,
    communityName: org.brandName,
    teamRole: brand.teamRole,
    // Fail OPEN on a missing FLAG (`!== false`): existing communities that
    // never saved this column must still show Opportunities. Explicit false
    // still hides. The org row itself was already verified above.
    opportunitiesEnabled: org.opportunitiesEnabled !== false,
    error: null,
  };
}

/* -------------------------------------------------------------------------- */
/* Org-leader guard (Courses + Roadmap — shared by COMMUNITY and BRAND orgs)   */
/* -------------------------------------------------------------------------- */

export interface OrgLeaderSuccess {
  userId: string;
  /** The acting org id (the `brandId` FK the Course/Roadmap models are keyed by). */
  orgId: string;
  orgName: string | null;
  /** DB-authoritative org sub-type ("BRAND" | "COMMUNITY"). */
  orgType: string;
  /**
   * "OWNER" | "MANAGER" for org authority, or "STAFF" for a confined seat
   * (VA / EDITOR / HEAD_EDITOR) admitted to the CONTENT surfaces only.
   */
  teamRole: OrgContentRole;
  /**
   * The org's Roadmap MASTER toggle (Settings → Features). Only meaningful
   * to Roadmap routes — Course routes sharing this guard ignore it. Callers
   * that mutate/read Roadmap must check this and 403/404 when false; the
   * shared org row is already loaded here so no extra query is needed.
   */
  roadmapEnabled: boolean;
  error: null;
}

export interface OrgLeaderError {
  userId: null;
  orgId: null;
  orgName: null;
  orgType: null;
  teamRole: null;
  roadmapEnabled: null;
  error: NextResponse;
}

export type OrgLeaderResult = OrgLeaderSuccess | OrgLeaderError;

function orgLeaderError(error: NextResponse): OrgLeaderError {
  return {
    userId: null,
    orgId: null,
    orgName: null,
    orgType: null,
    teamRole: null,
    roadmapEnabled: null,
    error,
  };
}

/**
 * True iff the current request carries {@link ADMIN_PLATFORM_SCOPE_HEADER} —
 * the client-side signal that this call came from the ADMIN panel's Editor
 * Course / Editor Roadmap tabs, not the leader's own org dashboard. Isolated
 * behind a dynamic import (mirrors `importCookies` in
 * lib/org/preview-role.ts) so tests can mock `next/headers`, and so calling
 * this OUTSIDE a request scope (unit tests that invoke `requireOrgLeader`
 * directly) fails closed to "no signal" rather than throwing.
 */
async function isAdminPlatformScopeRequest(): Promise<boolean> {
  try {
    const { headers } = await import("next/headers");
    const store = await headers();
    return store.get(ADMIN_PLATFORM_SCOPE_HEADER) === "1";
  } catch {
    return false;
  }
}

/**
 * A platform ADMIN acting on THE Ripple platform org, or null for everyone else.
 * See the call site in {@link requireOrgLeader} for why this exists and why it
 * cannot widen anyone's reach.
 */
async function resolvePlatformOrgForAdmin(): Promise<OrgLeaderSuccess | null> {
  // FAIL-CLOSED on a throw, not just on a refusal. This runs on a request that
  // has ALREADY been refused, so its only jobs are "upgrade an admin" or "stay
  // out of the way" — turning someone else's clean 401/403 into a 500 (a
  // missing request scope, a session-store blip) is never acceptable.
  const { userId, error } = await requireAdmin("page:editor-training").catch(() => ({
    userId: null,
    error: true as const,
  }));
  if (error || !userId) return null;

  // The single "which org is Ripple?" decision (lib/platform-org.ts). Creation
  // is lazy and one-time; in practice the row already exists — every global
  // editor is seated in it by `ensurePlatformEditorSeat`.
  const platform = await getOrCreatePlatformOrg(prisma);
  const row = await prisma.user.findUnique({
    where: { id: platform.id },
    select: { orgType: true, brandName: true, roadmapEnabled: true },
  });

  return {
    userId,
    orgId: platform.id,
    orgName: row?.brandName ?? null,
    orgType: row?.orgType ?? "BRAND",
    teamRole: "OWNER",
    // Same fail-closed default as the normal path.
    roadmapEnabled: row?.roadmapEnabled ?? false,
    error: null,
  };
}

/**
 * Resolve the acting org-leader for the SHARED Course + Roadmap surfaces, which
 * are available to BOTH community and brand orgs.
 *
 * Unlike {@link requireCommunityLeader}, this does NOT hard-require
 * `orgType === "COMMUNITY"` — it admits a COMMUNITY org OR a standard BRAND org
 * alike. The org id is resolved SERVER-SIDE via `requireOrgSession()` (owners
 * are their own org; team managers resolve their membership, brand-preferred —
 * mirroring the app-wide home-workspace rule in lib/team/workspace.ts), so a
 * leader can only ever act on an org they genuinely belong to — a client can
 * never supply the org id. The org sub-type is re-read from the DB (the token
 * may be stale) and returned for callers that need it, but never used to reject.
 *
 * Course/Roadmap rows are keyed by `brandId` (the org), so scoping every read
 * and write to the returned `orgId` keeps each org isolated to its own content.
 */
export interface OrgLeaderOptions {
  /**
   * Admit a CONFINED STAFF seat (VA / EDITOR / HEAD_EDITOR) when the org
   * authority check declines. Defaults to FALSE — staff denied.
   *
   * ONLY the routes under `STAFF_ORG_CONTENT_API_PREFIXES`
   * (lib/org/staff-content-access.ts) may pass `true`. That is the same list
   * the edge gate in middleware.ts reads, so the two layers name one surface;
   * `lib/org/__tests__/staff-content-guard-parity.test.ts` derives the expected
   * set of route files from that constant and fails if they ever drift.
   *
   * Before #1359 the fallback below was UNCONDITIONAL, which widened every
   * `requireOrgLeader` route (roadmap, editor-productivity) at the server layer
   * and left the edge allowlist as the only thing closing them — one layer of
   * defense where the code claimed two.
   *
   * NEVER resolves the Ripple platform org, whatever seats the caller holds —
   * see the guard in {@link requireOrgLeader}.
   */
  allowStaff?: boolean;
}

export async function requireOrgLeader({
  allowStaff = false,
}: OrgLeaderOptions = {}): Promise<OrgLeaderResult> {
  // ADMIN PLATFORM SURFACE (Editor Course / Editor Roadmap tabs, +
  // /api/org/resources reached from them): checked BEFORE requireOrgSession.
  // An admin whose own account ALSO leads a real org (e.g. it IS that org's
  // BRAND-role account) would otherwise resolve THAT org below and never reach
  // the platform-admin fallback further down, which only runs on a
  // requireOrgSession REFUSAL — exactly the owner-reported bug (an admin
  // session that also resolves to "UGM" never sees Ripple's own course or
  // roadmap). The header is only a HINT: `resolvePlatformOrgForAdmin`
  // independently re-checks `requireAdmin("page:editor-training")`, so a non-admin sending it gains
  // nothing and falls through to the ordinary resolution below unaffected.
  //
  // ⚠️ RESTORED 2026-08-26. Both helpers survived the catch-up merge; only this
  // CALL was dropped, which silently reopened the bug they were written for.
  if (await isAdminPlatformScopeRequest()) {
    const asPlatformAdmin = await resolvePlatformOrgForAdmin();
    if (asPlatformAdmin) return asPlatformAdmin;
  }

  const authority = await requireOrgSession();
  // Staff fallback (owner directive 2026-08-19). A VA / EDITOR / HEAD_EDITOR
  // seat is org staff, not a creator: they must be able to read AND add the
  // org's Resources and Recorded calls. `requireOrgSession` refuses them by
  // design (it would hand them a MANAGER seat across the money/roster routes),
  // so the widening lives HERE — on the content guard alone, opted into by the
  // allowlisted content routes only — and only after that guard has already
  // declined. A 401 (no session at all) is returned untouched; only a 403 is
  // retried as staff. See lib/org/staff-content-access.ts.
  const viaStaffFallback =
    allowStaff && !!authority.error && authority.error.status === 403;
  const org = viaStaffFallback ? await requireOrgStaffSession() : authority;
  if (org.error) {
    // PLATFORM ADMIN → THE RIPPLE ORG (owner, 2026-08-14: the editor-training
    // course). A platform admin owns no org and holds no team seat, so
    // `requireOrgSession` refuses them — which would leave the editor course
    // with no author. Rather than fork admin-only copies of eight course
    // handlers, authorization is EXTENDED here: the ONE shared guard resolves
    // "Ripple" for an admin, and every route keeps its single `brandId`-scoped
    // query untouched.
    //
    // Cannot widen anyone's reach:
    //   - it runs ONLY on a request that already 401/403'd, so no existing
    //     caller's result changes;
    //   - it returns the PLATFORM org id and nothing else, so an admin reaches
    //     Ripple's own content and never a customer org's through this path;
    //   - staff-only seats (EDITOR/HEAD_EDITOR/VA) are refused by
    //     `requireOrgSession` and are not admins, so an editor still cannot
    //     mutate the course they are meant to watch.
    //
    // `requireAdmin` reads the RAW session, so an admin who is "logged in as"
    // an org still resolves that org above (this branch is unreachable for
    // them); logged in as a creator they land on Ripple, which is what an admin
    // is entitled to see anyway.
    const asPlatformAdmin = await resolvePlatformOrgForAdmin();
    if (asPlatformAdmin) return asPlatformAdmin;
    return orgLeaderError(org.error);
  }

  // ─── The staff fallback may NEVER resolve the RIPPLE PLATFORM ORG ─────────
  // `requireOrgStaffSession` picks the OLDEST confined seat with no org
  // predicate, and `ensurePlatformEditorSeat` (lib/editor/provisioning.ts)
  // mints a `BrandTeamMember{brandId: <platform org>, role: EDITOR}` for EVERY
  // self-serve editor the moment an admin approves them. For a pool-only
  // editor that is their only — therefore oldest — seat, so the fallback above
  // handed them `orgId === <platform org>` and, with it, author+DELETE
  // authority over Ripple's OWN content on all of `STAFF_ORG_CONTENT_API_PREFIXES`
  // (Resources, Courses, Recorded calls) — the training material they are
  // seated to WATCH. Every pool editor resolves the same shared org, so it was
  // also editor-to-editor cross-write inside one tenant.
  //
  // The 2026-08-19 directive was "the org that EMPLOYS them"; the platform pool
  // employs nobody's content. Scoped to the fallback ONLY: a genuine OWNER /
  // MANAGER authority seat on the platform org (how admins author the training
  // course) is untouched, because that path never reaches here.
  //
  // Reuses `isPlatformOrgId` — the one predicate the VA/editor assignment paths
  // already ask this question with. Do not re-implement it as an
  // `isPlatformOrg` column read.
  //
  // KNOWN GAP (not a hole): a staffer who holds BOTH a platform seat and a real
  // org seat resolves the PLATFORM one here rather than the real org, because
  // `requireOrgStaffSession` has no non-platform seat preference (the one
  // lib/editor/auth.ts implements at `realOrgSeat`). Closing that belongs in
  // lib/brand-auth.ts. Until it is closed such a staffer reads the platform
  // library and cannot write EITHER org's content through this guard — a
  // narrower reach than the seat is entitled to, never a wider one.
  //
  // ⚠️ IT IS A READ SEAT, NOT A REFUSAL (fixed 2026-08-29). The first cut of
  // this guard returned a bare 403 `{ error: "Forbidden" }`, which is right
  // about the WRITE and wrong about the READ: `ensurePlatformEditorSeat` mints
  // that seat precisely so a pool editor can OPEN Ripple's shared library, and
  // /editor/resources is nothing but that library. The owner hit it the same
  // day — a red "Forbidden" and a "Try again" that could never work.
  //
  // So the seat is admitted with a DISTINCT `teamRole`, and the write verbs
  // refuse that role: `refusePlatformStaffWrite` in lib/org/staff-write-guard.ts,
  // required on every non-GET handler under `STAFF_ORG_CONTENT_API_PREFIXES` by
  // lib/org/__tests__/staff-content-write-guard-parity.test.ts. Same shape as
  // the STAFF seat's own write refusal — one admitted seat, guarded verbs —
  // rather than a second authorization mechanism beside it.
  const platformStaff =
    viaStaffFallback && (await isPlatformOrgId(prisma, org.brandId));

  const row = await prisma.user.findUnique({
    where: { id: org.brandId },
    select: { orgType: true, brandName: true, roadmapEnabled: true },
  });

  return {
    userId: org.userId,
    orgId: org.brandId,
    orgName: row?.brandName ?? null,
    orgType: row?.orgType ?? "BRAND",
    teamRole: platformStaff ? PLATFORM_STAFF_TEAM_ROLE : org.teamRole,
    // Fail CLOSED (not ?? true) to match the server-side gate design
    // elsewhere in this feature — a missing org row is a data anomaly, not
    // grounds to leave Roadmap in effect.
    roadmapEnabled: row?.roadmapEnabled ?? false,
    error: null,
  };
}

/**
 * STRICTER org-leader guard for staff-management surfaces. Unlike
 * {@link requireOrgLeader}, this gates on the acting user's TRUE
 * `BrandTeamMember.role` — a real OWNER or MANAGER — not the session `teamRole`.
 *
 * TOMBSTONE (2026-08-08): it was introduced for the MONEY-/QA-sensitive WARMUP
 * surfaces (the add-on checkout, the warmup-QA queue + verdict, the bot opt-in),
 * all of which were deleted with the in-app warmup product. It is NOT
 * warmup-specific and is STILL LOAD-BEARING on six live routes — the brand
 * team's editor and VA overview/detail reads and the VA shift editor — so it
 * stays exactly as it is.
 *
 * WHY: `requireOrgSession` COLLAPSES every non-owner membership (MANAGER, VA,
 * EDITOR) down to `teamRole === "MANAGER"`, so `requireOrgLeader` alone would
 * admit a VA or EDITOR staff member who hits these APIs directly (they can't
 * see the UI, but the route is reachable). Reuses the raw-role helper
 * `canManageTeamInvites` (#590), which is authoritative: the org ACCOUNT itself
 * (`userId === orgId`) is always allowed; any other caller must hold an
 * OWNER/MANAGER membership on THIS org; a VA/EDITOR (or non-member) is denied.
 *
 * The org id is still resolved SERVER-SIDE (via requireOrgLeader) — a client can
 * never supply it. Returns the same {@link OrgLeaderResult} shape so callers
 * swap `requireOrgLeader` → `requireOrgManager` with no other change.
 */
export async function requireOrgManager(): Promise<OrgLeaderResult> {
  const leader = await requireOrgLeader();
  if (leader.error) {
    return leader;
  }

  if (!(await canManageTeamInvites(leader.orgId, leader.userId))) {
    return orgLeaderError(
      NextResponse.json(
        { error: "Owner or manager access required" },
        { status: 403 },
      ),
    );
  }

  return leader;
}
