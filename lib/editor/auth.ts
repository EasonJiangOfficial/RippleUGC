/**
 * Editor authentication + org/assignment scoping.
 *
 * An EDITOR is org-side video staff: a `BrandTeamMember` whose `role` string is
 * "EDITOR" (NOT a global account role). This guard is the single chokepoint for
 * every /api/editor/* route and the /editor page. It mirrors the discriminated
 * success/error union shape of lib/brand-auth.ts / lib/community/auth.ts.
 *
 * Resolution (all from the DB — the JWT snapshot may be stale):
 *   1. The session user must have ≥1 BrandTeamMember row with role="EDITOR".
 *      The OLDEST such membership (invitedAt asc, then id) is the acting org —
 *      deterministic for the (rare) multi-org editor.
 *   2. The editor's assigned students are the EditorAssignment rows for
 *      (editorUserId = this user, brandId = the acting org). This is the ONLY
 *      set of students the session may read or mutate.
 *
 * MONEY-SAFETY: every downstream query is scoped to `brandId` + these
 * `creatorUserIds`; an editor never sees another org's or another student's
 * data, earnings, or pay.
 */
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { resolveEffectiveSession } from "@/lib/admin/effective-user";
import {
  EDITOR_STAFF_ROLES,
  HEAD_EDITOR_TEAM_ROLE,
} from "@/lib/editor/session";

export interface EditorSessionSuccess {
  userId: string;
  brandId: string;
  creatorUserIds: string[];
  /** True when the acting membership is HEAD_EDITOR. */
  isHeadEditor: boolean;
  /**
   * True when the acting seat is a REAL brand/community org (`isPlatformOrg:
   * false`) rather than the "Ripple" platform pool every global-scope editor
   * is auto-seated into as a floor (`ensurePlatformEditorSeat`,
   * lib/editor/provisioning.ts). THE single "does this editor belong to a
   * brand/community" predicate — every UI surface that gates on that question
   * (the dashboard's assigned-clients card, the sidebar nav block, the
   * "Assigned clients" overview tile) reads THIS field via the API routes
   * that call `requireEditor()`, rather than re-deriving it, so the three
   * surfaces cannot drift out of sync with each other.
   */
  hasOrgRelationship: boolean;
  error: null;
}

export interface EditorSessionError {
  userId: null;
  brandId: null;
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
    creatorUserIds: null,
    isHeadEditor: null,
    hasOrgRelationship: null,
    error: NextResponse.json({ error: message }, { status }),
  };
}

/**
 * Resolve the acting editor + their org + assigned students from the session.
 *
 * - Unauthenticated → 401.
 * - Authenticated but no EDITOR team membership → 403.
 * - Otherwise → success with `brandId` and the assigned `creatorUserIds`.
 *
 * Fail-closed: a transient DB error resolving the membership surfaces as 403.
 */
export async function requireEditor(): Promise<EditorSessionResult> {
  const realSession = await getServerSession(authOptions);
  if (!realSession?.user) {
    return editorError(401, "Unauthorized");
  }

  const { session } = await resolveEffectiveSession(realSession);

  const user = session.user as { id?: string };
  const userId = user.id;
  if (!userId) {
    return editorError(401, "Unauthorized");
  }

  // ⚠️ A REAL ORG SEAT BEATS THE RIPPLE PLATFORM SEAT, REGARDLESS OF AGE.
  //
  // Owner, 2026-08-11: every editor is in the general Ripple pool and may ALSO
  // *"join a brand or community if they want"* — additive, never a replacement.
  // A general-pool editor is seated in the platform org, so an editor who joins
  // a brand LATER holds two seats and the plain oldest-seat rule would resolve
  // the PLATFORM one forever: their new org's assigned students would be
  // invisible and the seat silently burned. That is precisely the failure
  // lib/team/seat-conflict.ts refuses to create, and this is the other half of
  // making the platform-org carve-out there safe.
  //
  // Two queries, not one, and deliberately: the first IS the pre-existing query
  // plus one predicate, so a brand/community editor still resolves in a single
  // round trip and the fallback only runs for a pool-only editor.
  const realOrgSeat = await prisma.brandTeamMember
    .findFirst({
      where: {
        userId,
        role: { in: [...EDITOR_STAFF_ROLES] },
        brand: { isPlatformOrg: false },
      },
      orderBy: [{ invitedAt: "asc" }, { id: "asc" }],
      select: { brandId: true, role: true },
    })
    .catch(() => null);

  const editorMembership =
    realOrgSeat ??
    (await prisma.brandTeamMember
      .findFirst({
        where: { userId, role: { in: [...EDITOR_STAFF_ROLES] } },
        orderBy: [{ invitedAt: "asc" }, { id: "asc" }],
        select: { brandId: true, role: true },
      })
      .catch(() => null));

  if (!editorMembership) {
    return editorError(403, "Editor access required");
  }

  const brandId = editorMembership.brandId;
  // Real seat resolved on the FIRST (isPlatformOrg:false) query — the second
  // query only ever runs/wins for a pool-only editor, so its resolving means
  // the acting org is the platform pool, not a brand/community relationship.
  const hasOrgRelationship = realOrgSeat !== null;

  // DOUBLE scope (mirrors requireVa): assigned to this editor in this org AND
  // the student is STILL a member (BrandMembership) of this org. A stale
  // assignment for a creator who left the org can never leak.
  const assignments = await prisma.editorAssignment
    .findMany({
      where: {
        editorUserId: userId,
        brandId,
        creator: { creatorMemberships: { some: { brandId } } },
      },
      select: { creatorUserId: true },
      orderBy: { createdAt: "asc" },
    })
    .catch(() => [] as { creatorUserId: string }[]);

  return {
    userId,
    brandId,
    creatorUserIds: assignments.map((a) => a.creatorUserId),
    isHeadEditor: editorMembership.role === HEAD_EDITOR_TEAM_ROLE,
    hasOrgRelationship,
    error: null,
  };
}

/** HEAD_EDITOR-only guard for assignment management routes. */
export async function requireHeadEditor(): Promise<EditorSessionResult> {
  const result = await requireEditor();
  if (result.error) return result;
  if (!result.isHeadEditor) {
    return editorError(403, "Head editor access required");
  }
  return result;
}
