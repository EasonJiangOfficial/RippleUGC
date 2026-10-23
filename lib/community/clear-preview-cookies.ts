import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { IMPERSONATION_COOKIE, verifyImpersonationToken } from "@/lib/community/cookie";
import { PREVIEW_ROLE_COOKIE, verifyPreviewRoleToken } from "@/lib/org/preview-role-cookie";
import { STUDENT_VIEW_COOKIE, verifyStudentViewToken } from "@/lib/community/student-view-cookie";

export const READ_ONLY_PREVIEW_COOKIES = [IMPERSONATION_COOKIE, PREVIEW_ROLE_COOKIE, STUDENT_VIEW_COOKIE] as const;

/** Revoke only signed rows owned by the actual session, never the acted-as user.
 * Clearing browser cookies remains possible without a session or available DB.
 */
export async function revokeOwnPreviewAudits(raw: Record<string, string | undefined>): Promise<void> {
  const [member, role, student] = await Promise.all([
    verifyImpersonationToken(raw[IMPERSONATION_COOKIE]),
    verifyPreviewRoleToken(raw[PREVIEW_ROLE_COOKIE]),
    verifyStudentViewToken(raw[STUDENT_VIEW_COOKIE]),
  ]);
  if (!member && !role && !student) return;
  const session = await getServerSession(authOptions);
  const actorId = (session?.user as { id?: unknown } | undefined)?.id;
  if (typeof actorId !== "string" || !actorId) return;
  const endedAt = new Date();
  const updates: Promise<unknown>[] = [];
  if (member && member.leaderId === actorId) {
    updates.push(prisma.impersonationSession.updateMany({
      where: { id: member.sessionId, leaderId: actorId, creatorId: member.creatorId, endedAt: null }, data: { endedAt },
    }));
  }
  if (student && student.viewerUserId === actorId) {
    updates.push(prisma.communityStudentViewSession.updateMany({
      where: { id: student.previewId, viewerUserId: actorId, communityId: student.communityId, endedAt: null }, data: { endedAt },
    }));
  }
  if (role) {
    // Ownership is part of the write predicate, not a stale pre-read. A role
    // preview caps the session's effective role, so use actual org ownership.
    updates.push(prisma.previewRoleSession.updateMany({
      where: {
        id: role.previewId, orgId: role.orgId, targetUserId: role.targetUserId, role: role.role, endedAt: null,
        org: { OR: [{ id: actorId }, { brandTeam: { some: { userId: actorId, role: "OWNER" } } }] },
      }, data: { endedAt },
    }));
  }
  await Promise.allSettled(updates);
}
