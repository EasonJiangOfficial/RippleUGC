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
import {
  EDITOR_STAFF_ROLES,
  HEAD_EDITOR_TEAM_ROLE,
} from "@/lib/editor/session";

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

/**
 * Resolve the acting editor + their org + assigned students from the session.
 *
 * - Unauthenticated → 401.
 * - Authenticated but no EDITOR team membership → 403.
 * - Otherwise → success with EVERY seat in `brandIds`, the primary seat in
 *   `brandId`, and the union of assigned students in `creatorUserIds`.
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

  // EVERY editor seat, oldest first. One query — the seats drive both the
  // primary-org pick and the multi-seat student union below.
  const seats = await prisma.brandTeamMember
    .findMany({
      where: { userId, role: { in: [...EDITOR_STAFF_ROLES] } },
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
