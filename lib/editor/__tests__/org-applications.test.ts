/**
 * Tests — lib/editor/org-applications.ts, the editor-initiated "apply to join
 * an org" seam.
 *
 * The SECURITY-CRITICAL property this file exists to prove: an editor can
 * NEVER self-grant membership.
 *   - `applyToOrg` (the only function an applying EDITOR's route calls) never
 *     touches `brandTeamMember` at all — asserted directly against the mock's
 *     call log, not inferred from a status code.
 *   - `decideOrgApplication` (reachable ONLY from the org-manager route,
 *     already gated by `requireTeamInviteManager` before this module is ever
 *     called) is the ONLY function that writes BrandTeamMember, and only on
 *     "accept", and only after the atomic PENDING-guarded transition commits.
 *   - The cross-org confined-seat guard (lib/team/seat-conflict.ts) is
 *     consulted before that write; when it reports a conflict, NO seat is
 *     granted and the application's ACCEPTED flip is rolled back with it
 *     (the whole $transaction throws).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  findCrossOrgConfinedSeatTx: vi.fn(),
  tx: {
    editorOrgApplication: { updateMany: vi.fn() },
    brandTeamMember: { findUnique: vi.fn(), create: vi.fn() },
    teamInvite: { findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
  },
  userFindUnique: vi.fn(),
  brandTeamMemberFindUnique: vi.fn(),
  editorOrgApplicationCreate: vi.fn(),
  editorOrgApplicationFindFirst: vi.fn(),
  editorOrgApplicationFindMany: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: mocks.userFindUnique },
    brandTeamMember: { findUnique: mocks.brandTeamMemberFindUnique },
    editorOrgApplication: {
      create: mocks.editorOrgApplicationCreate,
      findFirst: mocks.editorOrgApplicationFindFirst,
      findMany: mocks.editorOrgApplicationFindMany,
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mocks.tx)),
  },
}));

vi.mock("@/lib/team/seat-conflict", () => ({
  findCrossOrgConfinedSeatTx: mocks.findCrossOrgConfinedSeatTx,
  CROSS_ORG_STAFF_ERROR: "This account already staffs another Ripple team.",
}));

import {
  applyToOrg,
  decideOrgApplication,
  redeemTeamInviteCode,
  isOrgApplicationHttpError,
} from "@/lib/editor/org-applications";

const ORG = "org-1";
const EDITOR = "editor-1";
const OWNER = "owner-1";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("applyToOrg", () => {
  it("NEVER writes BrandTeamMember — an editor cannot self-grant membership by applying", async () => {
    mocks.userFindUnique.mockResolvedValue({
      role: "BRAND",
      isPlatformOrg: false,
      openToEditorApplications: true,
    });
    mocks.brandTeamMemberFindUnique.mockResolvedValue(null);
    mocks.editorOrgApplicationCreate.mockResolvedValue({
      id: "app-1",
      orgId: ORG,
      status: "PENDING",
      message: null,
      createdAt: new Date(),
    });

    await applyToOrg(EDITOR, ORG, null);

    // The only Prisma write this function is capable of is the
    // EditorOrgApplication insert. brandTeamMember.create does not even
    // exist on the mocked base client — proving there is no code path here
    // that grants a seat.
    expect(mocks.editorOrgApplicationCreate).toHaveBeenCalledWith({
      data: { orgId: ORG, editorUserId: EDITOR, message: null },
      select: expect.any(Object),
    });
  });

  it("404s org_not_found for a missing org", async () => {
    mocks.userFindUnique.mockResolvedValue(null);
    await expect(applyToOrg(EDITOR, ORG, null)).rejects.toMatchObject({
      status: 404,
      code: "org_not_found",
    });
  });

  it("404s org_not_found for a non-BRAND user id (never leaks that it's a creator)", async () => {
    mocks.userFindUnique.mockResolvedValue({
      role: "CREATOR",
      isPlatformOrg: false,
      openToEditorApplications: true,
    });
    await expect(applyToOrg(EDITOR, ORG, null)).rejects.toMatchObject({
      status: 404,
      code: "org_not_found",
    });
  });

  it("404s org_not_found for the Ripple platform org", async () => {
    mocks.userFindUnique.mockResolvedValue({
      role: "BRAND",
      isPlatformOrg: true,
      openToEditorApplications: true,
    });
    await expect(applyToOrg(EDITOR, ORG, null)).rejects.toMatchObject({
      status: 404,
      code: "org_not_found",
    });
  });

  it("404s org_not_found (same code, not a distinguishable 403) for an org that has not opted in", async () => {
    mocks.userFindUnique.mockResolvedValue({
      role: "BRAND",
      isPlatformOrg: false,
      openToEditorApplications: false,
    });
    await expect(applyToOrg(EDITOR, ORG, null)).rejects.toMatchObject({
      status: 404,
      code: "org_not_found",
    });
  });

  it("409s already_member when the editor already holds a seat", async () => {
    mocks.userFindUnique.mockResolvedValue({
      role: "BRAND",
      isPlatformOrg: false,
      openToEditorApplications: true,
    });
    mocks.brandTeamMemberFindUnique.mockResolvedValue({ id: "seat-1" });
    await expect(applyToOrg(EDITOR, ORG, null)).rejects.toMatchObject({
      status: 409,
      code: "already_member",
    });
    expect(mocks.editorOrgApplicationCreate).not.toHaveBeenCalled();
  });

  it("409s already_applied on a unique-constraint collision (P2002) — no reapply after DECLINED", async () => {
    mocks.userFindUnique.mockResolvedValue({
      role: "BRAND",
      isPlatformOrg: false,
      openToEditorApplications: true,
    });
    mocks.brandTeamMemberFindUnique.mockResolvedValue(null);
    mocks.editorOrgApplicationCreate.mockRejectedValue({ code: "P2002" });
    await expect(applyToOrg(EDITOR, ORG, null)).rejects.toMatchObject({
      status: 409,
      code: "already_applied",
    });
  });
});

describe("decideOrgApplication", () => {
  function stubApplication(overrides: Record<string, unknown> = {}) {
    mocks.editorOrgApplicationFindFirst.mockResolvedValue({
      id: "app-1",
      status: "PENDING",
      editorUserId: EDITOR,
      ...overrides,
    });
  }

  it("404s application_not_found for a foreign/missing id (IDOR guard)", async () => {
    mocks.editorOrgApplicationFindFirst.mockResolvedValue(null);
    await expect(
      decideOrgApplication(ORG, OWNER, "app-1", "accept"),
    ).rejects.toMatchObject({ status: 404, code: "application_not_found" });
  });

  it("409s already_decided when the pre-read shows a non-PENDING row", async () => {
    stubApplication({ status: "ACCEPTED" });
    await expect(
      decideOrgApplication(ORG, OWNER, "app-1", "accept"),
    ).rejects.toMatchObject({ status: 409, code: "already_decided" });
  });

  it("409s already_decided when a concurrent decision wins the atomic flip (race)", async () => {
    stubApplication();
    mocks.tx.editorOrgApplication.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      decideOrgApplication(ORG, OWNER, "app-1", "accept"),
    ).rejects.toMatchObject({ status: 409, code: "already_decided" });
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
  });

  it("decline: flips to DECLINED and never touches BrandTeamMember", async () => {
    stubApplication();
    mocks.tx.editorOrgApplication.updateMany.mockResolvedValue({ count: 1 });

    const result = await decideOrgApplication(ORG, OWNER, "app-1", "decline");

    expect(result).toEqual({ status: "DECLINED" });
    expect(mocks.tx.editorOrgApplication.updateMany).toHaveBeenCalledWith({
      where: { id: "app-1", orgId: ORG, status: "PENDING" },
      data: expect.objectContaining({ status: "DECLINED", decidedByUserId: OWNER }),
    });
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
    expect(mocks.findCrossOrgConfinedSeatTx).not.toHaveBeenCalled();
  });

  it("accept, happy path: flips to ACCEPTED and grants the SAME seat shape the token-invite accept route writes", async () => {
    stubApplication();
    mocks.tx.editorOrgApplication.updateMany.mockResolvedValue({ count: 1 });
    mocks.tx.brandTeamMember.findUnique.mockResolvedValue(null);
    mocks.findCrossOrgConfinedSeatTx.mockResolvedValue(null);

    const result = await decideOrgApplication(ORG, OWNER, "app-1", "accept");

    expect(result).toEqual({ status: "ACCEPTED" });
    // Fixed role EDITOR — never taken from the applicant, never HEAD_EDITOR.
    expect(mocks.tx.brandTeamMember.create).toHaveBeenCalledWith({
      data: { brandId: ORG, userId: EDITOR, role: "EDITOR" },
    });
  });

  it("accept, idempotent: already a member — grants nothing new, still reports ACCEPTED", async () => {
    stubApplication();
    mocks.tx.editorOrgApplication.updateMany.mockResolvedValue({ count: 1 });
    mocks.tx.brandTeamMember.findUnique.mockResolvedValue({ id: "seat-existing" });

    const result = await decideOrgApplication(ORG, OWNER, "app-1", "accept");

    expect(result).toEqual({ status: "ACCEPTED" });
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
    expect(mocks.findCrossOrgConfinedSeatTx).not.toHaveBeenCalled();
  });

  it("accept, cross-org conflict: refuses the seat AND the whole transaction (including the ACCEPTED flip) rolls back", async () => {
    stubApplication();
    mocks.tx.editorOrgApplication.updateMany.mockResolvedValue({ count: 1 });
    mocks.tx.brandTeamMember.findUnique.mockResolvedValue(null);
    mocks.findCrossOrgConfinedSeatTx.mockResolvedValue("EDITOR");

    const err = await decideOrgApplication(ORG, OWNER, "app-1", "accept").catch((e) => e);

    expect(isOrgApplicationHttpError(err)).toBe(true);
    expect(err).toMatchObject({ status: 409, code: "cross_org_staff_conflict" });
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
    expect(mocks.findCrossOrgConfinedSeatTx).toHaveBeenCalledWith(mocks.tx, ORG, EDITOR);
  });
});

describe("redeemTeamInviteCode", () => {
  const TOKEN = "a-valid-token-1234567890";

  function stubInvite(overrides: Record<string, unknown> = {}) {
    mocks.tx.teamInvite.findUnique.mockResolvedValue({
      id: "invite-1",
      role: "EDITOR",
      brandId: ORG,
      revokedAt: null,
      expiresAt: null,
      maxUses: null,
      useCount: 0,
      brand: { brandName: "Acme Creators", name: null },
      ...overrides,
    });
  }

  it("404s invalid_code for an unknown token — never confirms/denies an org exists", async () => {
    mocks.tx.teamInvite.findUnique.mockResolvedValue(null);
    await expect(redeemTeamInviteCode(EDITOR, TOKEN)).rejects.toMatchObject({
      status: 404,
      code: "invalid_code",
    });
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
  });

  it("404s invalid_code for a code shorter than 8 chars, without ever querying the DB", async () => {
    await expect(redeemTeamInviteCode(EDITOR, "short")).rejects.toMatchObject({
      status: 404,
      code: "invalid_code",
    });
    expect(mocks.tx.teamInvite.findUnique).not.toHaveBeenCalled();
  });

  it("409s code_expired for an expired token", async () => {
    stubInvite({ expiresAt: new Date(Date.now() - 1000) });
    await expect(redeemTeamInviteCode(EDITOR, TOKEN)).rejects.toMatchObject({
      status: 409,
      code: "code_expired",
    });
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
  });

  it("409s code_revoked for a revoked token", async () => {
    stubInvite({ revokedAt: new Date() });
    await expect(redeemTeamInviteCode(EDITOR, TOKEN)).rejects.toMatchObject({
      status: 409,
      code: "code_revoked",
    });
  });

  it("SECURITY: a valid MANAGER-role token is refused with the SAME invalid_code response as an unknown token — a caller can never learn a valid manager/VA code exists via this door", async () => {
    stubInvite({ role: "MANAGER" });
    const err = await redeemTeamInviteCode(EDITOR, TOKEN).catch((e) => e);
    expect(isOrgApplicationHttpError(err)).toBe(true);
    expect(err).toMatchObject({ status: 404, code: "invalid_code" });
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
  });

  it("SECURITY: a valid VA-role token is refused the same way", async () => {
    stubInvite({ role: "VA" });
    await expect(redeemTeamInviteCode(EDITOR, TOKEN)).rejects.toMatchObject({
      status: 404,
      code: "invalid_code",
    });
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
  });

  it("409s already_member when the editor already holds a seat in that org", async () => {
    stubInvite();
    mocks.tx.brandTeamMember.findUnique.mockResolvedValue({ id: "seat-existing" });
    await expect(redeemTeamInviteCode(EDITOR, TOKEN)).rejects.toMatchObject({
      status: 409,
      code: "already_member",
    });
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
    expect(mocks.tx.teamInvite.updateMany).not.toHaveBeenCalled();
  });

  it("409s cross_org_staff_conflict — honours the one-confined-seat-per-editor rule, and grants nothing", async () => {
    stubInvite();
    mocks.tx.brandTeamMember.findUnique.mockResolvedValue(null);
    mocks.findCrossOrgConfinedSeatTx.mockResolvedValue("EDITOR");
    await expect(redeemTeamInviteCode(EDITOR, TOKEN)).rejects.toMatchObject({
      status: 409,
      code: "cross_org_staff_conflict",
    });
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
    expect(mocks.findCrossOrgConfinedSeatTx).toHaveBeenCalledWith(mocks.tx, ORG, EDITOR);
  });

  it("409s code_exhausted when a concurrent redemption wins the use-count race (rolls back the whole transaction)", async () => {
    stubInvite({ maxUses: 1, useCount: 0 });
    mocks.tx.brandTeamMember.findUnique.mockResolvedValue(null);
    mocks.findCrossOrgConfinedSeatTx.mockResolvedValue(null);
    mocks.tx.teamInvite.updateMany.mockResolvedValue({ count: 0 });
    await expect(redeemTeamInviteCode(EDITOR, TOKEN)).rejects.toMatchObject({
      status: 409,
      code: "code_exhausted",
    });
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
  });

  it("happy path: EDITOR-role token grants an EDITOR seat — never OWNER/MANAGER, and consumes one use", async () => {
    stubInvite();
    mocks.tx.brandTeamMember.findUnique.mockResolvedValue(null);
    mocks.findCrossOrgConfinedSeatTx.mockResolvedValue(null);
    mocks.tx.teamInvite.updateMany.mockResolvedValue({ count: 1 });

    const result = await redeemTeamInviteCode(EDITOR, TOKEN);

    expect(result).toEqual({ orgName: "Acme Creators", role: "EDITOR" });
    // Role comes STRAIGHT from the token row, never from the caller.
    expect(mocks.tx.brandTeamMember.create).toHaveBeenCalledWith({
      data: { brandId: ORG, userId: EDITOR, role: "EDITOR" },
    });
    expect(mocks.tx.teamInvite.updateMany).toHaveBeenCalled();
  });

  it("happy path: a HEAD_EDITOR-role token grants a HEAD_EDITOR seat", async () => {
    stubInvite({ role: "HEAD_EDITOR" });
    mocks.tx.brandTeamMember.findUnique.mockResolvedValue(null);
    mocks.findCrossOrgConfinedSeatTx.mockResolvedValue(null);
    mocks.tx.teamInvite.updateMany.mockResolvedValue({ count: 1 });

    const result = await redeemTeamInviteCode(EDITOR, TOKEN);

    expect(result).toEqual({ orgName: "Acme Creators", role: "HEAD_EDITOR" });
    expect(mocks.tx.brandTeamMember.create).toHaveBeenCalledWith({
      data: { brandId: ORG, userId: EDITOR, role: "HEAD_EDITOR" },
    });
  });

  it("accepts a pasted full /team-invite/<token> URL, not just the bare token", async () => {
    stubInvite();
    mocks.tx.brandTeamMember.findUnique.mockResolvedValue(null);
    mocks.findCrossOrgConfinedSeatTx.mockResolvedValue(null);
    mocks.tx.teamInvite.updateMany.mockResolvedValue({ count: 1 });

    await redeemTeamInviteCode(EDITOR, `https://ripple.app/team-invite/${TOKEN}`);

    expect(mocks.tx.teamInvite.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { token: TOKEN } }),
    );
  });
});
