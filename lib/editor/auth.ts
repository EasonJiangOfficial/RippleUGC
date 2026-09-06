/**
 * Editor authentication + MULTI-SEAT org/assignment scoping.
 *
 * An EDITOR is org-side video staff: a `BrandTeamMember` whose `role` string is
 * "EDITOR" or "HEAD_EDITOR" (NOT a global account role). This guard is the
 * single chokepoint for every /api/editor/* route and the /editor page. It
 * mirrors the discriminated success/error union shape of lib/brand-auth.ts /
 * lib/community/auth.ts.
 *
 * MULTI-SEAT (owner, 2026-08-18: "Editors should be able to have a platform
 * pool seat and a brand seat and Community seat. It's not that any seat loses.
 * They can co-exist."). This guard used to resolve exactly ONE acting org and
 * call it "the ONLY acting org". That silently buried every other seat: an
 * editor in the Ripple platform pool who gained a brand seat lost their whole
 * platform roster, with no switch and no way back. It now returns EVERY seat.
 *
 * Resolution (all from the DB — the JWT snapshot may be stale):
 *   1. The session user must have ≥1 BrandTeamMember row with an editor role.
 *      `brandIds` is EVERY such seat, oldest first.
 *   2. `brandId` remains the PRIMARY seat, resolved exactly as before (a real
 *      brand/community org beats the platform pool, then oldest wins). It is
 *      now only the default org for the org-management surfaces
 *      (/api/editor/assignments), never a scope fence for the editor's own work.
 *   3. `creatorUserIds` is the UNION of the editor's assigned students across
 *      ALL seats. This is the ONLY set of students the session may read or
 *      mutate.
 *
 * ═══ THE ONBOARDING GATE (2026-08-20) ══════════════════════════════════════
 * `EditorProfile` is the self-serve editor identity record. It is BRAND NEW, so
 * EVERY editor working today has NO ROW: they were all seated by `TeamInvite`,
 * long before the table existed. The gate is therefore written so that an
 * ABSENT PROFILE IS ALWAYS ALLOWED — see {@link editorOnboardingBlocks}. A gate
 * written `if (!profile?.onboardingCompletedAt) block` would lock out every
 * existing editor the moment it deployed. This is the ONE place the gate is
 * enforced; do not restate the predicate anywhere else.
 *
 * MONEY-SAFETY / TENANCY: the union is built from a PER-SEAT `OR`, never from a
 * flat `brandId: { in: brandIds }`. Each disjunct keeps the original DOUBLE
 * scope intact — the assignment is in org X AND the student is still a
 * BrandMembership of that SAME org X. Widening to a flat `in` would let an
 * assignment in org A pair with a membership in org B and leak a creator from
 * an org the editor holds no seat in. Every downstream query is scoped to
 * `brandIds` + these `creatorUserIds`.
 */
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { resolveEffectiveSession } from "@/lib/admin/effective-user";
import { resolveActingUserId } from "@/lib/community/acting-user";
import {
  EDITOR_STAFF_ROLES,
  HEAD_EDITOR_TEAM_ROLE,
} from "@/lib/editor/session";
import { resolveLivePreviewRole } from "@/lib/org/preview-role-session";

export interface EditorSessionSuccess {
  userId: string;
  /**
   * The PRIMARY seat — a real brand/community org if the editor holds one,
   * else the platform pool. Default org for the org-management surfaces only.
   * Never use it to fence the editor's own work; use `brandIds`.
   */
  brandId: string;
  /** EVERY editor seat this account holds, oldest first. Never empty. */
  brandIds: string[];
  /** The subset of `brandIds` where the seat is HEAD_EDITOR. */
  headEditorBrandIds: string[];
  /** Union of assigned students across ALL seats (per-seat double-scoped). */
  creatorUserIds: string[];
  /**
   * True when ANY seat is HEAD_EDITOR — matching the client-side
   * `sessionIsHeadEditor`/`hasHeadEditorMembership` rule (lib/editor/session.ts),
   * which has always been "some membership". Under the old single-org
   * resolution this was the PRIMARY seat's role only, so a head editor of org B
   * who also held a plain editor seat in org A was 403'd out of the assignment
   * routes their own nav still offered them. Which org they may manage is
   * `headEditorBrandIds`, never this flag.
   */
  isHeadEditor: boolean;
  /**
   * True when the acting seat is a real brand/community org (`isPlatformOrg:
   * false`) rather than the platform pool. Shared gate for the dashboard's
   * assigned-clients card, the sidebar nav block, and the overview tile.
   */
  hasOrgRelationship: boolean;
  error: null;
}

export interface EditorSessionError {
  userId: null;
  brandId: null;
  brandIds: null;
  headEditorBrandIds: null;
  creatorUserIds: null;
  isHeadEditor: null;
  hasOrgRelationship: null;
  error: NextResponse;
}

export type EditorSessionResult = EditorSessionSuccess | EditorSessionError;

function editorError(status: 401 | 403, message: string): EditorSessionError {
  return {
    userId: null,
    brandId: null,
    brandIds: null,
    headEditorBrandIds: null,
    creatorUserIds: null,
    isHeadEditor: null,
    hasOrgRelationship: null,
    error: NextResponse.json({ error: message }, { status }),
  };
}

/** Kept local so this module (the gate) does not import the writer module. */
const EDITOR_PROFILE_APPROVED = "APPROVED";

/** The `EditorProfile` columns the onboarding gate reads. */
export interface EditorOnboardingProfile {
  status: string;
  onboardingCompletedAt: Date | null;
}

/**
 * THE ONBOARDING GATE, AS ONE PREDICATE. Blocks ONLY an editor who
 *
 *   (a) HAS an `EditorProfile` row, AND
 *   (b) whose application was `APPROVED`, AND
 *   (c) who has not finished onboarding (`onboardingCompletedAt === null`).
 *
 * ⚠️ `null` — NO PROFILE — IS ALWAYS ALLOWED, AND THAT IS THE WHOLE POINT.
 * Every editor seated before this table existed (all of them, by `TeamInvite`)
 * has no row. "No row" means "seated the old way", never "has not onboarded".
 * Inverting this one branch is how the feature locks out the entire existing
 * editor roster on deploy.
 *
 * A PENDING / REJECTED / REVOKED profile is also allowed through: an existing
 * editor who fills in the self-serve form does not lose the seat they already
 * hold. Access is removed by removing the SEAT, never by this predicate.
 */
export function editorOnboardingBlocks(
  profile: EditorOnboardingProfile | null | undefined,
): boolean {
  if (!profile) return false;
  return (
    profile.status === EDITOR_PROFILE_APPROVED &&
    profile.onboardingCompletedAt === null
  );
}

export interface RequireEditorOptions {
  /**
   * Skip the onboarding gate.
   *
   * ⚠️ THIS DOC SAID "ONLY `/api/editor/onboarding`" AND THAT WAS THE BUG
   * (corrected 2026-09-06). `/editor/onboarding` is a PAGE, not one endpoint:
   * it renders cards that read and write through several routes, and none of
   * them passed this flag. An APPROVED editor loading their own onboarding
   * checklist therefore got, measured live:
   *
   *   403 /api/editor/videos      403 /api/editor/withdrawals
   *   403 /api/editor/tax-form    403 /api/editor/locale
   *   403 PUT /api/editor/payout-account  ("Finish your editor onboarding first")
   *
   * — and the tax card rendered "Could not load your tax form status. Refresh
   * to try again.", advice that could never work because the refresh 403s
   * identically. The gate was blocking the steps that clear the gate.
   *
   * ⛳ THE RULE, so the next route gets it right: pass this when the caller is
   * something an editor must reach IN ORDER TO FINISH onboarding, or a
   * read-only card on the onboarding page. Do NOT pass it on anything that
   * spends, claims, or takes money out. The live split is the two verbs of
   * `/api/editor/withdrawals`: GET passes it (read your balance while
   * onboarding), POST does not (withdrawing needs a filed certificate and a
   * confirmed destination, which is what onboarding produces).
   *
   * Pinned by `__tests__/editor-onboarding-surface-not-self-403.test.ts`.
   */
  allowIncompleteOnboarding?: boolean;
}

/**
 * Resolve the acting editor + their org + assigned students from the session.
 *
 * - Unauthenticated → 401.
 * - Authenticated but no EDITOR team membership → 403.
 * - An APPROVED applicant who has not finished onboarding → 403 (see
 *   {@link editorOnboardingBlocks}). An editor with NO profile is never
 *   blocked here.
 * - Otherwise → success with EVERY seat in `brandIds`, the primary seat in
 *   `brandId`, and the union of assigned students in `creatorUserIds`.
 *
 * Fail-closed: a transient DB error resolving the membership surfaces as 403.
 */
/**
 * "IS THIS ACCOUNT AN EDITOR?" — the audience question, without the 401/403.
 *
 * `requireEditor` is the gate: it resolves seats, students, previews and
 * impersonation, and answers with a `NextResponse` when the answer is no. A
 * surface that only wants to know WHICH AUDIENCE it is rendering for cannot
 * use it — a shared page like `/support` is legitimately reached by both a
 * creator and an editor, and neither is an error.
 *
 * So this is the same predicate and nothing else: an editor is a
 * `BrandTeamMember` whose role is in `EDITOR_STAFF_ROLES`, read from the DB
 * (the JWT snapshot may be stale — same reason `requireEditor` re-reads it).
 * It deliberately ignores preview/"view as", which change whose WORKSPACE you
 * see, not which Discord invite is correct for the person clicking.
 *
 * FAILS CLOSED to `false`: a DB blip must not upgrade a creator's invite.
 */
export async function userHoldsEditorSeat(userId: string): Promise<boolean> {
  const seat = await prisma.brandTeamMember
    .findFirst({
      where: { userId, role: { in: [...EDITOR_STAFF_ROLES] } },
      select: { id: true },
    })
    .catch(() => null);
  return seat !== null;
}

export async function requireEditor(
  options?: RequireEditorOptions,
): Promise<EditorSessionResult> {
  const realSession = await getServerSession(authOptions);
  if (!realSession?.user) {
    return editorError(401, "Unauthorized");
  }

  const { session } = await resolveEffectiveSession(realSession);

  const user = session.user as { id?: string };
  const sessionUserId = user.id;
  if (!sessionUserId) {
    return editorError(401, "Unauthorized");
  }

  // ── Read-only "View as" (rc_impersonate): act as the PREVIEWED MEMBER ──────
  // A leader previewing one of their own members sees that member's editing
  // workspace — the gap Jomar reported ("cant see editor side for student",
  // 2026-08-23). Resolved by swapping the acting id and FENCING every seat to
  // the ONE org the preview is bound to (`acting.scopeOrgId`, === the org the
  // live session proved it controls). The fence lands on the seat query below,
  // so `brandIds`, `headEditorBrandIds` and the per-seat student union all
  // inherit it — there is no second place to forget it.
  //
  // Strictly NARROWER than the member's own session, never wider: their seats
  // in any OTHER org are dropped, a member with no editor seat in the bound org
  // still 403s, and the middleware non-GET wall keeps the surface read-only.
  // It never gives the LEADER an editor identity — `userId` becomes the
  // member's, so every downstream `editorUserId` scope is the member's.
  //
  // Distinct from the rc_preview_role branch below: that previews one of the
  // owner's own SEATS; this previews a member the leader is already viewing as.
  const acting = await resolveActingUserId(sessionUserId);
  const viewingAsMember =
    acting.impersonating && acting.scopeOrgId !== null
      ? { userId: acting.actingUserId as string, orgId: acting.scopeOrgId as string }
      : null;
  const userId = viewingAsMember?.userId ?? sessionUserId;
  const seatOrgFence = viewingAsMember?.orgId ?? null;

  // ── "Preview as a team-member role": the owner sees THIS seat's workspace ──
  // An org owner who started a preview of an EDITOR/HEAD_EDITOR seat acts as
  // that seat here, read-only (the middleware non-GET wall blocks every write
  // while the cookie is present). Resolved BEFORE the caller's own seats so an
  // owner who ALSO holds an editor seat somewhere sees the PREVIEWED editor,
  // not themselves.
  //
  // ⚠️ SINGLE-ORG ON PURPOSE. The normal path is deliberately MULTI-SEAT: a real
  // editor's `brandIds` is every org they staff, and `creatorUserIds` is the
  // union across all of them. A preview must NOT inherit that. Org A's owner may
  // see only org A's work, so `brandIds` is exactly `[preview.orgId]` and the
  // assignment query keeps the same per-seat DOUBLE scope against that one org.
  // Widening this to the target's other seats is a cross-tenant leak.
  // Keyed on the SESSION user: rc_preview_role is the owner's own preview of
  // one of their seats and is unrelated to whom they are viewing as.
  const preview = viewingAsMember
    ? null
    : await resolveLivePreviewRole(sessionUserId, EDITOR_STAFF_ROLES);
  if (preview) {
    const previewSeatOrg = await prisma.user
      .findUnique({
        where: { id: preview.orgId },
        select: { isPlatformOrg: true },
      })
      .catch(() => null);

    const previewAssignments = await prisma.editorAssignment
      .findMany({
        where: {
          editorUserId: preview.targetUserId,
          brandId: preview.orgId,
          creator: { creatorMemberships: { some: { brandId: preview.orgId } } },
        },
        select: { creatorUserId: true },
        orderBy: { createdAt: "asc" },
      })
      .catch(() => [] as { creatorUserId: string }[]);

    const previewIsHead = preview.role === HEAD_EDITOR_TEAM_ROLE;
    return {
      userId: preview.targetUserId,
      brandId: preview.orgId,
      brandIds: [preview.orgId],
      headEditorBrandIds: previewIsHead ? [preview.orgId] : [],
      creatorUserIds: [
        ...new Set(previewAssignments.map((a) => a.creatorUserId)),
      ],
      isHeadEditor: previewIsHead,
      hasOrgRelationship: previewSeatOrg?.isPlatformOrg === false,
      error: null,
    };
  }

  // EVERY editor seat, oldest first. One query — the seats drive both the
  // primary-org pick and the multi-seat student union below.
  const seats = await prisma.brandTeamMember
    .findMany({
      where: {
        userId,
        role: { in: [...EDITOR_STAFF_ROLES] },
        // CROSS-ORG BOUNDARY for a "View as" preview. Null otherwise, so a
        // real editor's own multi-seat resolution is byte-identical.
        ...(seatOrgFence ? { brandId: seatOrgFence } : {}),
      },
      orderBy: [{ invitedAt: "asc" }, { id: "asc" }],
      select: {
        brandId: true,
        role: true,
        brand: { select: { isPlatformOrg: true } },
      },
    })
    .catch(() => null);

  // Fail CLOSED: `null` is a DB error, `[]` is a genuine non-editor. Both 403,
  // but they must stay distinguishable from an empty-but-valid seat list.
  if (!seats || seats.length === 0) {
    return editorError(403, "Editor access required");
  }

  // ── THE ONBOARDING GATE ─────────────────────────────────────────────────
  // Fail OPEN, deliberately, and NOT for the usual reasons. An unreadable
  // profile is indistinguishable from an ABSENT one, and absent means "seated
  // by TeamInvite before this table existed" — i.e. every editor working
  // today. Failing closed on a transient read error would 403 the entire
  // roster during a blip. The try/catch (rather than `.catch`) also covers a
  // client that predates the model.
  if (!options?.allowIncompleteOnboarding) {
    let profile: EditorOnboardingProfile | null = null;
    try {
      profile = await prisma.editorProfile.findUnique({
        where: { userId },
        select: { status: true, onboardingCompletedAt: true },
      });
    } catch {
      profile = null;
    }
    if (editorOnboardingBlocks(profile)) {
      return editorError(403, "Finish your editor onboarding first");
    }
  }

  // A real org seat beats the Ripple platform seat, regardless of age — the
  // platform pool is where every in-house editor sits, so oldest-wins would
  // resolve it forever. This picks the PRIMARY org only; no seat is dropped.
  const realOrgSeat = seats.find((seat) => !seat.brand.isPlatformOrg) ?? null;
  const primarySeat = realOrgSeat ?? seats[0];

  const brandId = primarySeat.brandId;
  const brandIds = seats.map((seat) => seat.brandId);
  const headEditorBrandIds = seats
    .filter((seat) => seat.role === HEAD_EDITOR_TEAM_ROLE)
    .map((seat) => seat.brandId);
  const hasOrgRelationship = realOrgSeat !== null;

  // PER-SEAT DOUBLE scope (mirrors requireVa): for EACH seat, the assignment is
  // in that org AND the student is STILL a BrandMembership of that SAME org.
  // Written as an OR of per-seat pairs, NOT `brandId: { in: brandIds }` — a
  // flat `in` would let an assignment in org A satisfy itself with a membership
  // in org B, leaking a creator from an org this editor holds no seat in. A
  // stale assignment for a creator who left the org can never leak either.
  const assignments = await prisma.editorAssignment
    .findMany({
      where: {
        editorUserId: userId,
        OR: brandIds.map((seatBrandId) => ({
          brandId: seatBrandId,
          creator: { creatorMemberships: { some: { brandId: seatBrandId } } },
        })),
      },
      select: { creatorUserId: true },
      orderBy: { createdAt: "asc" },
    })
    .catch(() => [] as { creatorUserId: string }[]);

  return {
    userId,
    brandId,
    brandIds,
    headEditorBrandIds,
    creatorUserIds: [...new Set(assignments.map((a) => a.creatorUserId))],
    isHeadEditor: headEditorBrandIds.length > 0,
    hasOrgRelationship,
    error: null,
  };
}

/**
 * HEAD_EDITOR-only guard for assignment management routes.
 *
 * Passing means the account holds a HEAD_EDITOR seat SOMEWHERE. It does NOT say
 * which org they may act on — callers MUST pick the target org out of
 * `headEditorBrandIds` (see resolveHeadEditorOrg) and never trust a client id.
 */
export async function requireHeadEditor(): Promise<EditorSessionResult> {
  const result = await requireEditor();
  if (result.error) return result;
  if (!result.isHeadEditor) {
    return editorError(403, "Head editor access required");
  }
  return result;
}

/**
 * Pick the org a head editor is acting on for an org-management request.
 *
 * A head editor may now hold HEAD_EDITOR seats in several orgs at once, so the
 * org can no longer be implied. `requested` comes from the client and is
 * ALLOW-LISTED against `headEditorBrandIds` — an id they hold no HEAD_EDITOR
 * seat in returns null and the caller must 403. With no `requested` the first
 * (oldest) head-editor seat is the default, so single-org head editors are
 * unaffected and no request needs a new parameter.
 */
export function resolveHeadEditorOrg(
  headEditorBrandIds: readonly string[],
  requested: string | null | undefined,
): string | null {
  if (!requested) return headEditorBrandIds[0] ?? null;
  return headEditorBrandIds.includes(requested) ? requested : null;
}
