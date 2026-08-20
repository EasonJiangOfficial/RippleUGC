/**
 * lib/editor/__tests__/assignments-many-to-many.test.ts
 *
 * The org-side EDITOR<->STUDENT link contract, for a NON-platform org (the
 * platform auto-attach path has its own suite, assign-editor-platform.test.ts).
 *
 * Pins three things the org assignment UI depends on:
 *   - the relation is genuinely MANY-TO-MANY in both directions (one editor may
 *     hold several students; one student may be held by several editors) — the
 *     upsert is keyed on the PAIR, not on either side alone;
 *   - assignment is idempotent (the upsert's empty `update`), so re-clicking
 *     Assign never churns the row or its createdAt ordering;
 *   - unassign is ORG-SCOPED and idempotent, so a guessed id from another org
 *     is a no-op rather than a cross-tenant delete (IDOR guard).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const btmFindFirst = vi.hoisted(() => vi.fn());
const bmFindFirst = vi.hoisted(() => vi.fn());
const userFindUnique = vi.hoisted(() => vi.fn());
const eaUpsert = vi.hoisted(() => vi.fn());
const eaDeleteMany = vi.hoisted(() => vi.fn());
// Multi-seat exclusivity (lib/editor/exclusivity.ts) reads the editor's seats at
// the ASSIGN door; `eaFindUnique` is the "does this link already exist?" probe
// that keeps in-flight assignments re-assertable after an exclusivity flip.
const eaFindUnique = vi.hoisted(() => vi.fn());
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
      findUnique: (...a: unknown[]) => eaFindUnique(...a),
      upsert: (...a: unknown[]) => eaUpsert(...a),
      deleteMany: (...a: unknown[]) => eaDeleteMany(...a),
    },
    $transaction: vi.fn(),
  },
}));

import { assignEditorToStudent, unassignEditor } from "../assignments";

const ORG = "org-1";
const OTHER_ORG = "org-2";

beforeEach(() => {
  vi.clearAllMocks();
  // A real (non-platform) brand org; both parties belong to it.
  btmFindFirst.mockResolvedValue({ id: "editor-seat" });
  bmFindFirst.mockResolvedValue({ id: "student-membership" });
  userFindUnique.mockResolvedValue({ isPlatformOrg: false });
  eaUpsert.mockImplementation(async () => ({ id: "assign-1" }));
  // No exclusive org seat -> the default, open behaviour (editors may work for
  // anyone on Ripple). Exclusivity itself is covered by exclusivity.test.ts.
  btmFindMany.mockResolvedValue([]);
  eaFindUnique.mockResolvedValue(null);
  eaDeleteMany.mockResolvedValue({ count: 1 });
});

describe("assignEditorToStudent — many-to-many, both directions", () => {
  it("keys the upsert on the (editor, creator) PAIR, stamped with the org", async () => {
    const result = await assignEditorToStudent(ORG, "editor-a", "student-x");

    expect(result).toEqual({ status: "ok", id: "assign-1" });
    const args = eaUpsert.mock.calls[0][0];
    expect(args.where).toEqual({
      editorUserId_creatorUserId: {
        editorUserId: "editor-a",
        creatorUserId: "student-x",
      },
    });
    expect(args.create).toEqual({
      brandId: ORG,
      editorUserId: "editor-a",
      creatorUserId: "student-x",
    });
  });

  it("ONE editor may hold MANY students (each pair its own row)", async () => {
    await assignEditorToStudent(ORG, "editor-a", "student-x");
    await assignEditorToStudent(ORG, "editor-a", "student-y");

    const keys = eaUpsert.mock.calls.map(
      (c) => c[0].where.editorUserId_creatorUserId,
    );
    expect(keys).toEqual([
      { editorUserId: "editor-a", creatorUserId: "student-x" },
      { editorUserId: "editor-a", creatorUserId: "student-y" },
    ]);
  });

  it("ONE student may be held by MANY editors (no single-editor constraint)", async () => {
    await assignEditorToStudent(ORG, "editor-a", "student-x");
    await assignEditorToStudent(ORG, "editor-b", "student-x");

    const keys = eaUpsert.mock.calls.map(
      (c) => c[0].where.editorUserId_creatorUserId,
    );
    expect(keys).toEqual([
      { editorUserId: "editor-a", creatorUserId: "student-x" },
      { editorUserId: "editor-b", creatorUserId: "student-x" },
    ]);
  });

  it("is IDEMPOTENT — a repeat assign updates nothing (empty update clause)", async () => {
    await assignEditorToStudent(ORG, "editor-a", "student-x");
    await assignEditorToStudent(ORG, "editor-a", "student-x");

    // An empty `update` is what makes the re-click a no-op: no createdAt churn,
    // so the editor's student ordering (createdAt asc in requireEditor) holds.
    expect(eaUpsert.mock.calls[0][0].update).toEqual({});
    expect(eaUpsert.mock.calls[1][0].update).toEqual({});
  });

  it("re-verifies BOTH sides belong to this org before writing", async () => {
    await assignEditorToStudent(ORG, "editor-a", "student-x");

    expect(btmFindFirst.mock.calls[0][0].where).toMatchObject({
      brandId: ORG,
      userId: "editor-a",
    });
    expect(bmFindFirst.mock.calls[0][0].where).toMatchObject({
      brandId: ORG,
      creatorId: "student-x",
    });
  });

  it("refuses an editor who is not a staff seat of THIS org — no write", async () => {
    btmFindFirst.mockResolvedValue(null);
    const result = await assignEditorToStudent(ORG, "outsider", "student-x");
    expect(result).toEqual({ status: "invalid-editor" });
    expect(eaUpsert).not.toHaveBeenCalled();
  });

  it("refuses a student who is not a member of THIS org — no write", async () => {
    bmFindFirst.mockResolvedValue(null);
    const result = await assignEditorToStudent(ORG, "editor-a", "stranger");
    expect(result).toEqual({ status: "invalid-student" });
    expect(eaUpsert).not.toHaveBeenCalled();
  });
});

describe("unassignEditor — org-scoped and idempotent", () => {
  it("deletes only the pair within THIS org", async () => {
    await unassignEditor(ORG, "editor-a", "student-x");
    expect(eaDeleteMany).toHaveBeenCalledWith({
      where: {
        brandId: ORG,
        editorUserId: "editor-a",
        creatorUserId: "student-x",
      },
    });
  });

  it("carries the brandId IDOR guard — another org's id never widens the delete", async () => {
    await unassignEditor(OTHER_ORG, "editor-a", "student-x");
    const where = eaDeleteMany.mock.calls[0][0].where;
    expect(where.brandId).toBe(OTHER_ORG);
    // The pair alone is never the whole filter — brandId is always present.
    expect(Object.keys(where).sort()).toEqual([
      "brandId",
      "creatorUserId",
      "editorUserId",
    ]);
  });

  it("is a no-op (never throws) when the pair is already gone", async () => {
    eaDeleteMany.mockResolvedValue({ count: 0 });
    await expect(
      unassignEditor(ORG, "editor-a", "student-x"),
    ).resolves.toBeUndefined();
  });

  it("swallows a transient DB error rather than 500-ing the unassign", async () => {
    eaDeleteMany.mockRejectedValue(new Error("db down"));
    await expect(
      unassignEditor(ORG, "editor-a", "student-x"),
    ).resolves.toBeUndefined();
  });
});
