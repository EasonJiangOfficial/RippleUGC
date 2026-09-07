import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ session: vi.fn(), member: vi.fn(), role: vi.fn(), student: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession: mocks.session }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  impersonationSession: { updateMany: mocks.member }, previewRoleSession: { updateMany: mocks.role }, communityStudentViewSession: { updateMany: mocks.student },
} }));
import { revokeOwnPreviewAudits } from "@/lib/community/clear-preview-cookies";
import { signImpersonationToken } from "@/lib/community/cookie";
import { signPreviewRoleToken } from "@/lib/org/preview-role-cookie";
import { signStudentViewToken } from "@/lib/community/student-view-cookie";
async function tokens(owner = "owner-1") {
 return {
  rc_impersonate: await signImpersonationToken({ sessionId: "member-preview", leaderId: owner, creatorId: "creator-1" }),
  rc_preview_role: await signPreviewRoleToken({ previewId: "role-preview", orgId: owner, orgKind: "brand", role: "EDITOR", targetUserId: "editor-1" }),
  rc_student_view: await signStudentViewToken({ previewId: "student-preview", communityId: "community-1", viewerUserId: owner, relation: "OWNER" }),
 };
}
beforeEach(() => {
 vi.stubEnv("NEXTAUTH_SECRET", "preview-recovery-test-secret-not-production");
 vi.clearAllMocks(); mocks.session.mockResolvedValue({ user: { id: "owner-1" } });
 mocks.member.mockResolvedValue({ count: 1 }); mocks.role.mockResolvedValue({ count: 1 }); mocks.student.mockResolvedValue({ count: 1 });
});
afterEach(() => vi.unstubAllEnvs());
describe("preview audit revocation", () => {
 it("does no DB or session lookup for malformed/tampered cookies", async () => {
  const signed = await tokens();
  await revokeOwnPreviewAudits({ rc_impersonate: "junk", rc_preview_role: signed.rc_preview_role + "tampered", rc_student_view: "broken" });
  expect(mocks.session).not.toHaveBeenCalled(); expect(mocks.member).not.toHaveBeenCalled(); expect(mocks.role).not.toHaveBeenCalled(); expect(mocks.student).not.toHaveBeenCalled();
 });
 it("does not revoke signed cookies without an authenticated owner", async () => {
  mocks.session.mockResolvedValue(null); await revokeOwnPreviewAudits(await tokens());
  expect(mocks.member).not.toHaveBeenCalled(); expect(mocks.role).not.toHaveBeenCalled(); expect(mocks.student).not.toHaveBeenCalled();
 });
 it("binds every write to the exact signed identity and current owner", async () => {
  await revokeOwnPreviewAudits(await tokens());
  expect(mocks.member).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "member-preview", leaderId: "owner-1", creatorId: "creator-1", endedAt: null } }));
  expect(mocks.student).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "student-preview", viewerUserId: "owner-1", communityId: "community-1", endedAt: null } }));
  expect(mocks.role).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "role-preview", orgId: "owner-1", targetUserId: "editor-1", role: "EDITOR", endedAt: null, org: { OR: [{ id: "owner-1" }, { brandTeam: { some: { userId: "owner-1", role: "OWNER" } } }] } } }));
 });
 it("cannot close another owner's member/student rows; role ownership stays in the atomic predicate", async () => {
  await revokeOwnPreviewAudits(await tokens("other-owner"));
  expect(mocks.member).not.toHaveBeenCalled(); expect(mocks.student).not.toHaveBeenCalled();
  const where = mocks.role.mock.calls[0][0].where;
  expect(where.orgId).toBe("other-owner"); expect(where.org.OR[0].id).toBe("owner-1");
  expect(where.org.OR[1].brandTeam.some).toEqual({ userId: "owner-1", role: "OWNER" });
 });
 it("keeps sibling audit revocations running after one DB failure", async () => {
  mocks.member.mockRejectedValue(new Error("unavailable")); await expect(revokeOwnPreviewAudits(await tokens())).resolves.toBeUndefined();
  expect(mocks.role).toHaveBeenCalledTimes(1); expect(mocks.student).toHaveBeenCalledTimes(1);
 });
});
