import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { MANAGED_CREATOR_WHERE } from "@/lib/va/managed-creator";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

const userFindFirstMock = vi.hoisted(() => vi.fn());
const userFindUniqueMock = vi.hoisted(() => vi.fn());
const userFindManyMock = vi.hoisted(() => vi.fn());
const brandTeamFindManyMock = vi.hoisted(() => vi.fn());
const editorAssignmentFindManyMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findFirst: (...a: unknown[]) => userFindFirstMock(...a),
      findUnique: (...a: unknown[]) => userFindUniqueMock(...a),
      findMany: (...a: unknown[]) => userFindManyMock(...a),
    },
    brandTeamMember: {
      findMany: (...a: unknown[]) => brandTeamFindManyMock(...a),
    },
    editorAssignment: {
      findMany: (...a: unknown[]) => editorAssignmentFindManyMock(...a),
    },
  },
}));

// The route delegates the org-scoped assignment logic to the SHARED lib
// (its platform auto-attach is covered by that lib's own tests) — mock it at the
// unit boundary so this file pins ONLY the route's admin gate, roster gate,
// platform resolve, and result→status mapping.
const assignEditorToStudentMock = vi.hoisted(() => vi.fn());
const unassignEditorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/assignments", () => ({
  assignEditorToStudent: (...a: unknown[]) => assignEditorToStudentMock(...a),
  unassignEditor: (...a: unknown[]) => unassignEditorMock(...a),
}));

import { GET, POST, DELETE } from "../route";

// Spec Q17 deleted the ULTRA plan this used to carry. The assignable pool is
// the staff-fulfilment ROSTER (`managedByVa`), so the fixture is a rostered
// creator; see lib/va/managed-creator.ts.
const ROSTERED_CREATOR = { managedByVa: { id: "va-assignment-1" }, role: "CREATOR" };

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  userFindFirstMock.mockResolvedValue({ id: "platform-1" });
  userFindUniqueMock.mockResolvedValue(ROSTERED_CREATOR);
  userFindManyMock.mockResolvedValue([]);
  brandTeamFindManyMock.mockResolvedValue([]);
  editorAssignmentFindManyMock.mockResolvedValue([]);
  assignEditorToStudentMock.mockResolvedValue({ status: "ok", id: "ea-1" });
  unassignEditorMock.mockResolvedValue(undefined);
});

function postReq(body: unknown) {
  return new NextRequest("http://localhost/api/admin/ultra/editor-assignments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
function deleteReq(body: unknown) {
  return new NextRequest("http://localhost/api/admin/ultra/editor-assignments", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
function adminDenied() {
  requireAdminMock.mockResolvedValue({
    userId: null,
    error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  });
}

describe("GET /api/admin/ultra/editor-assignments", () => {
  it("403s a non-admin and reads NO data", async () => {
    adminDenied();
    const res = await GET();
    expect(res.status).toBe(403);
    expect(userFindManyMock).not.toHaveBeenCalled();
    expect(brandTeamFindManyMock).not.toHaveBeenCalled();
  });

  it("filters the creator pool to ROSTERED creators only (never a re-typed literal)", async () => {
    userFindManyMock.mockResolvedValue([
      { id: "c-1", name: "Cara", email: "cara@x.com" },
    ]);
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.creators).toEqual([
      { id: "c-1", name: "Cara", email: "cara@x.com" },
    ]);
    // Mutation smoke: breaking the plan filter fails HERE.
    expect(userFindManyMock).toHaveBeenCalledWith({
      where: { ...MANAGED_CREATOR_WHERE, role: "CREATOR" },
      select: { id: true, name: true, email: true },
      orderBy: { email: "asc" },
    });
  });

  it("returns platform-org editors + links; no platform org → empty editors/links but still the ROSTER pool", async () => {
    userFindFirstMock.mockResolvedValue(null); // no platform org yet
    userFindManyMock.mockResolvedValue([
      { id: "c-1", name: "Cara", email: "cara@x.com" },
    ]);
    const res = await GET();
    const body = await res.json();
    expect(body.editors).toEqual([]);
    expect(body.assignments).toEqual([]);
    // Rostered creators are org-independent — still returned so the picker works.
    expect(body.creators).toHaveLength(1);
    // No org → the org-scoped queries are skipped entirely.
    expect(brandTeamFindManyMock).not.toHaveBeenCalled();
    expect(editorAssignmentFindManyMock).not.toHaveBeenCalled();
  });

  it("maps editor seats to a flat shape", async () => {
    brandTeamFindManyMock.mockResolvedValue([
      { userId: "ed-1", role: "EDITOR", user: { name: "Ed", email: "ed@x.com" } },
    ]);
    editorAssignmentFindManyMock.mockResolvedValue([
      { id: "ea-1", editorUserId: "ed-1", creatorUserId: "c-1" },
    ]);
    const res = await GET();
    const body = await res.json();
    expect(body.editors).toEqual([
      { userId: "ed-1", role: "EDITOR", name: "Ed", email: "ed@x.com" },
    ]);
    expect(body.assignments).toEqual([
      { id: "ea-1", editorUserId: "ed-1", creatorUserId: "c-1" },
    ]);
  });
});

describe("POST /api/admin/ultra/editor-assignments", () => {
  it("403s a non-admin and never touches the DB or the assign lib", async () => {
    adminDenied();
    const res = await POST(postReq({ editorUserId: "ed-1", creatorUserId: "c-1" }));
    expect(res.status).toBe(403);
    expect(userFindUniqueMock).not.toHaveBeenCalled();
    expect(assignEditorToStudentMock).not.toHaveBeenCalled();
  });

  it("400s on invalid JSON", async () => {
    const req = new NextRequest(
      "http://localhost/api/admin/ultra/editor-assignments",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" },
    );
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Invalid JSON");
  });

  it("400s when a required field is missing", async () => {
    const res = await POST(postReq({ editorUserId: "ed-1" }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Invalid input");
    expect(assignEditorToStudentMock).not.toHaveBeenCalled();
  });

  it("409s when no platform org exists yet (no in-house staff)", async () => {
    userFindFirstMock.mockResolvedValue(null);
    const res = await POST(postReq({ editorUserId: "ed-1", creatorUserId: "c-1" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/no in-house org/i);
    expect(assignEditorToStudentMock).not.toHaveBeenCalled();
  });

  it("404s an UNROSTERED creator BEFORE calling the assign lib (B2 membership gate)", async () => {
    // A paying PRO creator who is not on the roster. Widening this gate to the
    // plan would make every PRO/MAX creator assignable to a staff editor seat.
    userFindUniqueMock.mockResolvedValue({ managedByVa: null, role: "CREATOR" });
    const res = await POST(postReq({ editorUserId: "ed-1", creatorUserId: "c-1" }));
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Managed creator not found");
    // Mutation smoke: removing the membership gate lets the lib run — fails HERE.
    expect(assignEditorToStudentMock).not.toHaveBeenCalled();
  });

  it("404s a missing creator", async () => {
    userFindUniqueMock.mockResolvedValue(null);
    const res = await POST(postReq({ editorUserId: "ed-1", creatorUserId: "ghost" }));
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Managed creator not found");
    expect(assignEditorToStudentMock).not.toHaveBeenCalled();
  });

  it("404s when the editor seat is not found (lib invalid-editor)", async () => {
    assignEditorToStudentMock.mockResolvedValue({ status: "invalid-editor" });
    const res = await POST(postReq({ editorUserId: "ghost", creatorUserId: "c-1" }));
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Editor not found");
  });

  it("409s a CROSS-ORG creator (lib invalid-student after the membership gate)", async () => {
    assignEditorToStudentMock.mockResolvedValue({ status: "invalid-student" });
    const res = await POST(postReq({ editorUserId: "ed-1", creatorUserId: "c-1" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/different organization/i);
  });

  it("assigns via the shared lib against the PLATFORM org and returns the link id", async () => {
    const res = await POST(postReq({ editorUserId: "ed-1", creatorUserId: "c-1" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, id: "ea-1" });
    expect(assignEditorToStudentMock).toHaveBeenCalledWith(
      "platform-1",
      "ed-1",
      "c-1",
    );
  });

  it("double-assign is idempotent — the shared upsert returns ok twice, never an error", async () => {
    const r1 = await POST(postReq({ editorUserId: "ed-1", creatorUserId: "c-1" }));
    const r2 = await POST(postReq({ editorUserId: "ed-1", creatorUserId: "c-1" }));
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(assignEditorToStudentMock).toHaveBeenCalledTimes(2);
  });
});

describe("DELETE /api/admin/ultra/editor-assignments", () => {
  it("403s a non-admin and never calls the unassign lib", async () => {
    adminDenied();
    const res = await DELETE(deleteReq({ editorUserId: "ed-1", creatorUserId: "c-1" }));
    expect(res.status).toBe(403);
    expect(unassignEditorMock).not.toHaveBeenCalled();
  });

  it("400s when a field is missing", async () => {
    const res = await DELETE(deleteReq({ editorUserId: "ed-1" }));
    expect(res.status).toBe(400);
    expect(unassignEditorMock).not.toHaveBeenCalled();
  });

  it("no platform org → idempotent 200 with no unassign call", async () => {
    userFindFirstMock.mockResolvedValue(null);
    const res = await DELETE(deleteReq({ editorUserId: "ed-1", creatorUserId: "c-1" }));
    expect(res.status).toBe(200);
    expect(unassignEditorMock).not.toHaveBeenCalled();
  });

  it("unassigns against the platform org and is idempotent across repeats", async () => {
    const r1 = await DELETE(deleteReq({ editorUserId: "ed-1", creatorUserId: "c-1" }));
    const r2 = await DELETE(deleteReq({ editorUserId: "ed-1", creatorUserId: "c-1" }));
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(unassignEditorMock).toHaveBeenCalledWith("platform-1", "ed-1", "c-1");
    expect(unassignEditorMock).toHaveBeenCalledTimes(2);
  });
});
