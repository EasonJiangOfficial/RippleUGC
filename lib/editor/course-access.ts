/**
 * lib/editor/course-access.ts — who may READ the Ripple editor-training course.
 *
 * The owner's ask (2026-08-14): *"add a course page where I can upload vids to
 * teach new ripple editors how to edit ugc videos, just use the same course
 * feature that exists for brands communities and creators"*.
 *
 * HOW IT IS SCOPED — no schema change. `Course.brandId` is a BARE org id (no
 * FK), so the editor course is simply a `Course` row whose `brandId` is THE
 * PLATFORM ORG (`User.isPlatformOrg = true`, "Ripple" — see lib/platform-org.ts).
 * Every existing course query is already `brandId`-scoped, so:
 *   - a customer org's leader/member reads filter on THEIR org id and can never
 *     see the platform org's rows;
 *   - an editor is admitted (below) ONLY for the platform org id, so a customer
 *     org's course is never reachable through the editor path either.
 *
 * WHO COUNTS AS AN EDITOR HERE. Deliberately the ADMIN GRANT, not the seat:
 * an `EditorProfile` that is `active` (not revoked) and has a non-null
 * `approvedAt` (not a pending self-serve applicant) — the same two columns
 * `lib/editor/scope.ts` gates the marketplace on, and for the same reason. A
 * staff seat is required on top so an orphaned profile alone opens nothing.
 * `globalScope` is NOT required: a brand-downgraded editor is still a Ripple
 * editor and still has to learn the job.
 *
 * lib-only: Prisma only, no next/*, so both the API guard and the RSC page can
 * import it.
 */
import { prisma } from "@/lib/prisma";

/** The team-seat roles that make someone editing staff (mirrors lib/editor/session.ts). */
const EDITOR_STAFF_ROLES = ["EDITOR", "HEAD_EDITOR"] as const;

/**
 * True iff `orgId` is THE platform org. Thin read wrapper so callers never
 * hard-code the id and never accidentally CREATE the org on a read path
 * (`getOrCreatePlatformOrg` is for the write/admin paths).
 */
export async function isPlatformCourseOrg(orgId: string): Promise<boolean> {
  const org = await prisma.user.findUnique({
    where: { id: orgId },
    select: { isPlatformOrg: true },
  });
  return org?.isPlatformOrg === true;
}

/** The platform org's id, or null when it has never been created. */
export async function platformCourseOrgId(): Promise<string | null> {
  const org = await prisma.user.findFirst({
    where: { isPlatformOrg: true },
    select: { id: true },
  });
  return org?.id ?? null;
}

/**
 * The moment this user became an approved editor, or null if they are not one.
 *
 * Returning the timestamp rather than a boolean is what lets the caller reuse it
 * as the member-access `joinedAt` anchor (the same role a `BrandMembership`'s
 * `joinedAt` plays) without a second query.
 */
export async function approvedEditorSince(userId: string): Promise<Date | null> {
  const profile = await prisma.editorProfile.findFirst({
    where: {
      userId,
      // Revoked. Distinct from "never approved" on purpose — see the schema.
      active: true,
      // Pending self-serve applicant. Reaches nothing.
      approvedAt: { not: null },
      // Belt-and-braces: an EditorProfile with no staff seat anywhere is not a
      // working editor. Fails closed if the two ever drift.
      user: {
        teamMemberships: { some: { role: { in: [...EDITOR_STAFF_ROLES] } } },
      },
    },
    select: { approvedAt: true },
  });
  return profile?.approvedAt ?? null;
}
