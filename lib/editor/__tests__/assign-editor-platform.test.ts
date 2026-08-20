/**
 * lib/editor/__tests__/assign-editor-platform.test.ts
 *
 * assignEditorToStudent — the Ripple PLATFORM-org auto-attach path.
 *
 * When the acting org is the platform org, an Ultra creator who has no org (or
 * is already on the platform org) is auto-attached to it AS PART of the editor
 * link — Ultra creators belong to Ripple, so requiring a separate pre-attach
 * step would make the assignment fail for exactly the creators this org serves.
 * A NON-platform org keeps the strict "must already be a member" rule.
 *
 * isPlatformOrgId is REAL here (only @/lib/prisma is mocked): the mocked
 * user.findUnique answers BOTH the platform-flag probe (select.isPlatformOrg)
 * and the student lookup (select.plan/brandId) by args.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const btmFindFirst = vi.hoisted(() => vi.fn());
const bmFindFirst = vi.hoisted(() => vi.fn());
const userFindUnique = vi.hoisted(() => vi.fn());
const editorAssignmentUpsert = vi.hoisted(() => vi.fn()); // NORMAL (non-tx) path
const txMembershipUpsert = vi.hoisted(() => vi.fn());
const txUserUpdate = vi.hoisted(() => vi.fn());
const txEditorUpsert = vi.hoisted(() => vi.fn());
const transactionMock = vi.hoisted(() => vi.fn());
// Multi-seat exclusivity (lib/editor/exclusivity.ts) reads the editor's seats at
// the ASSIGN door; `editorAssignmentFindUnique` is the "does this link already
// exist?" probe that keeps in-flight assignments re-assertable after a flip.
const editorAssignmentFindUnique = vi.hoisted(() => vi.fn());
const btmFindMany = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandTeamMember: {
      findFirst: (...a: unknown[]) => btmFindFirst(...a),
      findMany: (...a: unknown[]) => btmFindMany(...a),
    },
    brandMembership: { findFirst: (...a: unknown[]) => bmFindFirst(...a) },
    user: { findUnique: (...a: unknown[]) => userFindUnique(...a) },
    editorAssignment: {
      findUnique: (...a: unknown[]) => editorAssignmentFindUnique(...a),
      upsert: (...a: unknown[]) => editorAssignmentUpsert(...a),
    },
    $transaction: (...a: unknown[]) => transactionMock(...a),
  },
}));

import { assignEditorToStudent } from "../assignments";

/** The fake tx client the auto-attach path runs inside. */
const tx = {
  brandMembership: { upsert: (...a: unknown[]) => txMembershipUpsert(...a) },
  user: { update: (...a: unknown[]) => txUserUpdate(...a) },
  editorAssignment: { upsert: (...a: unknown[]) => txEditorUpsert(...a) },
};

/** Route user.findUnique by its select: the flag probe vs. the student lookup. */
function wire(opts: {
  actingIsPlatform: boolean;
  student: { plan: string; brandId: string | null } | null;
}) {
  userFindUnique.mockImplementation(
    async (args: { select?: { isPlatformOrg?: boolean } }) => {
      if (args.select?.isPlatformOrg) {
        return { isPlatformOrg: opts.actingIsPlatform };
      }
      return opts.student;
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  transactionMock.mockImplementation(
    async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
  );
  txMembershipUpsert.mockResolvedValue({ id: "mem-1" });
  txUserUpdate.mockResolvedValue({ id: "creator-1" });
  txEditorUpsert.mockResolvedValue({ id: "assign-1" });
  editorAssignmentUpsert.mockResolvedValue({ id: "assign-normal" });
  // Default: the editor IS a staff seat.
  btmFindFirst.mockResolvedValue({ id: "editor-seat" });
  // Default: no exclusive org seat -> the open behaviour every org has today.
  // Exclusivity itself is covered by lib/editor/__tests__/exclusivity.test.ts.
  btmFindMany.mockResolvedValue([]);
  editorAssignmentFindUnique.mockResolvedValue(null);
});

describe("assignEditorToStudent — platform auto-attach", () => {
  it("editor is NOT a staff seat → invalid-editor (before any student logic)", async () => {
    btmFindFirst.mockResolvedValue(null);
    bmFindFirst.mockResolvedValue(null);
    const result = await assignEditorToStudent("platform-1", "ghost", "creator-1");
    expect(result).toEqual({ status: "invalid-editor" });
    expect(transactionMock).not.toHaveBeenCalled();
    expect(editorAssignmentUpsert).not.toHaveBeenCalled();
  });

  it("student ALREADY a member → normal (non-tx) upsert, NO auto-attach", async () => {
    bmFindFirst.mockResolvedValue({ id: "membership-1" });
    const result = await assignEditorToStudent("platform-1", "ed-1", "creator-1");
    expect(result).toEqual({ status: "ok", id: "assign-normal" });
    expect(editorAssignmentUpsert).toHaveBeenCalledWith({
      where: {
        editorUserId_creatorUserId: { editorUserId: "ed-1", creatorUserId: "creator-1" },
      },
      create: { brandId: "platform-1", editorUserId: "ed-1", creatorUserId: "creator-1" },
      update: {},
      select: { id: true },
    });
    expect(transactionMock).not.toHaveBeenCalled();
    expect(txMembershipUpsert).not.toHaveBeenCalled();
    expect(userFindUnique).not.toHaveBeenCalled();
  });

  it("(16) platform + ULTRA student with NO membership → AUTO-ATTACH (membership + brandId) and link, in ONE tx", async () => {
    bmFindFirst.mockResolvedValue(null);
    wire({ actingIsPlatform: true, student: { plan: "ULTRA", brandId: null } });

    const result = await assignEditorToStudent("platform-1", "ed-1", "creator-1");
    expect(result).toEqual({ status: "ok", id: "assign-1" });
    expect(txMembershipUpsert).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: "platform-1", creatorId: "creator-1" } },
      create: { brandId: "platform-1", creatorId: "creator-1" },
      update: {},
    });
    expect(txUserUpdate).toHaveBeenCalledWith({
      where: { id: "creator-1" },
      data: { brandId: "platform-1" },
    });
    expect(txEditorUpsert).toHaveBeenCalledTimes(1);
    // The normal (non-tx) path was NOT used.
    expect(editorAssignmentUpsert).not.toHaveBeenCalled();
  });

  it("(16b) platform + ULTRA student already on platform but NO membership (drift) → membership HEALED, brandId UNTOUCHED", async () => {
    bmFindFirst.mockResolvedValue(null);
    wire({ actingIsPlatform: true, student: { plan: "ULTRA", brandId: "platform-1" } });

    const result = await assignEditorToStudent("platform-1", "ed-1", "creator-1");
    expect(result).toEqual({ status: "ok", id: "assign-1" });
    expect(txMembershipUpsert).toHaveBeenCalledTimes(1);
    expect(txUserUpdate).not.toHaveBeenCalled(); // already platform → never overwrite
    expect(txEditorUpsert).toHaveBeenCalledTimes(1);
  });

  it("(17) platform + NON-ULTRA student with no membership → invalid-student, NO writes", async () => {
    bmFindFirst.mockResolvedValue(null);
    wire({ actingIsPlatform: true, student: { plan: "MAX", brandId: null } });

    const result = await assignEditorToStudent("platform-1", "ed-1", "creator-1");
    expect(result).toEqual({ status: "invalid-student" });
    expect(transactionMock).not.toHaveBeenCalled();
    expect(txMembershipUpsert).not.toHaveBeenCalled();
    expect(txUserUpdate).not.toHaveBeenCalled();
    expect(editorAssignmentUpsert).not.toHaveBeenCalled();
  });

  it("(17b) platform + ULTRA student committed to a DIFFERENT org → invalid-student (never steal), NO writes", async () => {
    bmFindFirst.mockResolvedValue(null);
    wire({ actingIsPlatform: true, student: { plan: "ULTRA", brandId: "other-org" } });

    const result = await assignEditorToStudent("platform-1", "ed-1", "creator-1");
    expect(result).toEqual({ status: "invalid-student" });
    expect(transactionMock).not.toHaveBeenCalled();
    expect(txMembershipUpsert).not.toHaveBeenCalled();
  });

  it("(17c) platform + student row MISSING entirely → invalid-student, NO writes", async () => {
    bmFindFirst.mockResolvedValue(null);
    wire({ actingIsPlatform: true, student: null });

    const result = await assignEditorToStudent("platform-1", "ed-1", "creator-1");
    expect(result).toEqual({ status: "invalid-student" });
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it("(18) NON-platform (brand-org) head-editor + student with no membership → invalid-student unchanged, NO writes", async () => {
    bmFindFirst.mockResolvedValue(null);
    wire({ actingIsPlatform: false, student: { plan: "ULTRA", brandId: null } });

    const result = await assignEditorToStudent("brand-x", "ed-1", "creator-1");
    expect(result).toEqual({ status: "invalid-student" });
    // Non-platform short-circuits BEFORE the student lookup or any write.
    expect(transactionMock).not.toHaveBeenCalled();
    expect(txMembershipUpsert).not.toHaveBeenCalled();
    expect(editorAssignmentUpsert).not.toHaveBeenCalled();
  });
});
