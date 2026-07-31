/**
 * Leader-driven editor↔student assignment, shared by the brand
 * (`/api/brand/editor-assignments`) and community
 * (`/api/community/editor-assignments`) surfaces. The two routes differ only in
 * HOW they authorise (requireBrandSession vs requireCommunityLeader); the org
 * scoping + validation live here.
 *
 * Both parties MUST belong to the SAME org (`brandId`):
 *   - the editor is a BrandTeamMember with role EDITOR or HEAD_EDITOR;
 *   - the student is a BrandMembership creator of the org.
 * Every mutation re-verifies this so a guessed id can never cross orgs.
 */
import { prisma } from "@/lib/prisma";
import { EDITOR_STAFF_ROLES, EDITOR_TEAM_ROLE } from "@/lib/editor/session";
import { isPlatformOrgId } from "@/lib/platform-org";
import {
  MANAGED_CREATOR_SELECT,
  isVaManagedCreator,
} from "@/lib/va/managed-creator";

export interface OrgAccount {
  userId: string;
  name: string | null;
  email: string;
}

export interface OrgStudentAccount extends OrgAccount {
  preferredEditorUserId: string | null;
}

export interface OrgEditorAssignmentRow {
  id: string;
  editorUserId: string;
  creatorUserId: string;
}

export interface OrgEditorData {
  editors: OrgAccount[];
  students: OrgStudentAccount[];
  assignments: OrgEditorAssignmentRow[];
}

/** List the org's editors, students, and existing editor↔student links. */
export async function getOrgEditorData(brandId: string): Promise<OrgEditorData> {
  const [editorRows, studentRows, assignmentRows] = await Promise.all([
    prisma.brandTeamMember.findMany({
      where: { brandId, role: { in: [...EDITOR_STAFF_ROLES] } },
      select: {
        userId: true,
        user: { select: { name: true, email: true } },
      },
      orderBy: { invitedAt: "asc" },
    }),
    prisma.brandMembership.findMany({
      where: { brandId },
      select: {
        creatorId: true,
        preferredEditorUserId: true,
        creator: { select: { name: true, email: true } },
      },
      orderBy: { joinedAt: "asc" },
    }),
    prisma.editorAssignment.findMany({
      where: { brandId },
      select: { id: true, editorUserId: true, creatorUserId: true },
    }),
  ]);

  return {
    editors: editorRows.map((r) => ({
      userId: r.userId,
      name: r.user.name,
      email: r.user.email,
    })),
    students: studentRows.map((r) => ({
      userId: r.creatorId,
      name: r.creator.name,
      email: r.creator.email,
      preferredEditorUserId: r.preferredEditorUserId,
    })),
    assignments: assignmentRows,
  };
}

export type AssignEditorResult =
  | { status: "ok"; id: string }
  | { status: "invalid-editor" }
  | { status: "invalid-student" };

/**
 * Link an editor to a student within `brandId`. Validates both memberships in
 * the org before the (idempotent) upsert.
 */
export async function assignEditorToStudent(
  brandId: string,
  editorUserId: string,
  creatorUserId: string,
): Promise<AssignEditorResult> {
  const [editorMembership, studentMembership] = await Promise.all([
    prisma.brandTeamMember.findFirst({
      where: { brandId, userId: editorUserId, role: { in: [...EDITOR_STAFF_ROLES] } },
      select: { id: true },
    }),
    prisma.brandMembership.findFirst({
      where: { brandId, creatorId: creatorUserId },
      select: { id: true },
    }),
  ]);

  if (!editorMembership) return { status: "invalid-editor" };

  // A missing student membership is normally fatal (invalid-student). EXCEPTION:
  // when the acting org is the Ripple PLATFORM org, an Ultra creator who is
  // unattached (or already on the platform org) is AUTO-ATTACHED to it as part
  // of this assignment — Ultra creators belong to Ripple, so requiring a
  // separate pre-attach step would make the editor link fail for exactly the
  // creators this org exists to serve. Non-platform orgs keep the strict rule.
  if (!studentMembership) {
    const actingIsPlatform = await isPlatformOrgId(prisma, brandId);
    if (!actingIsPlatform) return { status: "invalid-student" };

    const student = await prisma.user.findUnique({
      where: { id: creatorUserId },
      select: { brandId: true, ...MANAGED_CREATOR_SELECT },
    });
    // Only a ROSTERED creator who is unattached OR already on this platform org
    // — never steal a creator committed to a different org. Membership, not plan
    // (spec Q17 deleted the ULTRA tier this used to test); assigning an editor is
    // staff-fulfilment work. See lib/va/managed-creator.ts.
    if (
      !student ||
      !isVaManagedCreator(student) ||
      (student.brandId !== null && student.brandId !== brandId)
    ) {
      return { status: "invalid-student" };
    }

    // Auto-attach + the assignment in ONE tx: a failure rolls back both, never
    // stranding a half-attached student. Stamp User.brandId only when null.
    const setStudentBrandId = student.brandId === null;
    const row = await prisma.$transaction(async (tx) => {
      await tx.brandMembership.upsert({
        where: { brandId_creatorId: { brandId, creatorId: creatorUserId } },
        create: { brandId, creatorId: creatorUserId },
        update: {},
      });
      if (setStudentBrandId) {
        await tx.user.update({
          where: { id: creatorUserId },
          data: { brandId },
        });
      }
      return tx.editorAssignment.upsert({
        where: { editorUserId_creatorUserId: { editorUserId, creatorUserId } },
        create: { brandId, editorUserId, creatorUserId },
        update: {},
        select: { id: true },
      });
    });
    return { status: "ok", id: row.id };
  }

  // Normal path — the student is already a member of the acting org. UNCHANGED.
  const row = await prisma.editorAssignment.upsert({
    where: {
      editorUserId_creatorUserId: { editorUserId, creatorUserId },
    },
    create: { brandId, editorUserId, creatorUserId },
    update: {},
    select: { id: true },
  });

  return { status: "ok", id: row.id };
}

/**
 * Remove the editor↔student link within this org (IDOR guard via brandId).
 * Idempotent — removing an already-gone / cross-org pair is a no-op.
 */
export async function unassignEditor(
  brandId: string,
  editorUserId: string,
  creatorUserId: string,
): Promise<void> {
  await prisma.editorAssignment
    .deleteMany({ where: { brandId, editorUserId, creatorUserId } })
    .catch(() => null);
}
