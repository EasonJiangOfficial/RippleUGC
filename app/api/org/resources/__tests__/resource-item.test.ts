/**
 * PATCH / DELETE /api/org/resources/[id].
 *
 * Contract pinned here:
 *  - an EMPTY patch is a 400, not a 200 that wrote nothing (fix 6);
 *  - sortOrder is bounded to int4 before Postgres sees it (fix 6);
 *  - deleting a resource that is attached to live lessons / roadmap steps is
 *    REFUSED with 409 + the real counts, and only proceeds on an explicit
 *    confirm flag (fix 2);
 *  - every lookup is scoped by brandId = the session org.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireOrgLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireOrgLeader: (...args: unknown[]) => mockRequireOrgLeader(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  orgResourceFolder: { findFirst: vi.fn() },
  orgResource: { findFirst: vi.fn(), update: vi.fn(), delete: vi.fn() },
  lessonOrgResource: { count: vi.fn() },
  roadmapStepOrgResource: { count: vi.fn() },
  // `deleteResource` now counts and deletes inside ONE transaction, behind a
  // `SELECT … FOR UPDATE` on the row, so the gate cannot be stepped over by a
  // concurrent attach (2026-07-30, review B3). Both delegates exist here purely
  // so the fake can execute that shape; the tenant-scope and gate assertions
  // below are unchanged.
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/org/nav-feature-guard", () => ({
  refuseHiddenNavFeature: vi.fn().mockResolvedValue(null),
}));

const mockStorage = vi.hoisted(() => ({
  createSignedDownloadUrl: vi.fn(),
  createSignedUploadUrl: vi.fn(),
  deleteStorageObject: vi.fn(),
  deleteStorageObjects: vi.fn(),
  headObject: vi.fn(),
  uploadBuffer: vi.fn(),
}));
vi.mock("@/lib/storage", () => mockStorage);

import { DELETE, PATCH } from "@/app/api/org/resources/[id]/route";

const ORG = "org-A";
const params = { params: Promise.resolve({ id: "r1" }) };

function freshParams() {
  return { params: Promise.resolve({ id: "r1" }) };
}

function stubLeader() {
  mockRequireOrgLeader.mockResolvedValue({
    userId: "u1",
    orgId: ORG,
    orgName: "Acme",
    orgType: "COMMUNITY",
    teamRole: "OWNER",
    roadmapEnabled: true,
    error: null,
  });
}

function patchReq(body: unknown) {
  return new NextRequest("http://localhost/api/org/resources/r1", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function deleteReq(qs = "") {
  return new NextRequest(`http://localhost/api/org/resources/r1${qs}`, {
    method: "DELETE",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  stubLeader();
  mockStorage.deleteStorageObjects.mockResolvedValue({ deleted: 0, errors: [] });
  mockPrisma.lessonOrgResource.count.mockResolvedValue(0);
  mockPrisma.roadmapStepOrgResource.count.mockResolvedValue(0);
  mockPrisma.$queryRaw.mockResolvedValue([]);
  // Interactive transaction: hand the callback the same asserting delegates.
  mockPrisma.$transaction.mockImplementation(
    async (fn: (tx: typeof mockPrisma) => Promise<unknown>) => fn(mockPrisma),
  );
  mockPrisma.orgResource.findFirst.mockResolvedValue({
    id: "r1",
    kind: "PDF",
    storagePath: "org-resources/org-A/r1/a.pdf",
  });
});

describe("PATCH /api/org/resources/[id]", () => {
  it("propagates the auth error and writes nothing", async () => {
    mockRequireOrgLeader.mockResolvedValue({
      userId: null,
      orgId: null,
      error: NextResponse.json({ error: "nope" }, { status: 403 }),
    });
    const res = await PATCH(patchReq({ title: "x" }), freshParams());
    expect(res.status).toBe(403);
    expect(mockPrisma.orgResource.update).not.toHaveBeenCalled();
  });

  // Fix 6 — this used to return 200 having written nothing.
  it("400s an empty patch", async () => {
    const res = await PATCH(patchReq({}), freshParams());
    expect(res.status).toBe(400);
    expect(mockPrisma.orgResource.update).not.toHaveBeenCalled();
  });

  // Fix 6 — Postgres int4 would have rejected this at write time.
  it("400s a sortOrder past the int4 ceiling", async () => {
    const res = await PATCH(patchReq({ sortOrder: 2147483648 }), freshParams());
    expect(res.status).toBe(400);
    expect(mockPrisma.orgResource.update).not.toHaveBeenCalled();
  });

  it("accepts a sortOrder at the int4 ceiling", async () => {
    mockPrisma.orgResource.update.mockResolvedValue({
      id: "r1",
      brandId: ORG,
      folderId: null,
      kind: "PDF",
      title: "t",
      url: null,
      storagePath: null,
      mimeType: null,
      sizeBytes: null,
      filename: null,
      sortOrder: 2147483647,
      createdById: "u1",
      createdAt: new Date(0),
      updatedAt: new Date(0),
    });
    const res = await PATCH(patchReq({ sortOrder: 2147483647 }), freshParams());
    expect(res.status).toBe(200);
  });

  it("404s a resource owned by another org, scoping the lookup by brandId", async () => {
    mockPrisma.orgResource.findFirst.mockResolvedValue(null);
    const res = await PATCH(patchReq({ title: "x" }), freshParams());
    expect(res.status).toBe(404);
    expect(mockPrisma.orgResource.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "r1", brandId: ORG } }),
    );
  });

  it("400s a url patch on a non-LINK resource", async () => {
    const res = await PATCH(
      patchReq({ url: "https://example.com" }),
      freshParams(),
    );
    expect(res.status).toBe(400);
  });
});

describe("DELETE /api/org/resources/[id] — attachment gate (fix 2)", () => {
  it("409s with the real attachment counts and destroys nothing", async () => {
    mockPrisma.lessonOrgResource.count.mockResolvedValue(3);
    mockPrisma.roadmapStepOrgResource.count.mockResolvedValue(1);

    const res = await DELETE(deleteReq(), freshParams());
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      attached: { lessons: 3, steps: 1, total: 4 },
    });
    expect(mockPrisma.orgResource.delete).not.toHaveBeenCalled();
    expect(mockStorage.deleteStorageObjects).not.toHaveBeenCalled();
  });

  it("proceeds when the leader explicitly confirms", async () => {
    mockPrisma.lessonOrgResource.count.mockResolvedValue(3);
    mockPrisma.roadmapStepOrgResource.count.mockResolvedValue(1);
    mockPrisma.orgResource.delete.mockResolvedValue({ id: "r1" });

    const res = await DELETE(deleteReq("?confirm=1"), freshParams());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      detached: { lessons: 3, steps: 1, total: 4 },
    });
    expect(mockPrisma.orgResource.delete).toHaveBeenCalledWith({
      where: { id: "r1" },
    });
  });

  it("deletes an unattached resource with no confirm flag", async () => {
    mockPrisma.orgResource.delete.mockResolvedValue({ id: "r1" });
    const res = await DELETE(deleteReq(), freshParams());
    expect(res.status).toBe(200);
    expect(mockStorage.deleteStorageObjects).toHaveBeenCalledWith([
      "org-resources/org-A/r1/a.pdf",
    ]);
  });

  it("404s another org's resource even WITH the confirm flag", async () => {
    mockPrisma.orgResource.findFirst.mockResolvedValue(null);
    const res = await DELETE(deleteReq("?confirm=1"), freshParams());
    expect(res.status).toBe(404);
    expect(mockPrisma.orgResource.delete).not.toHaveBeenCalled();
  });

  it("ignores a non-'1' confirm value (still gated)", async () => {
    mockPrisma.lessonOrgResource.count.mockResolvedValue(1);
    const res = await DELETE(deleteReq("?confirm=maybe"), freshParams());
    expect(res.status).toBe(409);
    expect(mockPrisma.orgResource.delete).not.toHaveBeenCalled();
  });
});

// Keeps the unused-var linter honest about the shared params fixture.
void params;
