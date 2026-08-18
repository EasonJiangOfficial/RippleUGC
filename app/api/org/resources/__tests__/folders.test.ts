/**
 * POST /api/org/resources/folders and PATCH / DELETE
 * /api/org/resources/folders/[id].
 *
 * Contract pinned here:
 *  - a folder MOVE actually moves (fix 4): PATCH { parentId } writes parentId
 *    instead of being silently stripped by zod and 200'ing as a no-op;
 *  - a move under itself or under its own descendant is rejected (cycle guard);
 *  - a move under ANOTHER org's folder 404s;
 *  - deleting a folder whose subtree feeds live lessons / roadmap steps is
 *    refused with 409 + counts unless explicitly confirmed (fix 2).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireOrgLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireOrgLeader: (...args: unknown[]) => mockRequireOrgLeader(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  orgResourceFolder: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  orgResource: { findMany: vi.fn(), deleteMany: vi.fn() },
  lessonOrgResource: { count: vi.fn() },
  roadmapStepOrgResource: { count: vi.fn() },
  // deleteFolder/deleteResource take a `SELECT … FOR UPDATE` inside their
  // transaction so the blast-radius gate cannot be evaluated against state the
  // cascade does not act on (2026-07-30, review B2/B3). Present so the fake can
  // execute that shape; no assertion below depends on it.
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

import { POST as CREATE_FOLDER } from "@/app/api/org/resources/folders/route";
import {
  DELETE as DELETE_FOLDER,
  PATCH as PATCH_FOLDER,
} from "@/app/api/org/resources/folders/[id]/route";

const ORG = "org-A";

function folderParams(id = "f1") {
  return { params: Promise.resolve({ id }) };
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

function patchReq(body: unknown, id = "f1") {
  return new NextRequest(`http://localhost/api/org/resources/folders/${id}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function deleteReq(qs = "", id = "f1") {
  return new NextRequest(
    `http://localhost/api/org/resources/folders/${id}${qs}`,
    { method: "DELETE" },
  );
}

const updatedFolder = (parentId: string | null) => ({
  id: "f1",
  name: "Kit",
  parentId,
  sortOrder: 0,
  createdAt: new Date(0),
});

beforeEach(() => {
  vi.clearAllMocks();
  stubLeader();
  mockStorage.deleteStorageObjects.mockResolvedValue({ deleted: 0, errors: [] });
  mockPrisma.lessonOrgResource.count.mockResolvedValue(0);
  mockPrisma.roadmapStepOrgResource.count.mockResolvedValue(0);
  mockPrisma.$queryRaw.mockResolvedValue([]);
  mockPrisma.$transaction.mockImplementation(
    async (fn: (tx: typeof mockPrisma) => Promise<unknown>) => fn(mockPrisma),
  );
});

describe("POST /api/org/resources/folders", () => {
  it("creates a folder under the session org", async () => {
    mockPrisma.orgResourceFolder.create.mockResolvedValue(updatedFolder(null));
    const req = new NextRequest("http://localhost/api/org/resources/folders", {
      method: "POST",
      body: JSON.stringify({ name: "Kit" }),
      headers: { "Content-Type": "application/json" },
    });
    const res = await CREATE_FOLDER(req);
    expect(res.status).toBe(201);
    const created = mockPrisma.orgResourceFolder.create.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(created.data).toMatchObject({ brandId: ORG, name: "Kit" });
  });

  it("accepts a cuid2 parentId (fix 6)", async () => {
    mockPrisma.orgResourceFolder.findFirst.mockResolvedValue({ id: "p" });
    mockPrisma.orgResourceFolder.create.mockResolvedValue(updatedFolder("p"));
    const req = new NextRequest("http://localhost/api/org/resources/folders", {
      method: "POST",
      body: JSON.stringify({
        name: "Nested",
        parentId: "yefh8p0q2n5r7t9v1w3x5y7z",
      }),
      headers: { "Content-Type": "application/json" },
    });
    const res = await CREATE_FOLDER(req);
    expect(res.status).toBe(201);
  });
});

describe("PATCH /api/org/resources/folders/[id] — move (fix 4)", () => {
  it("REPRODUCES-THEN-FIXES: { parentId } actually writes parentId", async () => {
    mockPrisma.orgResourceFolder.findFirst
      .mockResolvedValueOnce({ id: "f1" }) // target folder in org
      .mockResolvedValueOnce({ id: "f2" }) // assertFolderInOrg(f2)
      .mockResolvedValueOnce({ id: "f2", parentId: null }); // ancestor walk
    mockPrisma.orgResourceFolder.update.mockResolvedValue(updatedFolder("f2"));

    const res = await PATCH_FOLDER(patchReq({ parentId: "f2" }), folderParams());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ folder: { parentId: "f2" } });
    expect(mockPrisma.orgResourceFolder.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "f1" }, data: { parentId: "f2" } }),
    );
  });

  it("400s a move into itself", async () => {
    mockPrisma.orgResourceFolder.findFirst.mockResolvedValue({ id: "f1" });
    const res = await PATCH_FOLDER(patchReq({ parentId: "f1" }), folderParams());
    expect(res.status).toBe(400);
    expect(mockPrisma.orgResourceFolder.update).not.toHaveBeenCalled();
  });

  it("400s a move under its own descendant", async () => {
    mockPrisma.orgResourceFolder.findFirst.mockImplementation(
      (args: { where: { id: string; brandId: string } }) => {
        expect(args.where.brandId).toBe(ORG);
        const parents: Record<string, string | null> = {
          f1: null,
          f2: "f1",
          f3: "f2",
        };
        const id = args.where.id;
        if (!(id in parents)) return Promise.resolve(null);
        return Promise.resolve({ id, name: id, parentId: parents[id] });
      },
    );
    const res = await PATCH_FOLDER(patchReq({ parentId: "f3" }), folderParams());
    expect(res.status).toBe(400);
    expect(mockPrisma.orgResourceFolder.update).not.toHaveBeenCalled();
  });

  it("404s a move under another org's folder", async () => {
    mockPrisma.orgResourceFolder.findFirst
      .mockResolvedValueOnce({ id: "f1" })
      .mockResolvedValueOnce(null);
    const res = await PATCH_FOLDER(
      patchReq({ parentId: "f-other-org" }),
      folderParams(),
    );
    expect(res.status).toBe(404);
    expect(mockPrisma.orgResourceFolder.update).not.toHaveBeenCalled();
  });

  it("moves to the root with parentId: null", async () => {
    mockPrisma.orgResourceFolder.findFirst.mockResolvedValue({ id: "f1" });
    mockPrisma.orgResourceFolder.update.mockResolvedValue(updatedFolder(null));
    const res = await PATCH_FOLDER(patchReq({ parentId: null }), folderParams());
    expect(res.status).toBe(200);
    expect(mockPrisma.orgResourceFolder.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { parentId: null } }),
    );
  });

  it("400s an empty patch (fix 6)", async () => {
    const res = await PATCH_FOLDER(patchReq({}), folderParams());
    expect(res.status).toBe(400);
    expect(mockPrisma.orgResourceFolder.update).not.toHaveBeenCalled();
  });

  it("still renames", async () => {
    mockPrisma.orgResourceFolder.findFirst.mockResolvedValue({ id: "f1" });
    mockPrisma.orgResourceFolder.update.mockResolvedValue(updatedFolder(null));
    const res = await PATCH_FOLDER(patchReq({ name: "Renamed" }), folderParams());
    expect(res.status).toBe(200);
    expect(mockPrisma.orgResourceFolder.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { name: "Renamed" } }),
    );
  });
});

describe("DELETE /api/org/resources/folders/[id] — attachment gate (fix 2)", () => {
  function stubSubtree() {
    mockPrisma.orgResourceFolder.findFirst.mockResolvedValue({ id: "f1" });
    mockPrisma.orgResourceFolder.findMany.mockResolvedValue([
      { id: "f1", parentId: null },
      { id: "f2", parentId: "f1" },
      { id: "f3", parentId: "f2" },
    ]);
    mockPrisma.orgResource.findMany.mockResolvedValue([
      { id: "r1", storagePath: "org-resources/org-A/r1/a.pdf" },
      { id: "r2", storagePath: null },
    ]);
    mockPrisma.orgResource.deleteMany.mockResolvedValue({ count: 2 });
    mockPrisma.orgResourceFolder.delete.mockResolvedValue({ id: "f1" });
  }

  it("409s with subtree-wide counts and destroys nothing", async () => {
    stubSubtree();
    mockPrisma.lessonOrgResource.count.mockResolvedValue(3);
    mockPrisma.roadmapStepOrgResource.count.mockResolvedValue(1);

    const res = await DELETE_FOLDER(deleteReq(), folderParams());
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      attached: { lessons: 3, steps: 1, total: 4 },
    });
    expect(mockPrisma.orgResourceFolder.delete).not.toHaveBeenCalled();
    expect(mockStorage.deleteStorageObjects).not.toHaveBeenCalled();
  });

  it("proceeds on explicit confirm and batches the storage delete", async () => {
    stubSubtree();
    mockPrisma.lessonOrgResource.count.mockResolvedValue(3);
    mockPrisma.roadmapStepOrgResource.count.mockResolvedValue(1);

    const res = await DELETE_FOLDER(deleteReq("?confirm=1"), folderParams());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      detached: { lessons: 3, steps: 1, total: 4 },
    });
    expect(mockStorage.deleteStorageObjects).toHaveBeenCalledTimes(1);
    expect(mockStorage.deleteStorageObjects).toHaveBeenCalledWith([
      "org-resources/org-A/r1/a.pdf",
    ]);
  });

  it("deletes an unattached folder with no confirm flag", async () => {
    stubSubtree();
    const res = await DELETE_FOLDER(deleteReq(), folderParams());
    expect(res.status).toBe(200);
    expect(mockPrisma.orgResourceFolder.delete).toHaveBeenCalledWith({
      where: { id: "f1" },
    });
  });

  it("404s another org's folder even WITH confirm", async () => {
    mockPrisma.orgResourceFolder.findFirst.mockResolvedValue(null);
    const res = await DELETE_FOLDER(deleteReq("?confirm=1"), folderParams());
    expect(res.status).toBe(404);
    expect(mockPrisma.orgResourceFolder.delete).not.toHaveBeenCalled();
  });
});
